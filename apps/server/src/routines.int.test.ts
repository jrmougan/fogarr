import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EntityRef, MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type HouseholdContext, type ServerModuleManifest } from "@/core/kernel";
import { complete, scanReminders, skip, snooze, syncFor, upsert } from "@/core/reminders";
import { insertRotation } from "@/core/reminders/rotation-store";
import { getRotationFor } from "@/core/rotations";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Rutinas y tomas que nadie marca (RF-NUC-169) en el trabajo `core.reminders.scan`, contra
// PostgreSQL REAL. Ningún módulo declara todavía rutinas: la entidad `vehicles.vehicle`
// (`remindable`) hace de proveedor de mentira, con el puerto de `@/core/reminders` y un contexto
// de hogar real.
//
// El reloj: el puerto toma «ahora» de `ctx.now` y el trabajo, de su opción `now`, así que los
// casos usan fechas FIJAS de 2027 con los instantes UTC escritos a mano (Madrid: UTC+1 en
// invierno, UTC+2 en verano). La API usa la hora real: sus casos usan fechas relativas a hoy.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}
type UpsertInput = Parameters<typeof upsert>[1];

const at = (iso: string) => new Date(iso);
const iso = (value: Date | null) => value?.toISOString() ?? null;

describe.skipIf(!integrationDatabaseAvailable())("rutinas y tomas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-routines-"));

  // El registro real, con Vehículos suscrito a los eventos de recordatorios: la cola no está en
  // marcha, así que cada emisión se queda en `core_event_outbox` y se puede contar.
  const listeningRegistry = defineRegistry(
    registry.manifests.map((manifest): ServerModuleManifest =>
      manifest.descriptor.id === "vehicles"
        ? {
            ...manifest,
            consumes: ["core.reminder.completed", "core.reminder.skipped", "core.reminder.unconfirmed"].map((event) => ({ event, handler: async () => async () => {} })),
          }
        : manifest,
    ),
  );

  async function call(method: string, url: string, body?: unknown, options: { cookie?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN, ...options.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  interface User {
    id: string;
    name: string;
    send(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
  }

  async function openSession(email: string): Promise<string> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ipCounter += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }

  const userOf = (id: string, name: string, cookie: string): User => ({ id, name, send: (method, url, body = {}, headers = {}) => call(method, url, body, { cookie, headers }) });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  let ana: User;
  let berta: User;

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;

  /** Hogar nuevo de Ana con Berta de miembro y todos los módulos de un `HOME` activos. */
  async function newHome(): Promise<{ id: string; ana: string; berta: string }> {
    const created = await ana.send("POST", "/api/v1/households", { name: `Hogar ${createId()}`, type: "HOME", timezone: "Europe/Madrid" });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json?.["id"]);
    return { id, ana: await memberOf(id, ana.id), berta: await join(id, berta, "MEMBER") };
  }

  async function contextOf(user: User, householdId: string, now: Date = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }

  const vehicle = (entityId = "coche"): EntityRef => ({ moduleId: "vehicles", entityType: "vehicle", entityId });
  const daily = { unit: "DAY", every: 1, anchor: "DUE" } as const;
  /** Una rutina diaria (`SKIP`) de la entidad, con aviso a su hora y fuera del calendario. */
  const routine = (input: Record<string, unknown> = {}) =>
    ({
      ref: vehicle(),
      kind: "vehicles.routine",
      dedupeKey: "vehicles.routine:coche",
      titleKey: "vehicles.module.name",
      dueAt: at("2027-05-20T06:00:00Z"),
      recurrence: daily,
      leadTimes: [0],
      missedPolicy: "SKIP",
      showInCalendar: false,
      ...input,
    }) as UpsertInput;
  /** Una toma diaria (`CONFIRM`) a las 08:00 de Madrid, con una hora de margen. */
  const toma = (input: Record<string, unknown> = {}) => routine({ kind: "vehicles.toma", dedupeKey: "vehicles.toma:coche", missedPolicy: "CONFIRM", overdueNotifyMinutes: 60, ...input });

  const rowsOf = (householdId: string) =>
    integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", householdId).orderBy("dueAt").orderBy("createdAt").orderBy("id").execute();
  const statusesOf = async (householdId: string) => (await rowsOf(householdId)).map((row) => [iso(row.dueAt), row.status]);
  const notificationsOf = (householdId: string, type: string) =>
    integrationDb().selectFrom("core_notification").selectAll().where("householdId", "=", householdId).where("type", "=", type).orderBy("dedupeKey").orderBy("recipientMemberId").execute();
  const eventsOf = async (householdId: string, event: string) =>
    (await integrationDb().selectFrom("core_event_outbox").select("payload").where("householdId", "=", householdId).where("consumer", "=", "vehicles").where("event", "=", event).orderBy("createdAt").orderBy("id").execute()).map(
      (row) => row.payload as Record<string, unknown>,
    );
  /** Avisos de la hora (`core.reminder.due`): la cola de su clave, por recordatorio. */
  const dueKeysOf = async (householdId: string) =>
    [...new Set((await notificationsOf(householdId, "core.reminder.due")).map((row) => (row.dedupeKey ?? "").replace(/^reminder:[^:]+:/, "")))].sort();
  const scan = (now: string | Date) => scanReminders({ now: typeof now === "string" ? at(now) : now });

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_routines");
    deps = await bootstrap(
      listeningRegistry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_PUSH: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    });
    expect(setup.status, setup.text).toBe(201);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    berta = await createUser("Berta");
  });

  // El trabajo recorre TODOS los hogares: sin lo de las pruebas anteriores, lo que cuenta cada
  // ejecución es solo de la prueba en curso.
  beforeEach(async () => {
    await integrationDb().deleteFrom("core_reminder").execute();
    await integrationDb().deleteFrom("core_event_outbox").execute();
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Días de la semana

  describe("días de la semana", () => {
    /** El próximo lunes (en Madrid), al menos dentro de 7 días. */
    const nextMonday = () => {
      const today = todayIn("Europe/Madrid", new Date());
      const weekday = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
      return addToPlainDate(today, { days: 7 + (8 - weekday) });
    };

    it("RF-NUC-169 (a): lunes, miércoles y viernes por la API; el siguiente cae en el siguiente día marcado; vacío, repetido o con otra unidad, 422", async () => {
      const home = await newHome();
      const monday = nextMonday();
      const created = await ana.send("POST", H(home.id, "/reminders"), { title: "Sacar la basura", dueDate: monday, recurrence: { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [5, 1, 3] } });
      expect(created.status, created.text).toBe(201);
      expect(created.json?.["recurrence"]).toMatchObject({ unit: "WEEK", weekdays: [1, 3, 5] });
      const first = await ana.send("POST", H(home.id, `/reminders/${String(created.json?.["id"])}/complete`), {});
      expect(first.status, first.text).toBe(200);
      const nextOf = (reply: Reply) => (reply.json?.["next"] ?? {}) as Record<string, unknown>;
      expect(nextOf(first)["dueDate"]).toBe(addToPlainDate(monday, { days: 2 }));
      const second = await ana.send("POST", H(home.id, `/reminders/${String(nextOf(first)["id"])}/complete`), {});
      expect(nextOf(second)["dueDate"]).toBe(addToPlainDate(monday, { days: 4 }));

      for (const recurrence of [
        { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [] },
        { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [1, 1] },
        { unit: "WEEK", every: 1, anchor: "DUE", weekdays: [8] },
        { unit: "DAY", every: 1, anchor: "DUE", weekdays: [1] },
        { unit: "MONTH", every: 1, anchor: "DUE", weekdays: [1] },
      ]) {
        const reply = await ana.send("POST", H(home.id, "/reminders"), { title: "Mal", dueDate: monday, recurrence });
        // El contrato ya los rechaza al validar la entrada (400); el almacén, con 422, si llegan
        // por otro camino (el puerto de los módulos).
        expect([400, 422], JSON.stringify(recurrence)).toContain(reply.status);
      }
      expect(await rowsOf(home.id)).toHaveLength(3);
    });
  });

  // ------------------------------------------------------------------ SKIP

  describe("rutinas que se omiten solas (SKIP)", () => {
    it("RF-NUC-169 (c, g, h): al llegar la siguiente, la anterior queda omitida por el sistema y nace UNA nueva, que conserva el aviso de su hora; nunca «sigue pendiente»", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine());
      await scan("2027-05-20T06:00:00Z");
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:0"]);
      // Nada cambia mientras no llegue la siguiente.
      for (const now of ["2027-05-20T12:00:00Z", "2027-05-21T05:59:00Z"]) await scan(now);
      expect(await statusesOf(home.id)).toEqual([["2027-05-20T06:00:00.000Z", "PENDING"]]);

      // El trabajo pasa tres minutos tarde: la nueva recibe igualmente el aviso de su hora.
      await scan("2027-05-21T06:03:00Z");
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "SKIPPED"],
        ["2027-05-21T06:00:00.000Z", "PENDING"],
      ]);
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:0", "2027-05-21T06:00:00.000Z:0"]);
      const rows = await rowsOf(home.id);
      expect(rows[0]).toMatchObject({ completedByMemberId: null, completedOn: null, dedupeKey: null });
      expect(rows[1]).toMatchObject({ dedupeKey: "vehicles.routine:coche", missedPolicy: "SKIP", showInCalendar: false, seriesId: id });

      // Repetir el trabajo, también varios a la vez, no cambia nada.
      await Promise.all(Array.from({ length: 4 }, () => scan("2027-05-21T06:04:00Z")));
      await scan("2027-05-21T12:00:00Z");
      expect(await rowsOf(home.id)).toHaveLength(2);
      expect(await dueKeysOf(home.id)).toHaveLength(2);
      const skipped = await eventsOf(home.id, "core.reminder.skipped");
      expect(skipped).toHaveLength(1);
      expect(skipped[0]).toMatchObject({ reminderId: id, origin: "SYSTEM", nextReminderId: rows[1]?.id, completedByMemberId: null });
      // Ni el aviso de los 3 días (RF-NUC-85) ni ninguno más de la omitida.
      await scan("2027-05-23T06:00:00Z");
      expect((await notificationsOf(home.id, "core.reminder.due")).filter((row) => row.dedupeKey?.includes(":-4320"))).toEqual([]);
    });

    it("RF-NUC-169 (c): tras tres días parado salta a la ocurrencia vigente, sin crear las intermedias", async () => {
      const home = await newHome();
      await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine());
      await scan("2027-05-23T07:00:00Z");
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "SKIPPED"],
        ["2027-05-23T06:00:00.000Z", "PENDING"],
      ]);
      // La vigente avisa de su hora (una hora tarde, dentro del margen de 24 h); la omitida, de nada.
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-23T06:00:00.000Z:0"]);
    });

    it("RF-NUC-169 (c): una serie con final: la última también se omite sola y no deja otra", async () => {
      const home = await newHome();
      await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine({ recurrence: { ...daily, until: "2027-05-21" } }));
      await scan("2027-05-22T07:00:00Z");
      // Tras la parada, la vigente es la última de la serie: el 21.
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "SKIPPED"],
        ["2027-05-21T06:00:00.000Z", "PENDING"],
      ]);
      await scan("2027-05-22T07:05:00Z");
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "SKIPPED"],
        ["2027-05-21T06:00:00.000Z", "SKIPPED"],
      ]);
    });

    it("RF-NUC-169 (c): si alguien la completa mientras el trabajo la omite, vale una de las dos cosas y hay UNA siguiente", async () => {
      const home = await newHome();
      const now = at("2027-05-21T06:05:00Z");
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine());
      const ctx = await contextOf(ana, home.id, now);
      // Completar primero: el trabajo espera a la serie y ya no la encuentra pendiente.
      let job: Promise<unknown> = Promise.resolve();
      await ctx.db.transaction(async (tx) => {
        await complete(ctx, id, { tx });
        job = scan(now);
        await waitForLockWaiters(1);
      });
      await job;
      const rows = await rowsOf(home.id);
      expect(rows.map((row) => row.status).sort()).toEqual(["DONE", "PENDING"]);
      expect(await eventsOf(home.id, "core.reminder.skipped")).toEqual([]);

      // Al revés: el trabajo la omite primero y completarla después ya no crea otra (409).
      const pending = rows.find((row) => row.status === "PENDING");
      await scan(new Date((pending?.dueAt?.getTime() ?? 0) + DAY_MS + MINUTE_MS));
      await expect(complete(await contextOf(ana, home.id, at("2027-05-23T07:00:00Z")), pending?.id as string)).rejects.toMatchObject({ status: 409 });
      expect((await rowsOf(home.id)).map((row) => row.status).sort()).toEqual(["DONE", "PENDING", "SKIPPED"]);
    });

    it("RF-NUC-169 (f): sin antelaciones, la rutina y la toma avisan UNA vez a su hora, aunque el trabajo se repita o corra a la vez, y nunca «sigue pendiente»", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-19T10:00:00Z"));
      const routineId = (await upsert(ctx, routine({ leadTimes: [] }))).id;
      const tomaId = (await upsert(ctx, toma({ leadTimes: [] }))).id;
      await scan("2027-05-20T05:59:00Z");
      expect(await notificationsOf(home.id, "core.reminder.due")).toEqual([]);
      await Promise.all(Array.from({ length: 4 }, () => scan("2027-05-20T06:00:00Z")));
      await scan("2027-05-20T06:05:00Z");
      const firstDay = await notificationsOf(home.id, "core.reminder.due");
      // Sin asignados, a todos (Ana y Berta): uno por persona y ocurrencia.
      expect(firstDay.map((row) => [row.dedupeKey, row.recipientMemberId]).sort()).toEqual(
        [routineId, tomaId].flatMap((id) => [home.ana, home.berta].map((member) => [`reminder:${id}:2027-05-20T06:00:00.000Z:0`, member])).sort(),
      );

      // Días después: una por ocurrencia a su hora, ninguna de «sigue pendiente» (3 días).
      for (const now of ["2027-05-20T07:00:00Z", "2027-05-21T06:00:00Z", "2027-05-21T06:05:00Z", "2027-05-22T06:00:00Z", "2027-05-23T06:00:00Z", "2027-05-23T12:00:00Z"]) {
        await Promise.all([scan(now), scan(now)]);
      }
      const keys = (await notificationsOf(home.id, "core.reminder.due")).map((row) => row.dedupeKey ?? "");
      expect(keys.every((key) => key.endsWith(":0"))).toBe(true);
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:0", "2027-05-21T06:00:00.000Z:0", "2027-05-22T06:00:00.000Z:0", "2027-05-23T06:00:00.000Z:0"]);
      // Cuatro días, dos recordatorios, dos personas.
      expect(keys).toHaveLength(16);
    });

    it("RF-NUC-169 (e): con margen, además del de su hora, UN aviso propio si sigue sin marcar, solo a su responsable; marcarla antes lo evita", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine({ leadTimes: [], overdueNotifyMinutes: 30, assigneeMemberIds: [home.berta] }));
      await scan("2027-05-20T06:29:00Z");
      expect((await notificationsOf(home.id, "core.reminder.due")).map((row) => [row.dedupeKey, row.recipientMemberId])).toEqual([[`reminder:${id}:2027-05-20T06:00:00.000Z:0`, home.berta]]);
      for (const now of ["2027-05-20T06:30:00Z", "2027-05-20T06:35:00Z", "2027-05-20T12:00:00Z"]) await scan(now);
      const notices = await notificationsOf(home.id, "core.reminder.due");
      expect(notices.map((row) => [row.dedupeKey, row.recipientMemberId, row.bodyKey])).toEqual([
        [`reminder:${id}:2027-05-20T06:00:00.000Z:0`, home.berta, expect.any(String)],
        [`reminder:${id}:2027-05-20T06:00:00.000Z:overdue`, home.berta, "core.notifications.reminderMissed.body"],
      ]);

      // Marcada antes del margen: el día siguiente solo avisa a su hora.
      const next = (await rowsOf(home.id)).find((row) => row.status === "PENDING");
      await scan("2027-05-21T06:01:00Z");
      const current = (await rowsOf(home.id)).find((row) => row.status === "PENDING");
      expect(current?.id).not.toBe(next?.id);
      await complete(await contextOf(berta, home.id, at("2027-05-21T06:10:00Z")), current?.id as string);
      await scan("2027-05-21T06:40:00Z");
      const after = (await notificationsOf(home.id, "core.reminder.due")).map((row) => row.dedupeKey ?? "");
      expect(after.filter((key) => key.endsWith(":overdue"))).toHaveLength(1);
      expect(after.filter((key) => key.includes("2027-05-21"))).toEqual([`reminder:${current?.id}:2027-05-21T06:00:00.000Z:0`]);
    });

    it("RF-NUC-169 (b): una rutina diaria a las 08:00 sigue a las 08:00 de pared al cruzar el último domingo de marzo y el de octubre", async () => {
      const home = await newHome();
      await upsert(await contextOf(ana, home.id, at("2027-03-26T10:00:00Z")), routine({ dueAt: at("2027-03-27T07:00:00Z") }));
      await scan("2027-03-28T05:59:00Z");
      await scan("2027-03-28T06:00:00Z");
      await scan("2027-03-29T06:00:00Z");
      expect((await statusesOf(home.id)).map(([due]) => due)).toEqual(["2027-03-27T07:00:00.000Z", "2027-03-28T06:00:00.000Z", "2027-03-29T06:00:00.000Z"]);

      await integrationDb().deleteFrom("core_reminder").execute();
      await upsert(await contextOf(ana, home.id, at("2027-10-29T10:00:00Z")), routine({ dueAt: at("2027-10-30T06:00:00Z") }));
      // A las 07:00 de Madrid del domingo (06:00Z) todavía no son las 08:00.
      await scan("2027-10-31T06:30:00Z");
      expect(await statusesOf(home.id)).toEqual([["2027-10-30T06:00:00.000Z", "PENDING"]]);
      await scan("2027-10-31T07:00:00Z");
      await scan("2027-11-01T07:00:00Z");
      expect((await statusesOf(home.id)).map(([due]) => due)).toEqual(["2027-10-30T06:00:00.000Z", "2027-10-31T07:00:00.000Z", "2027-11-01T07:00:00.000Z"]);
    });

    it("RF-NUC-169 (regresión de RF-NUC-85): un recordatorio KEEP con las mismas fechas no se omite y avisa igual, también «sigue pendiente» a los 3 días", async () => {
      const home = await newHome();
      await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine({ missedPolicy: undefined, showInCalendar: undefined }));
      for (const now of ["2027-05-20T06:00:00Z", "2027-05-21T06:00:00Z", "2027-05-22T06:00:00Z", "2027-05-23T06:00:00Z", "2027-05-24T06:00:00Z"]) await scan(now);
      expect(await statusesOf(home.id)).toEqual([["2027-05-20T06:00:00.000Z", "PENDING"]]);
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:-4320", "2027-05-20T06:00:00.000Z:0"]);
      expect(await eventsOf(home.id, "core.reminder.skipped")).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ CONFIRM

  describe("tomas sin confirmar (CONFIRM)", () => {
    const unconfirmedOf = (householdId: string) => notificationsOf(householdId, "core.reminder.unconfirmed");

    it("RF-NUC-169 (j, l): pasado el margen queda sin confirmar, nace la siguiente y se avisa UNA vez; repetir el trabajo, también a la vez, no repite el aviso; tres sin confirmar, tres avisos", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), toma());
      await scan("2027-05-20T06:00:00Z");
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:0"]);
      await scan("2027-05-20T06:59:00Z");
      expect(await statusesOf(home.id)).toEqual([["2027-05-20T06:00:00.000Z", "PENDING"]]);

      await scan("2027-05-20T07:00:00Z");
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "UNCONFIRMED"],
        ["2027-05-21T06:00:00.000Z", "PENDING"],
      ]);
      const first = await unconfirmedOf(home.id);
      // A los mismos que el de su hora: sin asignados, todos (Ana y Berta).
      expect(first.map((row) => [row.dedupeKey, row.recipientMemberId]).sort()).toEqual(
        [home.ana, home.berta].map((member) => [`reminder:${id}:2027-05-20T06:00:00.000Z:unconfirmed`, member]).sort(),
      );
      expect(first[0]).toMatchObject({ titleKey: "core.notifications.reminderUnconfirmed.title", bodyKey: "core.notifications.reminderUnconfirmed.body", refModule: "vehicles", refId: "coche" });
      const row = (await rowsOf(home.id))[0];
      expect(row).toMatchObject({ status: "UNCONFIRMED", completedAt: null, completedByMemberId: null, dedupeKey: null });

      await scan("2027-05-20T07:05:00Z");
      await Promise.all(Array.from({ length: 4 }, () => scan("2027-05-20T07:10:00Z")));
      expect(await unconfirmedOf(home.id)).toHaveLength(2);
      expect(await rowsOf(home.id)).toHaveLength(2);
      expect(await eventsOf(home.id, "core.reminder.unconfirmed")).toHaveLength(1);
      // Ni «sigue pendiente» ni otro aviso de la de ayer al quedar otras sin confirmar.
      for (const now of ["2027-05-21T06:00:00Z", "2027-05-21T07:00:00Z", "2027-05-22T06:00:00Z", "2027-05-22T07:00:00Z", "2027-05-23T06:00:00Z"]) await scan(now);
      expect((await statusesOf(home.id)).map(([, status]) => status)).toEqual(["UNCONFIRMED", "UNCONFIRMED", "UNCONFIRMED", "PENDING"]);
      expect(new Set((await unconfirmedOf(home.id)).map((notice) => notice.dedupeKey)).size).toBe(3);
      expect(await unconfirmedOf(home.id)).toHaveLength(6);
      expect((await dueKeysOf(home.id)).filter((key) => !key.endsWith(":0"))).toEqual([]);
    });

    it("RF-NUC-169 (m): tras dos días parado con tomas cada 8 horas se crean las intermedias, ya sin confirmar, y solo avisan las de menos de 24 horas", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-19T10:00:00Z"));
      for (const [hour, instant] of [
        ["08", "2027-05-20T06:00:00Z"],
        ["16", "2027-05-20T14:00:00Z"],
        ["00", "2027-05-20T22:00:00Z"],
      ] as const) {
        await upsert(ctx, toma({ dedupeKey: `vehicles.toma:coche:${hour}`, dueAt: at(instant) }));
      }
      await scan("2027-05-22T08:00:00Z");
      const statuses = await statusesOf(home.id);
      expect(statuses.filter(([, status]) => status === "UNCONFIRMED").map(([due]) => due)).toEqual([
        "2027-05-20T06:00:00.000Z",
        "2027-05-20T14:00:00.000Z",
        "2027-05-20T22:00:00.000Z",
        "2027-05-21T06:00:00.000Z",
        "2027-05-21T14:00:00.000Z",
        "2027-05-21T22:00:00.000Z",
        "2027-05-22T06:00:00.000Z",
      ]);
      expect(statuses.filter(([, status]) => status === "PENDING").map(([due]) => due)).toEqual(["2027-05-22T14:00:00.000Z", "2027-05-22T22:00:00.000Z", "2027-05-23T06:00:00.000Z"]);
      // Solo las que llevan menos de 24 horas sin confirmar (desde las 08:00Z del 21).
      const keys = [...new Set((await notificationsOf(home.id, "core.reminder.unconfirmed")).map((row) => (row.dedupeKey ?? "").split(":").slice(2, -1).join(":")))].sort();
      expect(keys).toEqual(["2027-05-21T14:00:00.000Z", "2027-05-21T22:00:00.000Z", "2027-05-22T06:00:00.000Z"]);
      await scan("2027-05-22T08:05:00Z");
      expect(await notificationsOf(home.id, "core.reminder.unconfirmed")).toHaveLength(6);
    });

    it("RF-NUC-169 (m): como mucho 60 por serie y pase; el siguiente pase continúa", async () => {
      const home = await newHome();
      // 1 de enero de 2027: 08:00 de Madrid son las 07:00Z.
      await upsert(await contextOf(ana, home.id, at("2026-12-31T10:00:00Z")), toma({ dueAt: at("2027-01-01T07:00:00Z") }));
      const now = "2027-05-01T12:00:00Z";
      const count = async (status: string) => (await rowsOf(home.id)).filter((row) => row.status === status).length;
      await scan(now);
      expect([await count("UNCONFIRMED"), await count("PENDING")]).toEqual([60, 1]);
      await scan(now);
      expect([await count("UNCONFIRMED"), await count("PENDING")]).toEqual([120, 1]);
      await scan(now);
      // Del 1 de enero al 1 de mayo, ambos incluidos: 121.
      expect([await count("UNCONFIRMED"), await count("PENDING")]).toEqual([121, 1]);
      expect((await rowsOf(home.id)).find((row) => row.status === "PENDING")?.dueAt?.toISOString()).toBe("2027-05-02T06:00:00.000Z");
      // Solo la del 1 de mayo lleva menos de 24 horas sin confirmar: un aviso por destinatario.
      expect(new Set((await notificationsOf(home.id, "core.reminder.unconfirmed")).map((row) => row.dedupeKey))).toEqual(
        new Set([`reminder:${(await rowsOf(home.id)).find((row) => row.dueAt?.toISOString() === "2027-05-01T06:00:00.000Z")?.id}:2027-05-01T06:00:00.000Z:unconfirmed`]),
      );
    });

    it("RF-NUC-169 (j), RF-NUC-83, RF-NUC-168 (c): completar u omitir una sin confirmar la cierra sin crear otra ni mover el turno; posponerla, 409; quedar sin confirmar mueve el turno una vez", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-19T10:00:00Z"));
      const rotation = await ctx.db.transaction((tx) =>
        insertRotation(tx, { mode: "OCCURRENCE", memberIds: [home.ana, home.berta], anchorDate: null, currentMemberId: home.ana }, { ref: vehicle(), createdByMemberId: home.ana }, ctx.now),
      );
      const currentTurn = async () => (await integrationDb().selectFrom("core_rotation").select("currentMemberId").where("id", "=", rotation.id).executeTakeFirstOrThrow()).currentMemberId;
      const { id } = await upsert(ctx, toma({ rotationId: rotation.id }));
      const assigneesOf = async (reminderId: string) =>
        (await integrationDb().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", reminderId).execute()).map((row) => row.memberId);
      expect(await assigneesOf(id)).toEqual([home.ana]);

      await scan("2027-05-20T07:00:00Z");
      expect(await currentTurn()).toBe(home.berta);
      const next = (await rowsOf(home.id)).find((row) => row.status === "PENDING");
      expect(await assigneesOf(next?.id as string)).toEqual([home.berta]);
      // El aviso, solo a quien tenía el turno de esa toma.
      expect((await notificationsOf(home.id, "core.reminder.unconfirmed")).map((row) => row.recipientMemberId)).toEqual([home.ana]);
      // Repetir el trabajo no vuelve a moverlo.
      await scan("2027-05-20T07:05:00Z");
      expect(await currentTurn()).toBe(home.berta);

      const later = await contextOf(berta, home.id, at("2027-05-20T09:00:00Z"));
      await expect(snooze(later, id, at("2027-05-20T12:00:00Z"))).rejects.toMatchObject({ status: 409 });
      const closed = await complete(later, id);
      expect(closed.reminder).toMatchObject({ status: "DONE", completedByMemberId: home.berta });
      expect(closed.next).toBeNull();
      expect(await currentTurn()).toBe(home.berta);
      expect((await rowsOf(home.id)).map((row) => row.status)).toEqual(["DONE", "PENDING"]);

      // Omitir otra sin confirmar: igual.
      await scan("2027-05-21T07:00:00Z");
      expect(await currentTurn()).toBe(home.ana);
      const unconfirmed = (await rowsOf(home.id)).find((row) => row.status === "UNCONFIRMED");
      const skipped = await skip(await contextOf(ana, home.id, at("2027-05-21T09:00:00Z")), unconfirmed?.id as string);
      expect(skipped.reminder.status).toBe("SKIPPED");
      expect(skipped.next).toBeNull();
      expect(await currentTurn()).toBe(home.ana);
      expect((await rowsOf(home.id)).map((row) => row.status)).toEqual(["DONE", "SKIPPED", "PENDING"]);
    });

    it("RF-NUC-169 (g, j), RF-NUC-83 (sin conexión): completar una sin confirmar con Idempotency-Key repite la respuesta, cierra una sola fila y no crea otra siguiente", async () => {
      const home = await newHome();
      // Con la hora real: la toma fue hace dos horas, con una hora de margen.
      const dueAt = new Date(Math.floor((Date.now() - 2 * HOUR_MS) / MINUTE_MS) * MINUTE_MS);
      const { id } = await upsert(await contextOf(ana, home.id, new Date(dueAt.getTime() - HOUR_MS)), toma({ dueAt }));
      await scan(new Date());
      expect((await rowsOf(home.id)).map((row) => row.status)).toEqual(["UNCONFIRMED", "PENDING"]);
      const url = H(home.id, `/reminders/${id}/complete`);
      const key = { "idempotency-key": `cola-${createId()}` };
      const completedOn = todayIn("Europe/Madrid", dueAt);
      const first = await berta.send("POST", url, { completedOn }, key);
      expect(first.status, first.text).toBe(200);
      expect(first.headers.get("idempotent-replayed")).toBeNull();
      expect(first.json?.["next"]).toBeNull();
      const replayed = await berta.send("POST", url, { completedOn }, key);
      expect(replayed.status).toBe(200);
      expect(replayed.headers.get("idempotent-replayed")).toBe("true");
      expect(replayed.json).toEqual(first.json);
      expect((await rowsOf(home.id)).map((row) => row.status)).toEqual(["DONE", "PENDING"]);
      expect(await eventsOf(home.id, "core.reminder.completed")).toHaveLength(1);
    });

    it("RF-NUC-169 (m), RF-NUC-86: durante la pausa del módulo no se toca nada; al reactivarlo, la toma pendiente queda sin confirmar SIN aviso y la serie salta a la vigente; la rutina se omite y salta, sin avisos", async () => {
      const home = await newHome();
      const now = Date.now();
      const dueAt = new Date(Math.floor((now - 3 * DAY_MS) / MINUTE_MS) * MINUTE_MS);
      const ctx = await contextOf(ana, home.id, new Date(dueAt.getTime() - HOUR_MS));
      const tomaId = (await upsert(ctx, toma({ dueAt }))).id;
      const routineId = (await upsert(ctx, routine({ dueAt }))).id;
      const setModule = async (enabled: boolean) => {
        const reply = await ana.send("PUT", H(home.id, "/modules/vehicles"), { enabled });
        expect(reply.status, reply.text).toBe(200);
      };
      await setModule(false);
      await scan(new Date());
      expect((await rowsOf(home.id)).map((row) => row.status)).toEqual(["PENDING", "PENDING"]);
      await setModule(true);

      const rows = await rowsOf(home.id);
      expect(rows.find((row) => row.id === tomaId)?.status).toBe("UNCONFIRMED");
      expect(rows.find((row) => row.id === routineId)?.status).toBe("SKIPPED");
      // Sin intermedias: una nueva por serie.
      expect(rows).toHaveLength(4);
      const reopened = Date.now();
      const newToma = rows.find((row) => row.kind === "vehicles.toma" && row.status === "PENDING");
      const newRoutine = rows.find((row) => row.kind === "vehicles.routine" && row.status === "PENDING");
      // La toma salta a la primera que aún no ha quedado sin confirmar; la rutina, a la vigente.
      expect((newToma?.dueAt?.getTime() ?? 0) + HOUR_MS).toBeGreaterThan(reopened - 5 * MINUTE_MS);
      expect(newRoutine?.dueAt?.getTime()).toBeLessThanOrEqual(reopened);
      expect(newRoutine?.dueAt?.getTime()).toBeGreaterThan(reopened - DAY_MS - 2 * HOUR_MS);
      expect((await eventsOf(home.id, "core.reminder.skipped"))[0]).toMatchObject({ reminderId: routineId, origin: "SYSTEM" });

      await scan(new Date());
      expect(await notificationsOf(home.id, "core.reminder.unconfirmed")).toEqual([]);
      expect(await notificationsOf(home.id, "core.reminder.due")).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ Regresiones

  describe("regresiones", () => {
    const unconfirmedOf = (householdId: string) => notificationsOf(householdId, "core.reminder.unconfirmed");

    it("RF-NUC-169 (l): volver a declarar una toma diaria con la fecha de la que quedó sin confirmar no la duplica ni repite el aviso", async () => {
      const home = await newHome();
      const declare = () => toma({ assigneeMemberIds: [home.ana] });
      await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), declare());
      await scan("2027-05-20T07:00:00Z");
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "UNCONFIRMED"],
        ["2027-05-21T06:00:00.000Z", "PENDING"],
      ]);
      expect((await rowsOf(home.id))[1]?.dedupeKey).toBe("vehicles.toma:coche");

      // El módulo reconcilia con la fecha del día 1, por los dos caminos del puerto.
      const later = await contextOf(ana, home.id, at("2027-05-20T07:02:00Z"));
      const again = await upsert(later, declare());
      expect(iso(again.dueAt)).toBe("2027-05-21T06:00:00.000Z");
      await syncFor(later, vehicle(), [declare()]);
      for (const now of ["2027-05-20T07:05:00Z", "2027-05-20T08:00:00Z"]) await scan(now);

      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "UNCONFIRMED"],
        ["2027-05-21T06:00:00.000Z", "PENDING"],
      ]);
      expect((await rowsOf(home.id)).filter((row) => iso(row.dueAt) === "2027-05-20T06:00:00.000Z")).toHaveLength(1);
      const notices = await unconfirmedOf(home.id);
      expect(notices.map((row) => row.recipientMemberId)).toEqual([home.ana]);
      expect(await eventsOf(home.id, "core.reminder.unconfirmed")).toHaveLength(1);
    });

    it("RF-NUC-169 (l, sin `recurrence`): la toma sin confirmar conserva su clave; declararla otra vez con la misma hora no crea otra fila ni otro aviso", async () => {
      const home = await newHome();
      const declare = () => toma({ recurrence: undefined, assigneeMemberIds: [home.ana] });
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), declare());
      await scan("2027-05-20T07:00:00Z");
      expect(await rowsOf(home.id)).toMatchObject([{ id, status: "UNCONFIRMED", dedupeKey: "vehicles.toma:coche" }]);

      const later = await contextOf(ana, home.id, at("2027-05-20T07:02:00Z"));
      const again = await upsert(later, declare());
      expect(again).toMatchObject({ id, status: "UNCONFIRMED" });
      await syncFor(later, vehicle(), [declare()]);
      for (const now of ["2027-05-20T07:05:00Z", "2027-05-20T08:00:00Z"]) await scan(now);

      expect(await rowsOf(home.id)).toMatchObject([{ id, status: "UNCONFIRMED", dedupeKey: "vehicles.toma:coche" }]);
      expect((await unconfirmedOf(home.id)).map((row) => row.recipientMemberId)).toEqual([home.ana]);
      expect(await eventsOf(home.id, "core.reminder.unconfirmed")).toHaveLength(1);
    });

    it("RF-NUC-169 (c): una rutina del día 1 marcada el día 2 a las 08:02, antes de que pase el trabajo, deja como siguiente la del día 2 (la vigente), con el aviso de su hora", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-19T10:00:00Z")), routine());
      await scan("2027-05-20T06:00:00Z");
      const closed = await complete(await contextOf(berta, home.id, at("2027-05-21T06:02:00Z")), id);
      expect(closed.reminder.status).toBe("DONE");
      expect(iso(closed.next?.dueAt ?? null)).toBe("2027-05-21T06:00:00.000Z");

      await scan("2027-05-21T06:03:00Z");
      expect(await statusesOf(home.id)).toEqual([
        ["2027-05-20T06:00:00.000Z", "DONE"],
        ["2027-05-21T06:00:00.000Z", "PENDING"],
      ]);
      expect(await eventsOf(home.id, "core.reminder.skipped")).toEqual([]);
      expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:0", "2027-05-21T06:00:00.000Z:0"]);
    });

    it("RF-NUC-168 (g): la baja de un miembro mientras el trabajo avisa de su recordatorio con turno: ambas terminan y el recordatorio queda reasignado", async () => {
      for (let round = 0; round < 3; round += 1) {
        const home = await newHome();
        const ctx = await contextOf(ana, home.id, at("2027-05-19T10:00:00Z"));
        const rotation = await ctx.db.transaction((tx) =>
          insertRotation(tx, { mode: "OCCURRENCE", memberIds: [home.berta, home.ana], anchorDate: null, currentMemberId: home.berta }, { ref: vehicle(), createdByMemberId: home.ana }, ctx.now),
        );
        const { id } = await upsert(ctx, routine({ missedPolicy: undefined, showInCalendar: undefined, rotationId: rotation.id }));
        const assigneesOf = async () => (await integrationDb().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", id).execute()).map((row) => row.memberId);
        expect(await assigneesOf()).toEqual([home.berta]);

        const [, leaving] = await Promise.all([scan("2027-05-20T06:00:00Z"), ana.send("DELETE", H(home.id, `/members/${home.berta}`))]);
        expect(leaving.status, leaving.text).toBe(200);
        expect(await assigneesOf()).toEqual([home.ana]);
        expect(await getRotationFor(ctx, vehicle())).toMatchObject({ id: rotation.id, memberIds: [home.ana], currentMemberId: home.ana });
        expect(await dueKeysOf(home.id)).toEqual(["2027-05-20T06:00:00.000Z:0"]);
        await integrationDb().deleteFrom("core_reminder").execute();
      }
    });

    it("RF-NUC-169 (e): un margen de «sin marcar» de menos de 5 minutos se rechaza por la API (400/422) y por el puerto (422), sin crear nada; con 5 sí vale", async () => {
      const home = await newHome();
      const dueAt = new Date(Math.floor((Date.now() + 2 * DAY_MS) / MINUTE_MS) * MINUTE_MS).toISOString();
      const rejected = await ana.send("POST", H(home.id, "/reminders"), { title: "Regar", dueAt, overdueNotifyMinutes: 4 });
      expect([400, 422], rejected.text).toContain(rejected.status);
      const ctx = await contextOf(ana, home.id, at("2027-05-19T10:00:00Z"));
      await expect(upsert(ctx, routine({ leadTimes: [], overdueNotifyMinutes: 4 }))).rejects.toMatchObject({ status: 422 });
      expect(await rowsOf(home.id)).toEqual([]);

      const accepted = await ana.send("POST", H(home.id, "/reminders"), { title: "Regar", dueAt, overdueNotifyMinutes: 5 });
      expect(accepted.status, accepted.text).toBe(201);
      expect(await rowsOf(home.id)).toHaveLength(1);
    });
  });
});
