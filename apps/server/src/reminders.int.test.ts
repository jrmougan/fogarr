import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EntityRef, MemberRole, ModuleAccess } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import { forEachHousehold, type HouseholdJobScope } from "@/core/jobs";
import { defineRegistry, type HouseholdContext, type ServerModuleManifest } from "@/core/kernel";
import {
  cancelFor,
  cancelForFrom,
  complete,
  listFor,
  ReminderError,
  scanReminders,
  skip,
  snooze,
  syncFor,
  syncFrom,
  upsert,
  upsertFrom,
} from "@/core/reminders";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Recordatorios de extremo a extremo contra PostgreSQL REAL: el arranque de verdad
// (`bootstrap` + `createApp`, con Better Auth) sobre una base de datos recién creada. Los
// manuales se manejan por la API; los de módulo, por el puerto de `@/core/reminders` con un
// contexto de hogar real, como lo hará un módulo (hoy ninguno crea recordatorios).
//
// El reloj: el puerto toma «ahora» de `ctx.now` y el trabajo, de su opción `now`, así que los
// casos de calendario usan fechas FIJAS de 2027 con los instantes UTC escritos a mano (no
// calculados con las funciones que se prueban). La API usa la hora real: sus casos usan
// fechas relativas a hoy.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

/** Un recordatorio tal y como lo sirve la API. */
interface Item {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
  dueAt: string | null;
  dueOn: string;
  overdue: boolean;
  snoozedUntil: string | null;
  assigneeMemberIds: string[];
  canUpdate: boolean;
  canDelete: boolean;
  completedOn: string | null;
  completedByMemberId: string | null;
  path: string | null;
}
type UpsertInput = Parameters<typeof upsert>[1];

const at = (iso: string) => new Date(iso);

describe.skipIf(!integrationDatabaseAvailable())("recordatorios (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-reminders-"));

  // El registro real, con Vehículos suscrito a los eventos de recordatorios: la cola no está
  // en marcha, así que cada emisión se queda en `core_event_outbox` y se puede contar.
  const listeningRegistry = defineRegistry(
    registry.manifests.map((manifest): ServerModuleManifest =>
      manifest.descriptor.id === "vehicles"
        ? {
            ...manifest,
            consumes: ["core.reminder.due", "core.reminder.completed", "core.reminder.skipped"].map((event) => ({ event, handler: async () => async () => {} })),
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
    cookie: string;
    get(url: string, headers?: Record<string, string>): Promise<Reply>;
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

  const userOf = (id: string, name: string, cookie: string): User => ({
    id,
    name,
    cookie,
    get: (url, headers = {}) => call("GET", url, undefined, { cookie, headers }),
    send: (method, url, body = {}, headers = {}) => call(method, url, body, { cookie, headers }),
  });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  // ------------------------------------------------------------------ Datos

  let ana: User;
  let berta: User;
  let carlos: User;
  let dani: User;
  let eva: User;
  let gema: User;

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;
  const setAccess = async (householdId: string, memberId: string, moduleId: string, access: ModuleAccess) =>
    void (await integrationDb().insertInto("core_member_module_access").values({ householdId, memberId, moduleId, access }).execute());

  /** Un hogar nuevo del propietario dado, con todos los módulos de un `HOME` activos. */
  async function newHome(timezone = "Europe/Madrid", owner = ana): Promise<{ id: string; ownerMember: string }> {
    const created = await owner.send("POST", "/api/v1/households", { name: `Hogar ${createId()}`, type: "HOME", timezone });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json?.["id"]);
    return { id, ownerMember: await memberOf(id, owner.id) };
  }

  /** Hogar con un miembro de cada rol: Ana (OWNER), Dani (ADMIN), Carlos (MEMBER) y Eva (LIMITED). */
  async function fullHome(timezone?: string) {
    const home = await newHome(timezone);
    return { ...home, dani: await join(home.id, dani, "ADMIN"), carlos: await join(home.id, carlos, "MEMBER"), eva: await join(home.id, eva, "LIMITED") };
  }

  async function contextOf(user: User, householdId: string, now: Date = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }

  const vehicle = (entityId = "coche"): EntityRef => ({ moduleId: "vehicles", entityType: "vehicle", entityId });
  /** Lo que enviaría Vehículos: vence el 20 de mayo de 2027, con las antelaciones por defecto. */
  const itv = (input: Record<string, unknown> = {}) =>
    ({
      ref: vehicle(),
      kind: "vehicles.itv",
      dedupeKey: "vehicles.itv:coche",
      titleKey: "vehicles.module.name",
      ...(input["dueAt"] === undefined ? { dueDate: "2027-05-20" } : {}),
      ...input,
    }) as UpsertInput;

  const rowsOf = (householdId: string) => integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", householdId).orderBy("createdAt").orderBy("id").execute();
  const rowOf = (id: string) => integrationDb().selectFrom("core_reminder").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const assigneesOf = async (id: string) =>
    (await integrationDb().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", id).orderBy("memberId").execute()).map((row) => row.memberId);
  const notificationsOf = (householdId: string) =>
    integrationDb().selectFrom("core_notification").selectAll().where("householdId", "=", householdId).where("type", "=", "core.reminder.due").orderBy("id").execute();
  /** Avisos de un recordatorio: miembro y antelación (la cola de la clave de deduplicación), ordenados. */
  async function noticesOf(householdId: string, reminderId: string): Promise<Array<{ member: string; key: string }>> {
    const prefix = `reminder:${reminderId}:`;
    return (await notificationsOf(householdId))
      .filter((row) => row.dedupeKey?.startsWith(prefix))
      .map((row) => ({ member: row.recipientMemberId, key: (row.dedupeKey ?? "").slice(prefix.length) }))
      .sort((a, b) => `${a.key}${a.member}`.localeCompare(`${b.key}${b.member}`));
  }
  const keysOf = async (householdId: string, reminderId: string) => (await noticesOf(householdId, reminderId)).map((notice) => notice.key).sort();
  const recipientsOf = async (householdId: string, reminderId: string) => (await noticesOf(householdId, reminderId)).map((notice) => notice.member).sort();
  const eventsOf = async (householdId: string, event: string) =>
    (await integrationDb().selectFrom("core_event_outbox").select("payload").where("householdId", "=", householdId).where("consumer", "=", "vehicles").where("event", "=", event).orderBy("createdAt").orderBy("id").execute()).map(
      (row) => row.payload as Record<string, unknown>,
    );

  async function createManual(user: User, householdId: string, body: Record<string, unknown> = {}): Promise<Item> {
    const due = body["dueAt"] === undefined ? { dueDate: inDays(30) } : {};
    const reply = await user.send("POST", H(householdId, "/reminders"), { title: "Regar las plantas", ...due, ...body });
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as Item;
  }
  async function list(user: User, householdId: string, query = "", headers: Record<string, string> = {}): Promise<{ items: Item[]; nextCursor: string | null }> {
    const reply = await user.get(H(householdId, `/reminders${query}`), headers);
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as { items: Item[]; nextCursor: string | null };
  }
  const idsIn = async (user: User, householdId: string, query = "") => (await list(user, householdId, query)).items.map((item) => item.id);
  const closing = (reply: Reply) => reply.json as unknown as { reminder: Item; next: Item | null };
  /** Día civil a `days` de hoy en Madrid. */
  const inDays = (days: number) => addToPlainDate(todayIn("Europe/Madrid", new Date()), { days });

  const setModule = async (householdId: string, enabled: boolean) => {
    const reply = await ana.send("PUT", H(householdId, "/modules/vehicles"), { enabled });
    expect(reply.status, reply.text).toBe(200);
  };
  const setStatus = async (householdId: string, status: string) => {
    const reply = await ana.send("POST", H(householdId, "/status"), { status });
    expect(reply.status, reply.text).toBe(200);
  };

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_reminders");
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
    [berta, carlos, dani, eva, gema] = (await Promise.all(["Berta", "Carlos", "Dani", "Eva", "Gema"].map(createUser))) as [User, User, User, User, User];
  });

  // El trabajo recorre TODOS los hogares: sin los recordatorios de las pruebas anteriores, lo
  // que cuenta cada ejecución es solo de la prueba en curso.
  beforeEach(async () => {
    await integrationDb().deleteFrom("core_reminder").execute();
    await integrationDb().deleteFrom("core_event_outbox").execute();
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Avisos

  describe("avisos", () => {
    it("RF-NUC-81, RF-NUC-85 (aviso «sigue pendiente»; sin resumen semanal): 7 días antes, 1 día antes, el propio día y una sola vez a los 3 días, a las 09:00 del hogar; ninguno duplicado aunque el trabajo se repita", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-01T10:00:00Z")), itv());
      const expected: string[] = [];
      for (const [instant, key] of [
        ["2027-05-13T07:00:00Z", "2027-05-20:10080"],
        ["2027-05-19T07:00:00Z", "2027-05-20:1440"],
        ["2027-05-20T07:00:00Z", "2027-05-20:0"],
        ["2027-05-23T07:00:00Z", "2027-05-20:-4320"],
      ] as const) {
        // Un minuto antes todavía no toca.
        expect((await scanReminders({ now: new Date(at(instant).getTime() - 60_000) })).notified, `antes de ${instant}`).toBe(0);
        expect(await keysOf(home.id, id)).toEqual([...expected].sort());
        expect((await scanReminders({ now: at(instant) })).notified, instant).toBeGreaterThan(0);
        expected.push(key);
        for (const minutes of [0, 5, 10, 600]) expect((await scanReminders({ now: new Date(at(instant).getTime() + minutes * 60_000) })).notified).toBe(0);
        expect(await keysOf(home.id, id)).toEqual([...expected].sort());
      }
      // Después, silencio: no hay avisos diarios indefinidos.
      for (let day = 1; day <= 40; day += 1) await scanReminders({ now: new Date(at("2027-05-23T07:00:00Z").getTime() + day * DAY_MS) });
      expect(await notificationsOf(home.id)).toHaveLength(4);
      // Un evento por aviso, con la antelación en minutos.
      const due = await eventsOf(home.id, "core.reminder.due");
      expect(due.map((payload) => payload["leadMinutes"]).sort()).toEqual([10080, 1440, 0, -4320].sort());
      expect(due[0]).toMatchObject({ reminderId: id, kind: "vehicles.itv", ref: vehicle() });
    });

    it("RF-NUC-81 (textos en la bandeja), RF-NUC-80 (título con clave i18n): cada destinatario ve el título en SU idioma y la fecha; el enlace lleva a la entidad", async () => {
      const home = await newHome();
      await upsert(await contextOf(ana, home.id, at("2027-05-01T10:00:00Z")), itv());
      for (const now of ["2027-05-19T07:00:00Z", "2027-05-20T07:00:00Z", "2027-05-23T07:00:00Z"]) await scanReminders({ now: at(now) });
      const inbox = async (language: string) => (await ana.get(H(home.id, "/notifications"), { "accept-language": language })).json?.["items"] as Array<Record<string, string>>;
      const spanish = await inbox("es");
      expect(spanish).toHaveLength(3);
      expect(spanish.map((item) => item["title"])).toEqual(["Vehículos", "Vehículos", "Vehículos"]);
      const bodies = spanish.map((item) => String(item["body"]));
      for (const body of bodies) expect(body).toContain("20 de mayo de 2027");
      expect(bodies.filter((body) => body.startsWith("Vence"))).toHaveLength(1);
      expect(bodies.filter((body) => body.startsWith("Es hoy"))).toHaveLength(1);
      expect(bodies.filter((body) => body.startsWith("Sigue pendiente"))).toHaveLength(1);
      expect(spanish[0]).toMatchObject({ type: "core.reminder.due", path: `/h/${home.id}/vehicles/coche`, ref: vehicle() });
      expect((await inbox("en")).map((item) => item["title"])).toEqual(["Vehicles", "Vehicles", "Vehicles"]);
    });

    it("RF-NUC-81 (zona horaria del hogar): la misma fecha avisa a las 09:00 de cada hogar, en instantes distintos", async () => {
      const madrid = await newHome("Europe/Madrid");
      const newYork = await newHome("America/New_York");
      const created = at("2027-05-01T10:00:00Z");
      const inMadrid = await upsert(await contextOf(ana, madrid.id, created), itv({ leadTimes: [] }));
      const inNewYork = await upsert(await contextOf(ana, newYork.id, created), itv({ leadTimes: [] }));
      const counts = async () => [await keysOf(madrid.id, inMadrid.id), await keysOf(newYork.id, inNewYork.id)].map((keys) => keys.length);
      await scanReminders({ now: at("2027-05-20T06:59:00Z") });
      expect(await counts()).toEqual([0, 0]);
      await scanReminders({ now: at("2027-05-20T07:00:00Z") });
      expect(await counts()).toEqual([1, 0]);
      await scanReminders({ now: at("2027-05-20T12:59:00Z") });
      expect(await counts()).toEqual([1, 0]);
      await scanReminders({ now: at("2027-05-20T13:00:00Z") });
      expect(await counts()).toEqual([1, 1]);
    });

    it("RF-NUC-81 (cambio de hora): las antelaciones de días conservan la hora de pared a través del 28-03-2027 en Madrid; las de minutos cuentan tiempo real", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-03-10T10:00:00Z"));
      const allDay = await upsert(ctx, itv({ dueDate: "2027-03-30" }));
      // Las 10:00 del domingo 28, ya en horario de verano.
      const timed = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:hora", dueAt: at("2027-03-28T08:00:00Z"), leadTimes: [1440, 120] }));
      const timedKey = "2027-03-28T08:00:00.000Z";
      const steps: Array<[string, string, string]> = [
        ["2027-03-23T08:00:00Z", allDay.id, "2027-03-30:10080"], // 09:00 CET
        ["2027-03-27T09:00:00Z", timed.id, `${timedKey}:1440`], // 10:00 CET: 23 horas antes
        ["2027-03-28T06:00:00Z", timed.id, `${timedKey}:120`],
        ["2027-03-28T08:00:00Z", timed.id, `${timedKey}:0`],
        ["2027-03-29T07:00:00Z", allDay.id, "2027-03-30:1440"], // 09:00 CEST
        ["2027-03-30T07:00:00Z", allDay.id, "2027-03-30:0"],
      ];
      for (const [instant, reminderId, key] of steps) {
        await scanReminders({ now: new Date(at(instant).getTime() - 60_000) });
        expect(await keysOf(home.id, reminderId), `antes de ${instant}`).not.toContain(key);
        await scanReminders({ now: at(instant) });
        expect(await keysOf(home.id, reminderId), instant).toContain(key);
      }
      expect(await notificationsOf(home.id)).toHaveLength(steps.length);
    });

    it("RF-NUC-81 (sin duplicados en varias réplicas): varias ejecuciones SIMULTÁNEAS dejan una notificación por destinatario y un solo evento", async () => {
      const home = await fullHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-01T10:00:00Z")), itv());
      await Promise.all(Array.from({ length: 6 }, () => scanReminders({ now: at("2027-05-13T07:02:00Z") })));
      await Promise.all(Array.from({ length: 3 }, (_, index) => scanReminders({ now: new Date(at("2027-05-13T07:03:00Z").getTime() + index * 60_000) })));
      expect(await recipientsOf(home.id, id)).toEqual([home.ownerMember, home.dani, home.carlos, home.eva].sort());
      expect(await eventsOf(home.id, "core.reminder.due")).toHaveLength(1);
    });

    it("RF-NUC-81 (antelación ya pasada): no envía avisos atrasados, solo los que quedan", async () => {
      const home = await newHome();
      // Creado dos días antes: los 7 días ya pasaron.
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-18T10:00:00Z")), itv());
      await scanReminders({ now: at("2027-05-18T10:05:00Z") });
      expect(await keysOf(home.id, id)).toEqual([]);
      // Creado el mismo día, pasadas las 09:00: tampoco avisa de «es hoy».
      const late = await upsert(await contextOf(ana, home.id, at("2027-05-18T10:00:00Z")), itv({ dedupeKey: "vehicles.itv:tarde", dueDate: "2027-05-18" }));
      await scanReminders({ now: at("2027-05-18T10:10:00Z") });
      expect(await keysOf(home.id, late.id)).toEqual([]);
      await scanReminders({ now: at("2027-05-19T07:00:00Z") });
      expect(await keysOf(home.id, id)).toEqual(["2027-05-20:1440"]);
      await scanReminders({ now: at("2027-05-20T07:00:00Z") });
      expect(await keysOf(home.id, id)).toEqual(["2027-05-20:0", "2027-05-20:1440"]);
    });

    it("RF-NUC-81 (servidor parado): de varios avisos juntos sale solo el último, y ninguno con más de 24 horas de retraso", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const dueAt = at("2027-05-20T16:00:00Z");
      const several = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:varios", dueAt, leadTimes: [60, 30] }));
      await scanReminders({ now: at("2027-05-20T17:00:00Z") });
      await scanReminders({ now: at("2027-05-20T17:05:00Z") });
      expect(await keysOf(home.id, several.id)).toEqual([`${dueAt.toISOString()}:0`]);

      const old = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:viejo", dueDate: "2027-06-20", leadTimes: [] }));
      await scanReminders({ now: at("2027-06-21T07:01:00Z") });
      expect(await keysOf(home.id, old.id)).toEqual([]);
      await scanReminders({ now: at("2027-06-23T07:00:00Z") });
      expect(await keysOf(home.id, old.id)).toEqual(["2027-06-20:-4320"]);
    });

    it("RF-NUC-82: sin asignados avisa a los miembros activos con cuenta y acceso al módulo; con asignados, solo a ellos; nunca a quien no tiene cuenta, está de baja o no tiene acceso", async () => {
      const home = await fullHome();
      const gemaMember = await join(home.id, gema, "MEMBER");
      await setAccess(home.id, gemaMember, "vehicles", "NONE");
      const bertaMember = await join(home.id, berta, "MEMBER");
      const managed = await ana.send("POST", H(home.id, "/members"), { displayName: "Abuelo" });
      expect(managed.status, managed.text).toBe(201);
      const abuelo = String(managed.json?.["id"]);

      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const open = await upsert(ctx, itv({ leadTimes: [] }));
      const assigned = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:asignado", leadTimes: [], assigneeMemberIds: [home.carlos, abuelo, bertaMember] }));
      // Su único asignado pierde el acceso al módulo: no se avisa a nadie, tampoco al resto. Si la
      // entidad declara `readPermission` (un vehículo), se avisa a quien sí puede verla.
      const orphan = await upsert(ctx, itv({ ref: { moduleId: "maintenance", entityType: "task", entityId: "caldera" }, kind: "maintenance.task", dedupeKey: "maintenance.task:sin-acceso", leadTimes: [], assigneeMemberIds: [home.eva] }));
      const unassignable = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:sin-acceso", leadTimes: [], assigneeMemberIds: [home.eva] }));
      await setAccess(home.id, home.eva, "maintenance", "NONE");
      await setAccess(home.id, home.eva, "vehicles", "NONE");
      // Una baja hecha directamente en la base de datos: el asignado sigue escrito y aun así no recibe nada.
      await integrationDb().updateTable("core_member").set({ status: "REMOVED", leftAt: new Date() }).where("id", "=", bertaMember).execute();

      await scanReminders({ now: at("2027-05-20T07:00:00Z") });
      expect(await recipientsOf(home.id, open.id)).toEqual([home.ownerMember, home.dani, home.carlos].sort());
      expect(await recipientsOf(home.id, assigned.id)).toEqual([home.carlos]);
      expect(await recipientsOf(home.id, orphan.id)).toEqual([]);
      expect(await recipientsOf(home.id, unassignable.id)).toEqual([home.ownerMember, home.dani, home.carlos].sort());
    });

    it("RF-NUC-82 (manuales): uno sin asignados avisa a TODOS los miembros activos con cuenta, incluido quien lo creó y quien no tiene acceso a algún módulo", async () => {
      const home = await fullHome();
      await setAccess(home.id, home.eva, "vehicles", "NONE");
      const dueAt = new Date(Date.now() + 10 * DAY_MS);
      const everyone = await createManual(carlos, home.id, { dueAt: dueAt.toISOString(), leadTimes: [] });
      const mine = await createManual(carlos, home.id, { dueAt: dueAt.toISOString(), leadTimes: [], assigneeMemberIds: [home.carlos] });
      await scanReminders({ now: dueAt });
      expect(await recipientsOf(home.id, everyone.id)).toEqual([home.ownerMember, home.dani, home.carlos, home.eva].sort());
      expect(await recipientsOf(home.id, mine.id)).toEqual([home.carlos]);
      expect((await eventsOf(home.id, "core.reminder.due")).every((payload) => payload["kind"] === "core.manual" && payload["ref"] === undefined)).toBe(true);
    });

    it("RF-NUC-83 (posponer): aplazado no avisa hasta entonces, ese día avisa una sola vez y después siguen los que queden", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-01T10:00:00Z")), itv());
      const until = at("2027-05-19T12:00:00Z");
      await snooze(await contextOf(ana, home.id, at("2027-05-12T10:00:00Z")), id, until);
      expect((await rowOf(id)).snoozedUntil).toEqual(until);
      for (const now of ["2027-05-13T07:00:00Z", "2027-05-19T07:00:00Z", "2027-05-19T11:59:00Z"]) await scanReminders({ now: at(now) });
      expect(await notificationsOf(home.id)).toHaveLength(0);
      await scanReminders({ now: until });
      for (const now of ["2027-05-19T12:05:00Z", "2027-05-19T21:00:00Z"]) await scanReminders({ now: at(now) });
      expect(await notificationsOf(home.id)).toHaveLength(1);
      await scanReminders({ now: at("2027-05-20T07:00:00Z") });
      expect(await notificationsOf(home.id)).toHaveLength(2);
      expect(await keysOf(home.id, id)).toContain("2027-05-20:0");
    });

    it("RF-NUC-81 (solo pendientes): uno hecho, omitido o cancelado deja de avisar", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const [done, skipped] = [await upsert(ctx, itv({ dedupeKey: "vehicles.itv:1" })), await upsert(ctx, itv({ dedupeKey: "vehicles.itv:2" }))];
      await upsert(ctx, itv({ dedupeKey: "vehicles.itv:3", ref: vehicle("moto") }));
      await complete(ctx, done.id);
      await skip(ctx, skipped.id);
      await cancelFor(ctx, vehicle("moto"));
      for (const now of ["2027-05-13T07:00:00Z", "2027-05-20T07:00:00Z"]) expect((await scanReminders({ now: at(now) })).notified).toBe(0);
      expect(await notificationsOf(home.id)).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ Pausas

  describe("pausa por módulo o por hogar", () => {
    /**
     * Un recordatorio creado hace dos días cuyos avisos vencieron hace 3 y 2 horas sin que el
     * trabajo haya corrido. Va con la hora real: reactivar por la API fija «ahora» con ella.
     */
    async function overdueNotices(householdId: string) {
      const dueAt = new Date(Date.now() - 2 * HOUR_MS);
      const { id } = await upsert(await contextOf(ana, householdId, new Date(Date.now() - 2 * DAY_MS)), itv({ dueAt, leadTimes: [60] }));
      return { id, followUp: new Date(dueAt.getTime() + 3 * DAY_MS + 2 * HOUR_MS) };
    }

    it("RF-NUC-86 (sin pausa): el caso de las pruebas siguientes SÍ avisa si nada lo pausa, y «Saldando cuentas» no lo pausa", async () => {
      const [plain, settling] = [await newHome(), await newHome()];
      const [a, b] = [await overdueNotices(plain.id), await overdueNotices(settling.id)];
      await setStatus(settling.id, "SETTLING");
      await scanReminders({ now: new Date() });
      expect(await keysOf(plain.id, a.id)).toHaveLength(1);
      expect(await keysOf(settling.id, b.id)).toHaveLength(1);
      expect(await idsIn(ana, settling.id)).toEqual([b.id]);
    });

    it.each([{ scanned: true }, { scanned: false }])(
      "RF-NUC-86 (por módulo; sin panel ni agenda), RF-NUC-58 (recordatorios): con el módulo desactivado no avisa ni aparece; al reactivarlo vuelve y los avisos perdidos no se envían (trabajo ejecutado mientras tanto: $scanned)",
      async ({ scanned }) => {
        const home = await newHome();
        const { id, followUp } = await overdueNotices(home.id);
        const manual = await createManual(ana, home.id);
        await setModule(home.id, false);
        expect(await idsIn(ana, home.id)).toEqual([manual.id]);
        expect((await ana.get(H(home.id, `/reminders/${id}`))).status).toBe(404);
        for (const action of ["complete", "skip"]) expect((await ana.send("POST", H(home.id, `/reminders/${id}/${action}`))).status, action).toBe(404);
        expect((await ana.send("POST", H(home.id, `/reminders/${id}/snooze`), { until: inDays(5) })).status).toBe(404);
        if (scanned) await scanReminders({ now: new Date() });
        expect(await notificationsOf(home.id)).toEqual([]);

        await setModule(home.id, true);
        expect((await idsIn(ana, home.id)).sort()).toEqual([id, manual.id].sort());
        expect((await rowOf(id)).status).toBe("PENDING");
        await scanReminders({ now: new Date(Date.now() + 60_000) });
        expect(await notificationsOf(home.id)).toEqual([]);
        await scanReminders({ now: followUp });
        expect(await keysOf(home.id, id)).toHaveLength(1);
      },
    );

    it.each([{ scanned: true }, { scanned: false }])(
      "RF-NUC-86 (por hogar; sin panel ni agenda), RF-NUC-25 (recordatorios): archivado no avisa y su lista sale vacía; al reabrirlo vuelven y los avisos perdidos no se envían (trabajo ejecutado mientras tanto: $scanned)",
      async ({ scanned }) => {
        const home = await newHome();
        const { id, followUp } = await overdueNotices(home.id);
        await setStatus(home.id, "ARCHIVED");
        expect(await idsIn(ana, home.id)).toEqual([]);
        if (scanned) await scanReminders({ now: new Date() });
        expect(await notificationsOf(home.id)).toEqual([]);
        await setStatus(home.id, "ACTIVE");
        expect(await idsIn(ana, home.id)).toEqual([id]);
        await scanReminders({ now: new Date(Date.now() + 60_000) });
        expect(await notificationsOf(home.id)).toEqual([]);
        await scanReminders({ now: followUp });
        expect(await keysOf(home.id, id)).toHaveLength(1);
      },
    );
  });

  // ------------------------------------------------------------------ Aislamiento

  describe("aislamiento entre hogares", () => {
    it("RNF-NUC-01 (recordatorios por la API): con un identificador de otro hogar todo responde el mismo 404 que con uno inexistente, aunque el usuario sea miembro de los dos, y nada cambia", async () => {
      const [a, b] = [await newHome(), await newHome("Europe/Madrid", berta)];
      await join(b.id, ana, "ADMIN");
      const target = await createManual(berta, b.id, { title: "Secreto de B", recurrence: { unit: "MONTH", every: 1, anchor: "DUE" } });
      const before = await rowsOf(b.id);
      const ghost = createId();
      for (const [method, rest, body] of [
        ["GET", "", undefined],
        ["PATCH", "", { title: "Tomado" }],
        ["DELETE", "", {}],
        ["POST", "/complete", {}],
        ["POST", "/skip", {}],
        ["POST", "/snooze", { until: inDays(5) }],
      ] as const) {
        const foreign = await call(method, H(a.id, `/reminders/${target.id}${rest}`), body, { cookie: ana.cookie });
        const missing = await call(method, H(a.id, `/reminders/${ghost}${rest}`), body, { cookie: ana.cookie });
        expect(foreign.status, `${method} ${rest}`).toBe(404);
        expect(foreign.text, `${method} ${rest}`).toBe(missing.text);
      }
      expect(await rowsOf(b.id)).toEqual(before);
      expect(await idsIn(ana, a.id)).toEqual([]);
      // Ni el cursor ni el filtro de asignado de otro hogar enseñan nada.
      expect(await idsIn(ana, a.id, `?assignee=${b.ownerMember}`)).toEqual([]);
      const foreignCursor = await ana.get(H(a.id, `/reminders?cursor=${target.id}`));
      expect(foreignCursor.text).not.toContain("Secreto de B");
      // Asignar a un miembro de otro hogar es igual que a uno que no existe.
      const assign = (memberId: string) => ana.send("POST", H(a.id, "/reminders"), { title: "x", dueDate: inDays(3), assigneeMemberIds: [memberId] });
      const [foreignMember, noMember] = [await assign(b.ownerMember), await assign(ghost)];
      expect(foreignMember.status, foreignMember.text).toBe(422);
      expect(foreignMember.text.replaceAll(b.ownerMember, "?")).toBe(noMember.text.replaceAll(ghost, "?"));
    });

    it("RNF-NUC-01 (puerto de los módulos), RF-NUC-80: la misma entidad y la misma clave en dos hogares son dos recordatorios, y ni las referencias ni los identificadores cruzan", async () => {
      const [a, b] = [await newHome(), await newHome("Europe/Madrid", berta)];
      const now = at("2027-05-01T10:00:00Z");
      const [ctxA, ctxB] = [await contextOf(ana, a.id, now), await contextOf(berta, b.id, now)];
      const [inA, inB] = [await upsert(ctxA, itv()), await upsert(ctxB, itv())];
      expect(inA.id).not.toBe(inB.id);
      const before = await rowsOf(b.id);
      await expect(complete(ctxA, inB.id)).rejects.toMatchObject({ status: 404 });
      await expect(skip(ctxA, inB.id)).rejects.toMatchObject({ status: 404 });
      await expect(snooze(ctxA, inB.id, at("2027-05-10T10:00:00Z"))).rejects.toMatchObject({ status: 404 });
      await expect(upsert(ctxA, itv({ dedupeKey: "vehicles.itv:ajeno", assigneeMemberIds: [b.ownerMember] }))).rejects.toMatchObject({ status: 422 });
      expect((await listFor(ctxA, vehicle())).map((item) => item.id)).toEqual([inA.id]);
      await syncFor(ctxA, vehicle(), []);
      await cancelFor(ctxA, vehicle());
      expect((await rowOf(inA.id)).status).toBe("CANCELLED");
      expect(await rowsOf(b.id)).toEqual(before);
    });

    it("RF-NUC-82 (entre hogares): una ejecución que avisa en dos hogares no mezcla destinatarios, aunque compartan usuario, entidad y clave", async () => {
      const [a, b] = [await newHome(), await newHome("Europe/Madrid", berta)];
      const carlosA = await join(a.id, carlos, "MEMBER");
      const anaB = await join(b.id, ana, "MEMBER");
      const now = at("2027-05-01T10:00:00Z");
      const [inA, inB] = [await upsert(await contextOf(ana, a.id, now), itv()), await upsert(await contextOf(berta, b.id, now), itv())];
      await scanReminders({ now: at("2027-05-13T07:00:00Z") });
      expect(await notificationsOf(a.id)).toHaveLength(2);
      expect(await notificationsOf(b.id)).toHaveLength(2);
      expect(await recipientsOf(a.id, inA.id)).toEqual([a.ownerMember, carlosA].sort());
      expect(await recipientsOf(b.id, inB.id)).toEqual([b.ownerMember, anaB].sort());
    });
  });

  // ------------------------------------------------------------------ Manuales y permisos

  describe("recordatorios manuales", () => {
    it("RF-NUC-84 (roles): cualquier miembro crea y completa; LIMITED no edita ni borra, MEMBER solo los propios o asignados, ADMIN y OWNER todos; `canUpdate` y `canDelete` dicen lo mismo", async () => {
      const home = await fullHome();
      const item = (id: string) => H(home.id, `/reminders/${id}`);
      const deEva = await createManual(eva, home.id, { title: "De Eva" });
      const deAna = await createManual(ana, home.id, { title: "De Ana" });
      const asignado = await createManual(ana, home.id, { title: "De Ana para Carlos y Eva", assigneeMemberIds: [home.carlos, home.eva] });
      const deCarlos = await createManual(carlos, home.id, { title: "De Carlos" });
      const allowed: Array<[User, string[]]> = [
        [eva, []],
        [carlos, [asignado.id, deCarlos.id]],
        [dani, [deEva.id, deAna.id, asignado.id, deCarlos.id]],
        [ana, [deEva.id, deAna.id, asignado.id, deCarlos.id]],
      ];
      for (const [user, editable] of allowed) {
        for (const reminder of [deEva, deAna, asignado, deCarlos]) {
          const can = editable.includes(reminder.id);
          const shown = (await user.get(item(reminder.id))).json;
          expect([shown?.["canUpdate"], shown?.["canDelete"]], `${user.name}: ${reminder.title}`).toEqual([can, can]);
          const edited = await user.send("PATCH", item(reminder.id), { notes: `por ${user.name}` });
          expect(edited.status, `${user.name} edita ${reminder.title}: ${edited.text}`).toBe(can ? 200 : 403);
          if (!can) expect((await user.send("DELETE", item(reminder.id))).status, `${user.name} borra ${reminder.title}`).toBe(403);
        }
      }
      expect((await carlos.send("DELETE", item(deCarlos.id))).status).toBe(200);
      expect((await carlos.send("DELETE", item(asignado.id))).status).toBe(200);
      expect((await dani.send("DELETE", item(deAna.id))).status).toBe(200);
      expect((await eva.get(item(deAna.id))).status).toBe(404);
      // LIMITED pospone, completa y omite también los ajenos.
      const otro = await createManual(ana, home.id);
      const tercero = await createManual(ana, home.id);
      expect((await eva.send("POST", H(home.id, `/reminders/${otro.id}/snooze`), { until: inDays(2) })).status).toBe(200);
      const done = await eva.send("POST", H(home.id, `/reminders/${otro.id}/complete`));
      expect(done.status, done.text).toBe(200);
      expect(closing(done).reminder).toMatchObject({ status: "DONE", completedByMemberId: home.eva, completedOn: inDays(0) });
      expect((await eva.send("POST", H(home.id, `/reminders/${tercero.id}/skip`))).status).toBe(200);
      expect((await call("GET", H(home.id, "/reminders"))).status).toBe(401);
    });

    it("RF-NUC-25 (recordatorios): en un hogar archivado toda escritura responde 409 HOUSEHOLD_NOT_WRITABLE a quien tendría permiso, 403 a quien no, y nada cambia", async () => {
      const home = await fullHome();
      const { id } = await createManual(ana, home.id);
      await setStatus(home.id, "ARCHIVED");
      const before = await rowsOf(home.id);
      const writes: Array<[string, string, Record<string, unknown>]> = [
        ["POST", "", { title: "x", dueDate: inDays(3) }],
        ["PATCH", `/${id}`, { title: "x" }],
        ["DELETE", `/${id}`, {}],
        ["POST", `/${id}/complete`, {}],
        ["POST", `/${id}/skip`, {}],
        ["POST", `/${id}/snooze`, { until: inDays(3) }],
      ];
      for (const [method, rest, body] of writes) {
        const reply = await ana.send(method, H(home.id, `/reminders${rest}`), body);
        expect(reply.status, `${method} ${rest}`).toBe(409);
        expect(reply.json?.["code"], `${method} ${rest}`).toBe("HOUSEHOLD_NOT_WRITABLE");
        if (method === "PATCH" || method === "DELETE") expect((await eva.send(method, H(home.id, `/reminders${rest}`), body)).status).toBe(403);
      }
      expect(await rowsOf(home.id)).toEqual(before);
    });

    it("RF-NUC-84 (validación): exactamente una de las dos fechas, antelaciones en días enteros en los de día completo y asignados que sean miembros activos", async () => {
      const home = await fullHome();
      await integrationDb().updateTable("core_member").set({ status: "REMOVED", leftAt: new Date() }).where("id", "=", home.carlos).execute();
      const create = (body: Record<string, unknown>) => ana.send("POST", H(home.id, "/reminders"), { title: "x", ...body });
      const dueAt = new Date(Date.now() + DAY_MS).toISOString();
      expect((await create({})).status).toBe(422);
      expect((await create({ dueDate: inDays(3), dueAt })).status).toBe(422);
      expect((await create({ dueDate: inDays(3), leadTimes: [90] })).status).toBe(422);
      expect((await create({ dueDate: inDays(3), assigneeMemberIds: [home.carlos] })).status).toBe(422);
      expect((await create({ dueDate: inDays(3), assigneeMemberIds: [home.dani, createId()] })).status).toBe(422);
      expect(await rowsOf(home.id)).toEqual([]);
      const { id } = await createManual(ana, home.id, { dueAt, leadTimes: [90] });
      expect((await ana.send("PATCH", H(home.id, `/reminders/${id}`), { dueDate: inDays(3), dueAt })).status).toBe(422);
      expect((await ana.send("PATCH", H(home.id, `/reminders/${id}`), { assigneeMemberIds: [home.carlos] })).status).toBe(422);
    });

    it("RF-NUC-84 (fechas y textos fuera de rango): 400, y completar en la última fecha admitida termina la serie sin romper la lista", async () => {
      const home = await newHome();
      const url = H(home.id, "/reminders");
      for (const body of [
        { title: "x", dueDate: "9999-12-31" },
        { title: "x", dueDate: "0000-01-01" },
        { title: "x", dueAt: "0001-01-01T00:00:00Z" },
        { title: "x\u0000y", dueDate: "2027-01-01" },
        { title: "x", notes: "\u0000", dueDate: "2027-01-01" },
      ])
        expect((await ana.send("POST", url, body)).status, JSON.stringify(body)).toBe(400);
      expect((await ana.get(`${url}?to=9999-12-31`)).status).toBe(400);
      const last = await ana.send("POST", url, { title: "Última", dueDate: "2199-12-31", recurrence: { unit: "DAY", every: 1, anchor: "DUE" } });
      expect(last.status, last.text).toBe(201);
      const done = await ana.send("POST", `${url}/${String(last.json?.["id"])}/complete`, {});
      expect(done.status, done.text).toBe(200);
      expect(done.json?.["next"]).toBeNull();
      expect((await ana.get(url)).status).toBe(200);
    });

    it("RF-NUC-84 (edición): cambiar el título conserva el aplazamiento y cambiar la fecha lo quita; un cerrado no se edita; borrar una serie la termina", async () => {
      const home = await newHome();
      const recurrence = { unit: "MONTH", every: 1, anchor: "DUE" };
      const { id } = await createManual(ana, home.id, { recurrence, notes: "con notas" });
      const url = H(home.id, `/reminders/${id}`);
      expect((await ana.send("POST", `${url}/snooze`, { until: inDays(3) })).json?.["snoozedUntil"]).not.toBeNull();
      const renamed = await ana.send("PATCH", url, { title: "Abonar", notes: null });
      expect(renamed.json).toMatchObject({ title: "Abonar", notes: null });
      expect(renamed.json?.["snoozedUntil"]).not.toBeNull();
      const moved = await ana.send("PATCH", url, { dueDate: inDays(40) });
      expect(moved.json).toMatchObject({ title: "Abonar", dueDate: inDays(40), snoozedUntil: null, recurrence: { unit: "MONTH", every: 1, anchor: "DUE", until: null } });
      const next = closing(await ana.send("POST", `${url}/complete`)).next as Item;
      const closed = await ana.send("PATCH", url, { title: "Tarde" });
      expect(closed.status).toBe(409);
      expect(closed.json?.["code"]).toBe("REMINDER_NOT_PENDING");
      expect((await ana.send("DELETE", H(home.id, `/reminders/${next.id}`))).status).toBe(200);
      expect((await ana.get(H(home.id, `/reminders/${next.id}`))).status).toBe(404);
      expect((await ana.send("POST", H(home.id, `/reminders/${next.id}/complete`))).status).toBe(404);
      expect(await idsIn(ana, home.id)).toEqual([]);
    });

    it("RF-NUC-84 (solo manuales): los de un módulo se ven y se completan, pero editarlos o borrarlos responde 409 REMINDER_NOT_MANUAL", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id), itv({ dueDate: inDays(20) }));
      for (const [method, body] of [["PATCH", { title: "Mío" }], ["DELETE", {}]] as const) {
        const reply = await ana.send(method, H(home.id, `/reminders/${id}`), body);
        expect(reply.status).toBe(409);
        expect(reply.json?.["code"]).toBe("REMINDER_NOT_MANUAL");
      }
      expect((await ana.get(H(home.id, `/reminders/${id}`))).json).toMatchObject({ canUpdate: false, canDelete: false, kind: "vehicles.itv", path: `/h/${home.id}/vehicles/coche` });
      expect((await ana.send("POST", H(home.id, `/reminders/${id}/complete`))).status).toBe(200);
    });

    it("RF-NUC-36 (recordatorios de un módulo), RF-NUC-80 (título con clave i18n): con acceso NONE no existen para ese miembro, tampoco en la actividad; el resto los ve en el idioma de su petición", async () => {
      const home = await fullHome();
      await setAccess(home.id, home.carlos, "vehicles", "NONE");
      const { id } = await upsert(await contextOf(ana, home.id), itv({ dueDate: inDays(20), assigneeMemberIds: [home.carlos, home.dani] }));
      expect(await idsIn(carlos, home.id)).toEqual([]);
      const url = H(home.id, `/reminders/${id}`);
      expect((await carlos.get(url)).status).toBe(404);
      for (const [method, rest, body] of [["PATCH", "", { title: "x" }], ["DELETE", "", {}], ["POST", "/complete", {}], ["POST", "/skip", {}], ["POST", "/snooze", { until: inDays(3) }]] as const) {
        expect((await carlos.send(method, `${url}${rest}`, body)).status, `${method} ${rest}`).toBe(404);
      }
      expect((await list(dani, home.id, "", { "accept-language": "es" })).items.map((item) => item.title)).toEqual(["Vehículos"]);
      expect((await list(dani, home.id, "", { "accept-language": "en" })).items.map((item) => item.title)).toEqual(["Vehicles"]);
      expect((await dani.send("POST", `${url}/complete`)).status).toBe(200);
      expect((await dani.get(H(home.id, "/activity"))).text).toContain("core.reminder.completed");
      expect((await carlos.get(H(home.id, "/activity"))).text).not.toContain("core.reminder.completed");
    });
  });

  // ------------------------------------------------------------------ Completar, omitir y posponer

  describe("completar, omitir y posponer", () => {
    const monthly = { unit: "MONTH", every: 1, anchor: "DUE" } as const;

    it("RF-NUC-83 (dos veces a la vez): completar muchas veces a la vez deja UN hecho y UN siguiente, y todas las respuestas dicen lo mismo", async () => {
      const home = await fullHome();
      const { id } = await createManual(ana, home.id, { recurrence: monthly, assigneeMemberIds: [home.eva] });
      const replies = await Promise.all(Array.from({ length: 8 }, (_, index) => [ana, dani, carlos, eva][index % 4]!.send("POST", H(home.id, `/reminders/${id}/complete`))));
      expect(replies.map((reply) => reply.status)).toEqual(replies.map(() => 200));
      const rows = await rowsOf(home.id);
      expect(rows.map((row) => row.status).sort()).toEqual(["DONE", "PENDING"]);
      const next = rows.find((row) => row.status === "PENDING");
      expect(new Set(replies.map((reply) => closing(reply).next?.id))).toEqual(new Set([next?.id]));
      expect(new Set(replies.map((reply) => closing(reply).reminder.completedByMemberId)).size).toBe(1);
      expect(await assigneesOf(next?.id ?? "")).toEqual([home.eva]);
      expect(await eventsOf(home.id, "core.reminder.completed")).toHaveLength(1);
      const activity = (await integrationDb().selectFrom("core_activity").select("event").where("householdId", "=", home.id).execute()).filter((row) => row.event.startsWith("core.reminder."));
      expect(activity).toHaveLength(1);
    });

    it("RF-NUC-83 (completar y omitir a la vez): gana una de las dos y hay un solo siguiente", async () => {
      const home = await newHome();
      for (let round = 0; round < 3; round += 1) {
        const { id } = await createManual(ana, home.id, { recurrence: monthly });
        const replies = await Promise.all(["skip", "complete", "skip", "complete"].map((action) => ana.send("POST", H(home.id, `/reminders/${id}/${action}`))));
        const { status, seriesId } = await rowOf(id);
        // Omitir no es repetible: si ganó «omitir», una sola respuesta correcta; si no, las dos de «completar».
        expect(replies.filter((reply) => reply.status === 200)).toHaveLength(status === "SKIPPED" ? 1 : 2);
        expect(replies.filter((reply) => reply.status === 409).every((reply) => reply.json?.["code"] === "REMINDER_NOT_PENDING")).toBe(true);
        expect((await rowsOf(home.id)).filter((row) => row.seriesId === seriesId).map((row) => row.status).sort()).toEqual(["PENDING", status].sort());
      }
    });

    it("RF-NUC-83 (estados): completar uno hecho devuelve lo mismo y el pendiente actual de la serie; omitido, 409; cancelado o borrado, 404", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id);
      const post = (id: string, action: string) => ana.send("POST", H(home.id, `/reminders/${id}/${action}`));
      const first = await createManual(ana, home.id, { recurrence: monthly });
      const second = closing(await post(first.id, "complete")).next as Item;
      const third = closing(await post(second.id, "complete")).next as Item;
      const again = await post(first.id, "complete");
      expect(again.status).toBe(200);
      expect(closing(again)).toMatchObject({ reminder: { id: first.id, status: "DONE" }, next: { id: third.id } });
      expect(await rowsOf(home.id)).toHaveLength(3);

      const skipped = closing(await post(third.id, "skip"));
      expect(skipped).toMatchObject({ reminder: { id: third.id, status: "SKIPPED", completedOn: null }, next: { status: "PENDING" } });
      for (const [id, action] of [[third.id, "complete"], [third.id, "skip"], [first.id, "skip"]] as const) {
        const reply = await post(id, action);
        expect(reply.status, `${action} ${id}`).toBe(409);
        expect(reply.json?.["code"]).toBe("REMINDER_NOT_PENDING");
      }
      const cancelled = await upsert(ctx, itv({ dueDate: inDays(20) }));
      await cancelFor(ctx, vehicle());
      for (const action of ["complete", "skip"]) expect((await post(cancelled.id, action)).status, action).toBe(404);
      await expect(complete(ctx, cancelled.id)).rejects.toMatchObject({ status: 404 });
    });

    it("RF-NUC-83 (ancla DUE): suma a la fecha prevista sin derivar a fin de mes, y una atrasada varios ciclos no deja dos ocurrencias seguidas", async () => {
      const home = await newHome();
      const first = await upsert(await contextOf(ana, home.id, at("2027-01-02T10:00:00Z")), itv({ dueDate: "2027-01-31", recurrence: monthly, leadTimes: [2880], notes: "n" }));
      const second = (await complete(await contextOf(ana, home.id, at("2027-01-31T12:00:00Z")), first.id)).next;
      expect(second).toMatchObject({ status: "PENDING", dueDate: "2027-02-28", dedupeKey: "vehicles.itv:coche" });
      expect(await rowOf(second?.id ?? "")).toMatchObject({ leadTimes: [2880], notes: "n", titleKey: "vehicles.module.name", kind: "vehicles.itv", refId: "coche" });
      const third = (await complete(await contextOf(ana, home.id, at("2027-02-28T12:00:00Z")), second?.id ?? "")).next;
      expect(third?.dueDate).toBe("2027-03-31");
      const late = (await complete(await contextOf(ana, home.id, at("2027-06-10T12:00:00Z")), third?.id ?? "")).next;
      expect(late?.dueDate).toBe("2027-06-30");
      // El siguiente avisa con sus antelaciones, y cada evento lleva la clave con la que lo creó el módulo.
      await scanReminders({ now: at("2027-06-28T07:00:00Z") });
      expect(await keysOf(home.id, late?.id ?? "")).toEqual(["2027-06-30:2880"]);
      const events = await eventsOf(home.id, "core.reminder.completed");
      expect(events).toHaveLength(3);
      expect(events.find((payload) => payload["reminderId"] === first.id)).toEqual({
        reminderId: first.id,
        ref: vehicle(),
        kind: "vehicles.itv",
        dedupeKey: "vehicles.itv:coche",
        completedOn: "2027-01-31",
        completedByMemberId: home.ownerMember,
        nextReminderId: second?.id,
        // El módulo lo cerró con el puerto: es su propio eco (RF-NUC-169 h).
        origin: "MODULE",
      });
    });

    it("RF-NUC-83 (ancla COMPLETION): suma al día en que se hizo de verdad, también si es anterior a hoy", async () => {
      const home = await newHome();
      const recurrence = { unit: "MONTH", every: 6, anchor: "COMPLETION" } as const;
      const first = await upsert(await contextOf(ana, home.id, at("2027-01-02T10:00:00Z")), itv({ dueDate: "2027-01-10", recurrence }));
      const closed = await complete(await contextOf(ana, home.id, at("2027-02-20T10:00:00Z")), first.id, { completedOn: "2027-02-15" });
      expect(closed.next?.dueDate).toBe("2027-08-15");
      expect((await rowOf(first.id)).completedOn).toBe("2027-02-15");
      const second = await complete(await contextOf(ana, home.id, at("2027-08-01T10:00:00Z")), closed.next?.id ?? "");
      expect(second.next?.dueDate).toBe("2028-02-01");
    });

    it("RF-NUC-83 (fin de la serie y omitir): `until` es la última fecha posible, incluida; omitir crea el siguiente; uno que no se repite no tiene siguiente", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-01-05T10:00:00Z"));
      const first = await upsert(ctx, itv({ dueDate: "2027-01-10", recurrence: { ...monthly, until: "2027-02-10" } }));
      const second = (await skip(ctx, first.id)).next;
      expect(second?.dueDate).toBe("2027-02-10");
      expect((await complete(ctx, second?.id ?? "")).next).toBeNull();
      const single = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:una", dueDate: "2027-01-10" }));
      expect((await complete(ctx, single.id)).next).toBeNull();
      expect((await rowsOf(home.id)).map((row) => row.status).sort()).toEqual(["DONE", "DONE", "SKIPPED"]);
    });

    it("RF-NUC-83 (series con hora, cambio de hora): una diaria conserva su hora de pared a través del 28-03-2027 en Madrid", async () => {
      const home = await newHome();
      const daily = { unit: "DAY", every: 1, anchor: "DUE" } as const;
      const created = await contextOf(ana, home.id, at("2027-03-26T12:00:00Z"));
      async function walk(dedupeKey: string, dueAt: string, steps: Array<[string, string]>) {
        let { id } = await upsert(created, itv({ dedupeKey, dueAt: at(dueAt), leadTimes: [], recurrence: daily }));
        for (const [now, expected] of steps) {
          const { next } = await complete(await contextOf(ana, home.id, at(now)), id);
          expect(next?.dueAt?.toISOString(), `${dedupeKey} tras ${now}`).toBe(expected);
          id = next?.id ?? "";
        }
      }
      // A las 10:00.
      await walk("vehicles.itv:10", "2027-03-27T09:00:00Z", [
        ["2027-03-27T09:30:00Z", "2027-03-28T08:00:00.000Z"],
        ["2027-03-28T08:10:00Z", "2027-03-29T08:00:00.000Z"],
      ]);
      // A las 02:30, hora que el día 28 no existe: ese día a las 03:30, y al siguiente otra vez a las 02:30.
      await walk("vehicles.itv:0230", "2027-03-27T01:30:00Z", [
        ["2027-03-27T02:00:00Z", "2027-03-28T01:30:00.000Z"],
        ["2027-03-28T02:00:00Z", "2027-03-29T00:30:00.000Z"],
      ]);
    });

    it("RF-NUC-83 (día de realización): admite un día anterior; mañana cuenta como hoy y más allá responde 422", async () => {
      const home = await newHome();
      const done = async (completedOn: string) => {
        const { id } = await createManual(ana, home.id);
        return { id, reply: await ana.send("POST", H(home.id, `/reminders/${id}/complete`), { completedOn }) };
      };
      expect(closing((await done(inDays(-4))).reply).reminder.completedOn).toBe(inDays(-4));
      expect(closing((await done(inDays(1))).reply).reminder.completedOn).toBe(inDays(0));
      const future = await done(inDays(2));
      expect(future.reply.status).toBe(422);
      expect((await rowOf(future.id)).status).toBe("PENDING");
    });

    it("RF-NUC-83 (posponer): un día son las 09:00 en la zona del hogar; un instante, tal cual; una fecha que no es futura, 422; uno cerrado, 409", async () => {
      const home = await newHome("Asia/Tokyo"); // UTC+9 todo el año: las 09:00 son las 00:00 UTC.
      const { id } = await createManual(ana, home.id);
      const send = (until: string) => ana.send("POST", H(home.id, `/reminders/${id}/snooze`), { until });
      const day = inDays(5);
      const byDay = await send(day);
      expect(byDay.status, byDay.text).toBe(200);
      expect(new Date(String(byDay.json?.["snoozedUntil"])).toISOString()).toBe(`${day}T00:00:00.000Z`);
      const instant = new Date(Date.now() + 3 * HOUR_MS).toISOString();
      expect(new Date(String((await send(instant)).json?.["snoozedUntil"])).toISOString()).toBe(instant);
      for (const past of [inDays(-2), new Date(Date.now() - 60_000).toISOString()]) expect((await send(past)).status, past).toBe(422);
      expect((await rowOf(id)).snoozedUntil?.toISOString()).toBe(instant);
      const ctx = await contextOf(ana, home.id);
      await expect(snooze(ctx, id, ctx.now)).rejects.toMatchObject({ status: 422 });
      expect((await ana.send("POST", H(home.id, `/reminders/${id}/complete`))).status).toBe(200);
      const closed = await send(inDays(6));
      expect(closed.status).toBe(409);
      expect(closed.json?.["code"]).toBe("REMINDER_NOT_PENDING");
    });

    it("RF-NUC-83 (encolable sin conexión), RF-NUC-160 (completar un recordatorio): con la misma Idempotency-Key repite la respuesta con la cabecera de reenvío; sin ella tampoco crea otro siguiente", async () => {
      const home = await newHome();
      const { id } = await createManual(ana, home.id, { recurrence: monthly });
      const url = H(home.id, `/reminders/${id}/complete`);
      const key = { "idempotency-key": `cola-${createId()}` };
      const first = await ana.send("POST", url, { completedOn: inDays(-1) }, key);
      expect(first.status, first.text).toBe(200);
      expect(first.headers.get("idempotent-replayed")).toBeNull();
      const replayed = await ana.send("POST", url, { completedOn: inDays(-1) }, key);
      expect(replayed.status).toBe(200);
      expect(replayed.headers.get("idempotent-replayed")).toBe("true");
      expect(replayed.json).toEqual(first.json);
      const plain = await ana.send("POST", url, { completedOn: inDays(-1) });
      expect(plain.status).toBe(200);
      expect(plain.headers.get("idempotent-replayed")).toBeNull();
      expect(closing(plain).next?.id).toBe(closing(first).next?.id);
      expect(closing(plain).reminder.completedOn).toBe(inDays(-1));
      expect(await rowsOf(home.id)).toHaveLength(2);
      // Borrado mientras estaba en la cola: 404, y la aplicación lo descarta.
      const gone = await createManual(ana, home.id);
      expect((await ana.send("DELETE", H(home.id, `/reminders/${gone.id}`))).status).toBe(200);
      expect((await ana.send("POST", H(home.id, `/reminders/${gone.id}/complete`), {}, { "idempotency-key": createId() })).status).toBe(404);
    });

    it("RF-NUC-83 (actividad): completar y omitir dejan una entrada cada uno, con el título y quién lo hizo; completar otra vez, ninguna más", async () => {
      const home = await fullHome();
      const [a, b] = [await createManual(ana, home.id, { title: "Purgar radiadores" }), await createManual(ana, home.id, { title: "Podar el seto" })];
      for (const _ of [1, 2]) expect((await eva.send("POST", H(home.id, `/reminders/${a.id}/complete`))).status).toBe(200);
      expect((await carlos.send("POST", H(home.id, `/reminders/${b.id}/skip`))).status).toBe(200);
      const activity = await ana.get(H(home.id, "/activity"));
      expect(activity.status, activity.text).toBe(200);
      const { items } = activity.json as unknown as { items: Array<{ event: string; summary: string; actor: { memberId: string } | null }> };
      const entries = items.filter((entry) => entry.event.startsWith("core.reminder."));
      expect(entries.map((entry) => [entry.event, entry.actor?.memberId])).toEqual([
        ["core.reminder.skipped", home.carlos],
        ["core.reminder.completed", home.eva],
      ]);
      expect(entries[0]?.summary).toContain("Podar el seto");
      expect(entries[1]?.summary).toContain("Purgar radiadores");
    });
  });

  // ------------------------------------------------------------------ Lista

  describe("lista", () => {
    it("RF-NUC-85 (vencido): la misma fecha está vencida en un hogar y en otro todavía no, según la zona de cada uno; con hora, desde ese instante", async () => {
      // Kiritimati (UTC+14) va siempre al menos un día por delante de Pago Pago (UTC-11).
      const [ahead, behind] = [await newHome("Pacific/Kiritimati"), await newHome("Pacific/Pago_Pago")];
      const dueDate = todayIn("Pacific/Pago_Pago", new Date());
      const [inAhead, inBehind] = [await createManual(ana, ahead.id, { dueDate }), await createManual(ana, behind.id, { dueDate })];
      expect(inAhead).toMatchObject({ dueOn: dueDate, overdue: true, status: "PENDING" });
      expect(inBehind).toMatchObject({ dueOn: dueDate, overdue: false });
      const past = await createManual(ana, behind.id, { dueAt: new Date(Date.now() - 60_000).toISOString() });
      const future = await createManual(ana, behind.id, { dueAt: new Date(Date.now() + 10 * 60_000).toISOString() });
      expect([past.overdue, future.overdue]).toEqual([true, false]);
      // Hecho deja de estar vencido.
      expect(closing(await ana.send("POST", H(ahead.id, `/reminders/${inAhead.id}/complete`))).reminder.overdue).toBe(false);
    });

    it("RF-NUC-84 (lista): los pendientes por vencimiento, con filtros por fechas, entidad, asignado y estado; los cerrados, de lo último a lo más antiguo", async () => {
      const home = await fullHome();
      const ctx = await contextOf(ana, home.id);
      const far = await createManual(ana, home.id, { title: "Lejos", dueDate: inDays(50) });
      const noon = new Date(`${inDays(10)}T12:00:00Z`).toISOString();
      const timed = await createManual(ana, home.id, { title: "Con hora", dueAt: noon, assigneeMemberIds: [home.carlos, home.eva] });
      const near = await createManual(ana, home.id, { title: "Cerca", dueDate: inDays(2), assigneeMemberIds: [home.dani] });
      const car = await upsert(ctx, itv({ dueDate: inDays(20) }));
      const bike = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:moto", ref: vehicle("moto"), dueDate: inDays(30) }));
      const all = [near.id, timed.id, car.id, bike.id, far.id];
      expect(await idsIn(ana, home.id)).toEqual(all);
      expect(await idsIn(ana, home.id, "?status=PENDING")).toEqual(all);
      // Los dos extremos, incluidos.
      expect(await idsIn(ana, home.id, `?from=${inDays(10)}&to=${inDays(30)}`)).toEqual([timed.id, car.id, bike.id]);
      expect(await idsIn(ana, home.id, `?from=${inDays(11)}&to=${inDays(29)}`)).toEqual([car.id]);
      expect(await idsIn(ana, home.id, "?refModule=vehicles")).toEqual([car.id, bike.id]);
      expect(await idsIn(ana, home.id, "?refModule=vehicles&refType=vehicle&refId=moto")).toEqual([bike.id]);
      expect(await idsIn(ana, home.id, `?assignee=${home.carlos}`)).toEqual([timed.id]);
      expect((await list(ana, home.id, `?assignee=${home.carlos}`)).items[0]?.assigneeMemberIds.slice().sort()).toEqual([home.carlos, home.eva].sort());

      expect((await ana.send("POST", H(home.id, `/reminders/${far.id}/complete`))).status).toBe(200);
      expect((await ana.send("POST", H(home.id, `/reminders/${near.id}/skip`))).status).toBe(200);
      expect((await ana.send("POST", H(home.id, `/reminders/${timed.id}/complete`))).status).toBe(200);
      await cancelFor(ctx, vehicle("moto"));
      expect(await idsIn(ana, home.id)).toEqual([car.id]);
      expect(await idsIn(ana, home.id, "?status=CLOSED")).toEqual([timed.id, near.id, far.id]);
      expect(await idsIn(ana, home.id, "?status=DONE")).toEqual([timed.id, far.id]);
      expect(await idsIn(ana, home.id, "?status=SKIPPED")).toEqual([near.id]);
      expect(await idsIn(ana, home.id, `?status=CLOSED&assignee=${home.dani}`)).toEqual([near.id]);
    });

    it("RF-NUC-84 (paginación): por cursor, sin repetir ni saltarse, también con vencimientos iguales y con cerrados", async () => {
      const home = await newHome();
      for (let index = 0; index < 4; index += 1) await createManual(ana, home.id, { title: `Igual ${index}`, dueDate: inDays(10) });
      for (const hour of ["09", "09", "18"]) await createManual(ana, home.id, { title: `Hora ${hour}`, dueAt: `${inDays(10)}T${hour}:00:00Z` });
      await createManual(ana, home.id, { title: "Antes", dueDate: inDays(9) });
      const walk = async (query: string) => {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const page: { items: Item[]; nextCursor: string | null } = await list(ana, home.id, `?limit=2${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
          expect(page.items.length).toBeLessThanOrEqual(2);
          seen.push(...page.items.map((item) => item.id));
          cursor = page.nextCursor;
        } while (cursor && seen.length < 50);
        return seen;
      };
      const pending = await idsIn(ana, home.id);
      expect(new Set(pending).size).toBe(8);
      expect(await walk("")).toEqual(pending);
      for (const id of pending.slice(0, 5)) expect((await ana.send("POST", H(home.id, `/reminders/${id}/complete`))).status).toBe(200);
      const closed = await idsIn(ana, home.id, "?status=CLOSED");
      expect(closed).toHaveLength(5);
      expect(await walk("&status=CLOSED")).toEqual(closed);
    });
  });

  // ------------------------------------------------------------------ Puerto de los módulos

  describe("servicio para módulos", () => {
    it("RF-NUC-80 (upsert): la misma clave no duplica y actualiza fecha, título y asignados; sin cambios no escribe nada", async () => {
      const home = await fullHome();
      const first = await upsert(await contextOf(ana, home.id, at("2027-05-01T10:00:00Z")), itv({ assigneeMemberIds: [home.carlos] }));
      const written = await rowOf(first.id);
      const same = await upsert(await contextOf(ana, home.id, at("2027-05-02T10:00:00Z")), itv({ assigneeMemberIds: [home.carlos] }));
      expect(same.id).toBe(first.id);
      expect(await rowOf(first.id)).toEqual(written);
      const { titleKey: _, ...rest } = itv() as unknown as Record<string, unknown>;
      const changed = await upsert(
        await contextOf(ana, home.id, at("2027-05-03T10:00:00Z")),
        { ...rest, title: "ITV del coche", dueDate: "2027-06-20", assigneeMemberIds: [home.dani, home.eva] } as unknown as UpsertInput,
      );
      expect(changed).toMatchObject({ id: first.id, status: "PENDING", dueDate: "2027-06-20", dedupeKey: "vehicles.itv:coche" });
      expect(await rowOf(first.id)).toMatchObject({ title: "ITV del coche", titleKey: null, dueDate: "2027-06-20" });
      expect(await assigneesOf(first.id)).toEqual([home.dani, home.eva].sort());
      expect(await rowsOf(home.id)).toHaveLength(1);
    });

    it("RF-NUC-80 (upsert simultáneo): varios con la misma clave dejan un solo recordatorio y ninguno falla", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const results = await Promise.all(Array.from({ length: 8 }, () => upsert(ctx, itv())));
      expect(new Set(results.map((item) => item.id)).size).toBe(1);
      expect(await rowsOf(home.id)).toHaveLength(1);
      // Otro tanto con uno ya existente y fechas distintas: gana una cualquiera, entera.
      await Promise.all(["2027-07-01", "2027-07-02", "2027-07-03"].map((dueDate) => upsert(ctx, itv({ dueDate }))));
      const rows = await rowsOf(home.id);
      expect(rows).toHaveLength(1);
      expect(["2027-07-01", "2027-07-02", "2027-07-03"]).toContain(rows[0]?.dueDate);
    });

    it("RF-NUC-80 (volver a declarar una serie): con la fecha de una ocurrencia ya hecha, el pendiente no retrocede ni se duplica", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-20T10:00:00Z"));
      const declared = itv({ recurrence: { unit: "YEAR", every: 1, anchor: "DUE" } });
      const { next } = await complete(ctx, (await upsert(ctx, declared)).id);
      expect(next?.dueDate).toBe("2028-05-20");
      expect(await upsert(ctx, declared)).toMatchObject({ id: next?.id, status: "PENDING", dueDate: "2028-05-20" });
      expect((await rowsOf(home.id)).map((row) => row.status).sort()).toEqual(["DONE", "PENDING"]);
    });

    it("RF-NUC-80, RF-NUC-83 (declarar mientras alguien completa): el upsert que espera al cierre de una serie no falla ni duplica: encuentra el siguiente, que ya tiene la clave", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-20T10:00:00Z"));
      const declared = itv({ recurrence: { unit: "YEAR", every: 1, anchor: "DUE" } });
      const { id } = await upsert(ctx, declared);
      // El cierre queda sin confirmar hasta que el upsert está esperando por él.
      let waiting: Promise<unknown> = Promise.resolve();
      const nextId = await ctx.db.transaction(async (tx) => {
        const { next } = await complete(ctx, id, { tx });
        waiting = upsert(ctx, declared).then(
          (record) => record.id,
          (error: unknown) => error,
        );
        await waitForLockWaiters(1);
        return next?.id;
      });
      expect(await waiting).toBe(nextId);
      expect((await rowsOf(home.id)).map((row) => row.status).sort()).toEqual(["DONE", "PENDING"]);
    });

    it("RF-NUC-80, RF-NUC-83 (cancelar mientras alguien completa): un cancelFor que espera al cierre de una serie cancela también el siguiente: la entidad no se queda con uno pendiente", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-20T10:00:00Z"));
      const { id } = await upsert(ctx, itv({ recurrence: { unit: "YEAR", every: 1, anchor: "DUE" } }));
      let waiting: Promise<unknown> = Promise.resolve();
      await ctx.db.transaction(async (tx) => {
        await complete(ctx, id, { tx });
        waiting = cancelFor(ctx, vehicle()).catch((error: unknown) => error);
        await waitForLockWaiters(1);
      });
      expect(await waiting).toBeUndefined();
      expect((await rowsOf(home.id)).map((row) => row.status).sort()).toEqual(["CANCELLED", "DONE"]);
    });

    it("RF-NUC-84 (final de una serie): cambiar «hasta» no mueve la serie del día 31", async () => {
      const home = await newHome();
      const input = (until?: string) => itv({ dueDate: "2027-01-31", recurrence: { unit: "MONTH", every: 1, anchor: "DUE", ...(until ? { until } : {}) } });
      const first = await upsert(await contextOf(ana, home.id, at("2027-01-20T10:00:00Z")), input());
      const february = await complete(await contextOf(ana, home.id, at("2027-01-31T10:00:00Z")), first.id);
      expect(february.next?.dueDate).toBe("2027-02-28");
      await upsert(await contextOf(ana, home.id, at("2027-02-01T10:00:00Z")), input("2027-12-31"));
      const march = await complete(await contextOf(ana, home.id, at("2027-02-28T10:00:00Z")), february.next?.id as string);
      expect(march.next).toMatchObject({ dueDate: "2027-03-31", recurrence: { until: "2027-12-31" } });
    });

    it("RF-NUC-81 (cambiar las antelaciones): no descarta el aviso de vencimiento que espera al siguiente pase", async () => {
      const home = await newHome();
      const dueAt = at("2027-05-20T08:01:00Z");
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-20T06:00:00Z")), itv({ dueAt, leadTimes: [] }));
      await upsert(await contextOf(ana, home.id, at("2027-05-20T08:03:00Z")), itv({ dueAt, leadTimes: [15] }));
      await scanReminders({ now: at("2027-05-20T08:05:00Z") });
      expect((await notificationsOf(home.id)).map((row) => row.dedupeKey)).toEqual([`reminder:${id}:${dueAt.toISOString()}:0`]);
    });

    it("RF-NUC-81 (fallos aislados): uno que no se puede avisar no calla a los demás del hogar", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-19T10:00:00Z"));
      for (const key of ["a", "b", "c", "d"]) await upsert(ctx, itv({ dedupeKey: `vehicles.itv:${key}`, ref: vehicle(key) }));
      const [broken] = await rowsOf(home.id);
      await integrationDb().updateTable("core_reminder").set({ titleParams: JSON.stringify({ km: null }) }).where("id", "=", broken?.id as string).execute();
      await expect(scanReminders({ now: at("2027-05-20T07:00:00Z") })).rejects.toThrow();
      expect(await notificationsOf(home.id)).toHaveLength(3);
      // El trabajo recorre todos los hogares: se retira para no hacer fallar a las demás pruebas.
      await integrationDb().deleteFrom("core_reminder").where("id", "=", broken?.id as string).execute();
    });

    it("RF-NUC-87: mover la estimación reinicia los avisos y quita el aplazamiento, sin duplicar el recordatorio ni repetir los avisos ya enviados para una fecha idéntica", async () => {
      const home = await newHome();
      const { id } = await upsert(await contextOf(ana, home.id, at("2027-05-01T10:00:00Z")), itv());
      await scanReminders({ now: at("2027-05-13T07:00:00Z") });
      await snooze(await contextOf(ana, home.id, at("2027-05-13T08:00:00Z")), id, at("2027-05-30T10:00:00Z"));
      const moved = await upsert(await contextOf(ana, home.id, at("2027-05-13T09:00:00Z")), itv({ dueDate: "2027-05-21" }));
      expect(moved.id).toBe(id);
      expect((await rowOf(id)).snoozedUntil).toBeNull();
      await scanReminders({ now: at("2027-05-14T07:00:00Z") });
      expect(await keysOf(home.id, id)).toEqual(["2027-05-20:10080", "2027-05-21:10080"]);
      // Vuelve a la fecha de antes: lo ya avisado no se repite y lo que queda, sí se avisa.
      await upsert(await contextOf(ana, home.id, at("2027-05-14T08:00:00Z")), itv());
      await scanReminders({ now: at("2027-05-14T08:05:00Z") });
      expect(await notificationsOf(home.id)).toHaveLength(2);
      await scanReminders({ now: at("2027-05-19T07:00:00Z") });
      expect(await keysOf(home.id, id)).toEqual(["2027-05-20:10080", "2027-05-20:1440", "2027-05-21:10080"]);
      expect(await rowsOf(home.id)).toHaveLength(1);
    });

    it("RF-NUC-80 (upsert sobre uno cerrado): cancelado, lo reactiva; hecho u omitido con el mismo vencimiento, no lo resucita; con otro, crea uno nuevo que se queda la clave", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const first = await upsert(ctx, itv());
      await cancelFor(ctx, vehicle());
      expect((await rowOf(first.id)).status).toBe("CANCELLED");
      expect(await upsert(ctx, itv())).toMatchObject({ id: first.id, status: "PENDING" });

      let current = first.id;
      for (const [close, status, dueDate] of [[complete, "DONE", "2027-06-20"], [skip, "SKIPPED", "2027-07-20"]] as const) {
        const before = (await rowOf(current)).dueDate as string;
        await close(ctx, current);
        expect(await upsert(ctx, itv({ dueDate: before }))).toMatchObject({ id: current, status });
        const renewed = await upsert(ctx, itv({ dueDate }));
        expect(renewed.id).not.toBe(current);
        expect(renewed).toMatchObject({ status: "PENDING", dueDate, dedupeKey: "vehicles.itv:coche" });
        expect(await rowOf(current)).toMatchObject({ status, dueDate: before });
        current = renewed.id;
      }
      expect(await rowsOf(home.id)).toHaveLength(3);
    });

    it("RF-NUC-80 (cancelFor): cancela todos los pendientes de la entidad, o solo los de una clase; no toca los hechos ni los de otra entidad", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const done = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:hecho" }));
      await complete(ctx, done.id);
      const inspection = await upsert(ctx, itv());
      const insurance = await upsert(ctx, itv({ kind: "vehicles.insurance", dedupeKey: "vehicles.insurance:coche" }));
      const other = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:moto", ref: vehicle("moto") }));
      const statuses = async () => Promise.all([done, inspection, insurance, other].map(async (item) => (await rowOf(item.id)).status));
      await cancelFor(ctx, vehicle(), "vehicles.insurance");
      expect(await statuses()).toEqual(["DONE", "PENDING", "CANCELLED", "PENDING"]);
      await cancelFor(ctx, vehicle());
      expect(await statuses()).toEqual(["DONE", "CANCELLED", "CANCELLED", "PENDING"]);
      expect(await idsIn(ana, home.id)).toEqual([other.id]);
    });

    it("RF-NUC-80 (syncFor): deja exactamente el conjunto declarado de la entidad: crea, mueve y cancela lo que ya no está", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const other = await upsert(ctx, itv({ dedupeKey: "vehicles.itv:moto", ref: vehicle("moto") }));
      const declare = (key: string, dueDate: string) => itv({ dedupeKey: `vehicles.itv:${key}`, dueDate });
      const pending = async () =>
        (await rowsOf(home.id)).filter((row) => row.status === "PENDING" && row.refId === "coche").map((row) => `${row.dedupeKey}@${row.dueDate}`).sort();
      await syncFor(ctx, vehicle(), [declare("a", "2027-06-01"), declare("b", "2027-06-02")]);
      expect(await pending()).toEqual(["vehicles.itv:a@2027-06-01", "vehicles.itv:b@2027-06-02"]);
      for (const _ of [1, 2]) {
        await syncFor(ctx, vehicle(), [declare("b", "2027-07-02"), declare("c", "2027-06-03")]);
        expect(await pending()).toEqual(["vehicles.itv:b@2027-07-02", "vehicles.itv:c@2027-06-03"]);
      }
      expect((await rowsOf(home.id)).find((row) => row.dedupeKey === "vehicles.itv:a")?.status).toBe("CANCELLED");
      await syncFor(ctx, vehicle(), []);
      expect(await pending()).toEqual([]);
      expect((await rowOf(other.id)).status).toBe("PENDING");
    });

    it("RF-NUC-80 (trabajos y suscriptores): upsertFrom, syncFrom y cancelForFrom hacen lo mismo desde el alcance de un trabajo de hogar, sin miembro que los firme", async () => {
      const home = await newHome();
      const scopes: HouseholdJobScope[] = [];
      await forEachHousehold("vehicles", { now: at("2027-05-01T10:00:00Z") }, async (scope) => void (scope.householdId === home.id && scopes.push(scope)));
      const scope = scopes[0] as HouseholdJobScope;
      const { id } = await upsertFrom(scope, itv());
      expect(await rowOf(id)).toMatchObject({ householdId: home.id, createdByMemberId: null, status: "PENDING" });
      expect((await upsertFrom(scope, itv())).id).toBe(id);
      await syncFrom(scope, vehicle(), [itv({ dedupeKey: "vehicles.itv:otro" })]);
      expect((await rowOf(id)).status).toBe("CANCELLED");
      await cancelForFrom(scope, vehicle());
      expect((await rowsOf(home.id)).map((row) => row.status)).toEqual(["CANCELLED", "CANCELLED"]);
    });

    it("RF-NUC-80 (errores de programación): una entidad que no admite recordatorios, una clase de otro propietario o una clave sin texto se rechazan y no dejan nada", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      for (const wrong of [
        { ref: { moduleId: "vehicles", entityType: "refuel", entityId: "r" } },
        { ref: { moduleId: "vehicles", entityType: "inventada", entityId: "r" } },
        { kind: "pets.vaccine" },
        { titleKey: "vehicles.no.existe" },
      ]) {
        await expect(upsert(ctx, itv(wrong)), JSON.stringify(wrong)).rejects.toBeInstanceOf(ReminderError);
      }
      expect(await rowsOf(home.id)).toEqual([]);
    });

    it("RF-NUC-80, RF-NUC-83 (transacción): si la escritura del módulo se deshace, no queda nada: ni recordatorios, ni cierres, ni actividad, ni eventos", async () => {
      const home = await newHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-01T10:00:00Z"));
      const kept = [];
      for (const key of ["a", "b", "c", "d"]) kept.push(await upsert(ctx, itv({ dedupeKey: `vehicles.itv:${key}`, ref: vehicle(key), recurrence: { unit: "MONTH", every: 1, anchor: "DUE" } })));
      const [a, b, c] = kept as [(typeof kept)[number], (typeof kept)[number], (typeof kept)[number]];
      const activity = () => integrationDb().selectFrom("core_activity").selectAll().where("householdId", "=", home.id).orderBy("id").execute();
      const before = { rows: await rowsOf(home.id), activity: await activity() };
      await expect(
        ctx.db.transaction(async (tx) => {
          await upsert(ctx, itv(), { tx });
          await complete(ctx, a.id, { tx });
          await skip(ctx, b.id, { tx });
          await snooze(ctx, c.id, at("2027-05-10T10:00:00Z"), { tx });
          await syncFor(ctx, vehicle("c"), [], { tx });
          await cancelFor(ctx, vehicle("d"), undefined, { tx });
          throw new Error("se deshace");
        }),
      ).rejects.toThrow("se deshace");
      expect({ rows: await rowsOf(home.id), activity: await activity() }).toEqual(before);
      expect(await integrationDb().selectFrom("core_event_outbox").selectAll().where("householdId", "=", home.id).where("event", "like", "core.reminder.%").execute()).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ Baja de un miembro

  it("RF-NUC-39 (baja mientras alguien completa o edita): quien sale no queda asignado a nada pendiente, vaya antes o después", async () => {
    for (const order of ["baja primero", "completar primero"]) {
      const home = await fullHome();
      const ctx = await contextOf(ana, home.id, at("2027-05-20T10:00:00Z"));
      const { id } = await upsert(ctx, itv({ recurrence: { unit: "YEAR", every: 1, anchor: "DUE" }, assigneeMemberIds: [home.carlos, home.dani] }));
      const leave = () => ana.send("DELETE", H(home.id, `/members/${home.carlos}`), {});
      if (order === "completar primero") {
        let leaving: Promise<Reply> | undefined;
        await ctx.db.transaction(async (tx) => {
          await complete(ctx, id, { tx });
          leaving = leave();
          await waitForLockWaiters(1);
        });
        expect((await leaving)?.status).toBe(200);
      } else {
        let completing: Promise<unknown> | undefined;
        await integrationDb().transaction().execute(async (trx) => {
          // Lo que hace la baja: bloquea el hogar, marca al miembro y lo quita de lo pendiente.
          await trx.selectFrom("core_household").select("id").where("id", "=", home.id).forUpdate().execute();
          await trx.updateTable("core_member").set({ status: "REMOVED", leftAt: new Date() }).where("id", "=", home.carlos).execute();
          await trx.deleteFrom("core_reminder_assignee").where("memberId", "=", home.carlos).execute();
          completing = complete(ctx, id);
          await waitForLockWaiters(1);
        });
        await completing;
      }
      const pending = (await rowsOf(home.id)).find((row) => row.status === "PENDING");
      expect(await assigneesOf(pending?.id as string), order).toEqual([home.dani]);
    }
  });

  it("RF-NUC-39 (recordatorios): al salir o ser expulsado se le quita de los asignados de los PENDIENTES, no de los cerrados ni de otros hogares, y no recibe más avisos", async () => {
    const home = await fullHome();
    const elsewhere = await newHome();
    const carlosElsewhere = await join(elsewhere.id, carlos, "MEMBER");
    const other = await createManual(ana, elsewhere.id, { assigneeMemberIds: [carlosElsewhere] });
    const dueAt = new Date(Date.now() + 10 * DAY_MS);
    const body = { dueAt: dueAt.toISOString(), leadTimes: [], assigneeMemberIds: [home.carlos, home.eva, home.dani] };
    const [pending, closed] = [await createManual(ana, home.id, body), await createManual(ana, home.id, body)];
    expect((await ana.send("POST", H(home.id, `/reminders/${closed.id}/complete`))).status).toBe(200);
    // Carlos sale por su cuenta; a Eva la expulsan.
    expect((await carlos.send("DELETE", H(home.id, `/members/${home.carlos}`))).status).toBe(200);
    expect((await ana.send("DELETE", H(home.id, `/members/${home.eva}`))).status).toBe(200);
    expect(await assigneesOf(pending.id)).toEqual([home.dani]);
    expect(await assigneesOf(closed.id)).toEqual([home.carlos, home.eva, home.dani].sort());
    expect(await assigneesOf(other.id)).toEqual([carlosElsewhere]);
    await scanReminders({ now: dueAt });
    expect(await recipientsOf(home.id, pending.id)).toEqual([home.dani]);
  });
});
