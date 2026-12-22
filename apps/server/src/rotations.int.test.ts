import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EntityRef, MemberRole, ModuleAccess } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type HouseholdContext, type ServerModuleManifest } from "@/core/kernel";
import { cancelByKey, cancelFor, complete, completeFrom, listFor, ReminderError, reopen, skip, skipFrom, snooze, syncFor, upsert } from "@/core/reminders";
import { getRotationFor, getRotationsFor, listRotationsByCurrentMember, removeRotation, upsertRotation } from "@/core/rotations";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Turnos y cierres de rutinas desde un módulo (RF-NUC-168 y RF-NUC-169) contra PostgreSQL REAL,
// con el arranque de verdad. Ningún módulo usa todavía turnos: la entidad `vehicles.vehicle`
// (`remindable`) hace de módulo de mentira por el puerto de `@/core/reminders` y
// `@/core/rotations`, con un contexto de hogar real. Los manuales, por la API.
//
// El reloj: el puerto toma «ahora» de `ctx.now`, así que los casos de calendario usan fechas FIJAS
// de 2027 con los instantes UTC escritos a mano. La API usa la hora real: sus casos, fechas
// relativas a hoy.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

/** Un recordatorio tal y como lo sirve la API. */
interface Item {
  id: string;
  status: string;
  assigneeMemberIds: string[];
  canComplete: boolean;
  rotation: { id: string; mode: string; memberIds: string[]; anchorDate: string | null; currentMemberId: string | null; nextMemberId: string | null } | null;
  missedPolicy: string;
  showInCalendar: boolean;
  overdueNotifyMinutes: number | null;
  recurrence: { weekdays?: number[] | null } | null;
}
type UpsertInput = Parameters<typeof upsert>[1];

const at = (iso: string) => new Date(iso);
const daily = { unit: "DAY", every: 1, anchor: "DUE" } as const;
const weekly = { unit: "WEEK", every: 1, anchor: "DUE" } as const;

describe.skipIf(!integrationDatabaseAvailable())("turnos y rutinas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-rotations-"));

  // Vehículos suscrito a los eventos de recordatorios: con la cola parada, cada emisión se queda
  // en `core_event_outbox` y se puede leer.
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

  let ana: User;
  let carlos: User;
  let dani: User;
  let eva: User;

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;
  const setAccess = async (householdId: string, memberId: string, moduleId: string, access: ModuleAccess) =>
    void (await integrationDb().insertInto("core_member_module_access").values({ householdId, memberId, moduleId, access }).execute());

  /** Hogar de Ana (OWNER) con Dani (ADMIN), Carlos (MEMBER) y Eva (MEMBER), con los módulos de un `HOME`. */
  async function home(timezone = "Europe/Madrid") {
    const created = await ana.send("POST", "/api/v1/households", { name: `Hogar ${createId()}`, type: "HOME", timezone });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json?.["id"]);
    return { id, ana: await memberOf(id, ana.id), dani: await join(id, dani, "ADMIN"), carlos: await join(id, carlos, "MEMBER"), eva: await join(id, eva, "MEMBER") };
  }

  async function contextOf(user: User, householdId: string, now: Date = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }

  const vehicle = (entityId = "coche"): EntityRef => ({ moduleId: "vehicles", entityType: "vehicle", entityId });
  /** Lo que enviaría el módulo: un recordatorio de la entidad, por defecto el 20 de mayo de 2027. */
  const declared = (input: Record<string, unknown> = {}) =>
    ({
      ref: vehicle(),
      kind: "vehicles.itv",
      dedupeKey: "vehicles.itv:coche",
      titleKey: "vehicles.module.name",
      ...(input["dueAt"] === undefined ? { dueDate: "2027-05-20" } : {}),
      ...input,
    }) as UpsertInput;
  /** Una toma: `CONFIRM`, cada día a las 10:00 de Madrid, una hora de margen. */
  const toma = (input: Record<string, unknown> = {}) =>
    declared({
      kind: "vehicles.dose",
      dedupeKey: "vehicles.dose:coche:10",
      dueAt: at("2027-05-20T08:00:00Z"),
      recurrence: daily,
      missedPolicy: "CONFIRM",
      overdueNotifyMinutes: 60,
      leadTimes: [],
      showInCalendar: false,
      ...input,
    });

  const rowsOf = (householdId: string) => integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", householdId).orderBy("createdAt").orderBy("id").execute();
  const rowOf = (id: string) => integrationDb().selectFrom("core_reminder").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const assigneesOf = async (id: string) =>
    (await integrationDb().selectFrom("core_reminder_assignee").select("memberId").where("reminderId", "=", id).orderBy("memberId").execute()).map((row) => row.memberId);
  const turnOf = async (rotationId: string) => (await integrationDb().selectFrom("core_rotation").select("currentMemberId").where("id", "=", rotationId).executeTakeFirstOrThrow()).currentMemberId;
  const eventsOf = async (householdId: string, event: string) =>
    (await integrationDb().selectFrom("core_event_outbox").select("payload").where("householdId", "=", householdId).where("consumer", "=", "vehicles").where("event", "=", event).orderBy("createdAt").orderBy("id").execute()).map(
      (row) => row.payload as Record<string, unknown>,
    );
  const notificationsOf = (householdId: string, type: string) =>
    integrationDb().selectFrom("core_notification").selectAll().where("householdId", "=", householdId).where("type", "=", type).orderBy("recipientMemberId").execute();
  const reminderNotifications = async (householdId: string) =>
    (await integrationDb().selectFrom("core_notification").select("type").where("householdId", "=", householdId).execute()).filter((row) => row.type.startsWith("core.reminder."));

  /** Día civil a `days` de hoy en Madrid. */
  const inDays = (days: number) => addToPlainDate(todayIn("Europe/Madrid", new Date()), { days });
  async function createManual(user: User, householdId: string, body: Record<string, unknown> = {}): Promise<Item> {
    const reply = await user.send("POST", H(householdId, "/reminders"), { title: "Sacar la basura", dueDate: inDays(30), ...body });
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as Item;
  }
  const closing = (reply: Reply) => reply.json as unknown as { reminder: Item; next: Item | null };

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_rotations");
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
    [carlos, dani, eva] = (await Promise.all(["Carlos", "Dani", "Eva"].map(createUser))) as [User, User, User];
  });

  beforeEach(async () => {
    await integrationDb().deleteFrom("core_event_outbox").execute();
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Por ocurrencia

  describe("turno por ocurrencia", () => {
    it("RF-NUC-168 (b, c): completar pasa el turno al siguiente, omitir también y posponer no; cada ocurrencia nace asignada SOLO a quien le toca", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani, h.ana] });
      expect(rotation).toMatchObject({ ref: vehicle(), mode: "OCCURRENCE", memberIds: [h.carlos, h.dani, h.ana], currentMemberId: h.carlos, todayMemberId: h.carlos });
      const first = await upsert(ctx, declared({ recurrence: weekly, rotationId: rotation.id }));
      expect(first.assigneeMemberIds).toEqual([h.carlos]);

      // Lo completa Ana, aunque no era su turno: el turno pasa igual.
      const second = (await complete(ctx, first.id)).next;
      expect(second?.dueDate).toBe("2027-05-27");
      expect(await assigneesOf(second?.id ?? "")).toEqual([h.dani]);
      expect(await turnOf(rotation.id)).toBe(h.dani);

      const third = (await skip(ctx, second?.id ?? "")).next;
      expect(await assigneesOf(third?.id ?? "")).toEqual([h.ana]);
      expect(await turnOf(rotation.id)).toBe(h.ana);

      await snooze(ctx, third?.id ?? "", at("2027-06-01T10:00:00Z"));
      expect(await turnOf(rotation.id)).toBe(h.ana);
      expect(await assigneesOf(third?.id ?? "")).toEqual([h.ana]);

      // Da la vuelta a la lista.
      const fourth = (await complete(ctx, third?.id ?? "")).next;
      expect(await assigneesOf(fourth?.id ?? "")).toEqual([h.carlos]);
      expect(await getRotationFor(ctx, vehicle())).toMatchObject({ id: rotation.id, currentMemberId: h.carlos });
      expect((await listRotationsByCurrentMember(ctx, h.carlos, { moduleId: "vehicles" })).map((item) => item.id)).toEqual([rotation.id]);
      expect(await listRotationsByCurrentMember(ctx, h.dani, { moduleId: "vehicles" })).toEqual([]);
    });

    it("RF-NUC-168 (c, dos veces a la vez): dos `complete` simultáneos avanzan el turno UNA vez y crean UN siguiente", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani, h.eva] });
      const { id } = await upsert(ctx, declared({ recurrence: weekly, rotationId: rotation.id }));
      let waiting: Promise<Awaited<ReturnType<typeof complete>>> | undefined;
      const firstNext = await ctx.db.transaction(async (tx) => {
        const { next } = await complete(ctx, id, { tx });
        waiting = complete(ctx, id);
        await waitForLockWaiters(1);
        return next?.id;
      });
      const second = await waiting;
      expect(second?.next?.id).toBe(firstNext);
      expect((await rowsOf(h.id)).map((row) => row.status).sort()).toEqual(["DONE", "PENDING"]);
      expect(await turnOf(rotation.id)).toBe(h.dani);
      expect(await assigneesOf(firstNext ?? "")).toEqual([h.dani]);
      expect(await eventsOf(h.id, "core.reminder.completed")).toHaveLength(1);
    });

    it("RF-NUC-168 (c, por la API): muchas peticiones a la vez y la misma Idempotency-Key repetida avanzan el turno una sola vez", async () => {
      const h = await home();
      const created = await createManual(ana, h.id, { recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani, h.eva] } });
      const rotationId = created.rotation?.id ?? "";
      const url = H(h.id, `/reminders/${created.id}/complete`);
      const replies = await Promise.all(Array.from({ length: 6 }, (_, index) => [ana, dani, carlos][index % 3]!.send("POST", url)));
      expect(replies.map((reply) => reply.status)).toEqual(replies.map(() => 200));
      expect(new Set(replies.map((reply) => closing(reply).next?.id)).size).toBe(1);
      expect(await turnOf(rotationId)).toBe(h.dani);

      const next = closing(replies[0] as Reply).next as Item;
      expect(next.assigneeMemberIds).toEqual([h.dani]);
      const key = { "idempotency-key": `cola-${createId()}` };
      const first = await carlos.send("POST", H(h.id, `/reminders/${next.id}/complete`), {}, key);
      expect(first.status, first.text).toBe(200);
      const replayed = await carlos.send("POST", H(h.id, `/reminders/${next.id}/complete`), {}, key);
      expect(replayed.headers.get("idempotent-replayed")).toBe("true");
      expect(replayed.json).toEqual(first.json);
      expect(await turnOf(rotationId)).toBe(h.eva);
      expect((await rowsOf(h.id)).filter((row) => row.status === "PENDING")).toHaveLength(1);
    });

    it("RF-NUC-168 (c, sin `recurrence`): el módulo crea cada ocurrencia con `upsert` y la siguiente nace asignada a quien le toca entonces", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] });
      const walk = (dueAt: string) => declared({ kind: "vehicles.wash", dedupeKey: "vehicles.wash:coche", dueAt: at(dueAt), rotationId: rotation.id });
      const first = await upsert(ctx, walk("2027-05-02T08:00:00Z"));
      expect(first.assigneeMemberIds).toEqual([h.carlos]);
      expect((await complete(ctx, first.id)).next).toBeNull();
      expect(await turnOf(rotation.id)).toBe(h.dani);
      const second = await upsert(ctx, walk("2027-05-09T08:00:00Z"));
      expect(second.id).not.toBe(first.id);
      expect(second.assigneeMemberIds).toEqual([h.dani]);
      await skip(ctx, second.id);
      expect((await upsert(ctx, walk("2027-05-16T08:00:00Z"))).assigneeMemberIds).toEqual([h.carlos]);
    });

    it("RF-NUC-168 (a, b): cambiar la rotación reasigna lo pendiente; quien no ve el módulo (acceso NONE) se salta; quitarla deja a cada uno con su asignado", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] });
      const { id } = await upsert(ctx, declared({ recurrence: weekly, rotationId: rotation.id }));
      expect(await assigneesOf(id)).toEqual([h.carlos]);
      const changed = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.dani, h.eva], currentMemberId: h.eva });
      expect(changed.id).toBe(rotation.id);
      expect(await assigneesOf(id)).toEqual([h.eva]);
      // Carlos no ve Vehículos: sigue en la lista, pero no le toca.
      await setAccess(h.id, h.carlos, "vehicles", "NONE");
      await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani], currentMemberId: h.carlos });
      expect(await assigneesOf(id)).toEqual([h.dani]);
      expect((await getRotationsFor(ctx, [vehicle(), vehicle("otro")])).map((item) => [item.memberIds, item.todayMemberId])).toEqual([[[h.carlos, h.dani], h.dani]]);
      // Un miembro de otro hogar o repetido, 422; una entidad que no admite recordatorios, error de programación.
      const elsewhere = await home();
      await expect(upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [elsewhere.carlos] })).rejects.toMatchObject({ status: 422 });
      await expect(upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.dani, h.dani] })).rejects.toMatchObject({ status: 422 });
      await expect(upsertRotation(ctx, vehicle(), { mode: "DAY", memberIds: [h.dani] })).rejects.toMatchObject({ status: 422 });
      await expect(upsertRotation(ctx, { moduleId: "vehicles", entityType: "fuelLog", entityId: "x" }, { mode: "OCCURRENCE", memberIds: [h.dani] })).rejects.toBeInstanceOf(ReminderError);
      await removeRotation(ctx, vehicle());
      expect(await getRotationFor(ctx, vehicle())).toBeNull();
      expect((await rowOf(id)).rotationId).toBeNull();
      expect(await assigneesOf(id)).toEqual([h.dani]);
    });
  });

  // ------------------------------------------------------------------ Por día y por semana

  describe("turno por día y por semana", () => {
    it("RF-NUC-168 (d): DAY sale de la fecha prevista, no de si se hizo, y el cambio de hora de marzo en Madrid no cambia el día ni la hora de pared", async () => {
      const h = await home();
      const ctxAt = (iso: string) => contextOf(ana, h.id, at(iso));
      const ctx = await ctxAt("2027-03-26T10:00:00Z");
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "DAY", memberIds: [h.carlos, h.dani], anchorDate: "2027-03-27" });
      expect(rotation.currentMemberId).toBeNull();
      // Cada día a las 09:00 de Madrid: 08:00Z en invierno, 07:00Z desde el 28 de marzo.
      const first = await upsert(ctx, declared({ dueAt: at("2027-03-27T08:00:00Z"), recurrence: daily, rotationId: rotation.id }));
      expect(first.assigneeMemberIds).toEqual([h.carlos]);
      const second = (await complete(await ctxAt("2027-03-27T10:00:00Z"), first.id)).next;
      expect(second?.dueAt?.toISOString()).toBe("2027-03-28T07:00:00.000Z");
      expect(await assigneesOf(second?.id ?? "")).toEqual([h.dani]);
      const third = (await skip(await ctxAt("2027-03-28T10:00:00Z"), second?.id ?? "")).next;
      expect(await assigneesOf(third?.id ?? "")).toEqual([h.carlos]);
      // Hecha tarde: la siguiente es la del 2 de abril (día 6 desde la partida), que es de Carlos
      // aunque por ocurrencias le tocaría a Dani.
      const late = (await complete(await ctxAt("2027-04-01T10:00:00Z"), third?.id ?? "")).next;
      expect(late?.dueAt?.toISOString()).toBe("2027-04-02T07:00:00.000Z");
      expect(await assigneesOf(late?.id ?? "")).toEqual([h.carlos]);
    });

    it("RF-NUC-168 (d): WEEK va de lunes a domingo en la zona del hogar, también la noche del cambio de hora de octubre", async () => {
      const h = await home();
      const ctxAt = (iso: string) => contextOf(ana, h.id, at(iso));
      const ctx = await ctxAt("2027-10-20T10:00:00Z");
      // Semana del 18 de octubre: Carlos; del 25 al 31: Dani; desde el 1 de noviembre: Carlos.
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "WEEK", memberIds: [h.carlos, h.dani], anchorDate: "2027-10-20" });
      expect(rotation.todayMemberId).toBe(h.carlos);
      // A las 00:30 de Madrid: el domingo 31 son las 22:30Z del 30 (en verano) y el lunes 1 de
      // noviembre, las 23:30Z del 31 (en invierno). Por el día UTC saldría al revés.
      const sunday = await upsert(ctx, declared({ dueAt: at("2027-10-30T22:30:00Z"), recurrence: daily, rotationId: rotation.id }));
      expect(sunday.assigneeMemberIds).toEqual([h.dani]);
      const monday = (await complete(await ctxAt("2027-10-31T10:00:00Z"), sunday.id)).next;
      expect(monday?.dueAt?.toISOString()).toBe("2027-10-31T23:30:00.000Z");
      expect(await assigneesOf(monday?.id ?? "")).toEqual([h.carlos]);
    });
  });

  // ------------------------------------------------------------------ Bajas

  describe("bajas", () => {
    it("RF-NUC-168 (g), RF-NUC-39: si era su turno pasa al siguiente y el pendiente se reasigna; si no era el suyo, el turno no cambia", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const mine = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani, h.eva] });
      const other = await upsertRotation(ctx, vehicle("moto"), { mode: "OCCURRENCE", memberIds: [h.dani, h.carlos], currentMemberId: h.dani });
      const pending = await upsert(ctx, declared({ recurrence: weekly, rotationId: mine.id }));
      const otherPending = await upsert(ctx, declared({ ref: vehicle("moto"), dedupeKey: "vehicles.itv:moto", recurrence: weekly, rotationId: other.id }));
      expect((await ana.send("DELETE", H(h.id, `/members/${h.carlos}`))).status).toBe(200);
      expect(await getRotationFor(ctx, vehicle())).toMatchObject({ memberIds: [h.dani, h.eva], currentMemberId: h.dani });
      expect(await assigneesOf(pending.id)).toEqual([h.dani]);
      expect(await getRotationFor(ctx, vehicle("moto"))).toMatchObject({ memberIds: [h.dani], currentMemberId: h.dani });
      expect(await assigneesOf(otherPending.id)).toEqual([h.dani]);
      expect(await notificationsOf(h.id, "core.rotation.empty")).toEqual([]);
    });

    it("RF-NUC-168 (g): si no queda nadie, el pendiente se queda sin asignados y OWNER y ADMIN reciben UN aviso, solo dentro de fogarr", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.eva] });
      const pending = await upsert(ctx, declared({ recurrence: weekly, rotationId: rotation.id }));
      expect((await carlos.send("DELETE", H(h.id, `/members/${h.carlos}`))).status).toBe(200);
      expect(await notificationsOf(h.id, "core.rotation.empty")).toEqual([]);
      expect((await ana.send("DELETE", H(h.id, `/members/${h.eva}`))).status).toBe(200);
      expect(await assigneesOf(pending.id)).toEqual([]);
      expect(await getRotationFor(ctx, vehicle())).toMatchObject({ memberIds: [], currentMemberId: null, todayMemberId: null });
      const notices = await notificationsOf(h.id, "core.rotation.empty");
      expect(notices.map((row) => row.recipientMemberId).sort()).toEqual([h.ana, h.dani].sort());
      expect(notices.every((row) => row.dedupeKey === `rotation-empty:${pending.id}` && row.pushStatus === "SKIPPED")).toBe(true);
      const inbox = (await ana.get(H(h.id, "/notifications"))).json?.["items"] as Array<Record<string, string>>;
      expect(inbox.find((item) => item["type"] === "core.rotation.empty")?.["body"]).toContain("Vehículos");
    });

    it("RF-NUC-168 (g, baja mientras alguien completa): la baja espera al cierre y el siguiente acaba asignado a quien queda", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] });
      const { id } = await upsert(ctx, declared({ recurrence: weekly, rotationId: rotation.id }));
      let leaving: Promise<Reply> | undefined;
      await ctx.db.transaction(async (tx) => {
        await complete(ctx, id, { tx });
        leaving = ana.send("DELETE", H(h.id, `/members/${h.dani}`), {});
        await waitForLockWaiters(1);
      });
      expect((await leaving)?.status).toBe(200);
      const next = (await rowsOf(h.id)).find((row) => row.status === "PENDING");
      expect(await assigneesOf(next?.id ?? "")).toEqual([h.carlos]);
      expect(await turnOf(rotation.id)).toBe(h.carlos);
    });

    it("RF-NUC-168 (g, baja mientras alguien cambia la fecha): la edición y la baja no se bloquean entre sí", async () => {
      const h = await home();
      const item = await createManual(ana, h.id, { recurrence: daily, rotation: { mode: "DAY", memberIds: [h.carlos, h.dani] } });
      // La baja ya tiene el hogar y se queda a punto de escribir el miembro.
      const held = await holdInTransaction((trx) => trx.selectFrom("core_member").select("id").where("id", "=", h.carlos).forUpdate().execute());
      const replies: Array<Promise<Reply>> = [];
      try {
        replies.push(ana.send("DELETE", H(h.id, `/members/${h.carlos}`)));
        await waitForLockWaiters(1);
        // Un día más: cambia a quién le toca, y asignarlo espera al hogar.
        replies.push(dani.send("PATCH", H(h.id, `/reminders/${item.id}`), { dueDate: inDays(31) }));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      for (const reply of await Promise.all(replies)) expect(reply.status, reply.text).toBe(200);
      expect(await assigneesOf(item.id)).toEqual([h.dani]);
    });

    it("RF-NUC-168 (g, baja mientras alguien crea otro): el turno nuevo no nace con quien acaba de salir", async () => {
      const h = await home();
      const held = await holdInTransaction((trx) => trx.selectFrom("core_member").select("id").where("id", "=", h.carlos).forUpdate().execute());
      const replies: Array<Promise<Reply>> = [];
      try {
        replies.push(ana.send("DELETE", H(h.id, `/members/${h.carlos}`)));
        await waitForLockWaiters(1);
        replies.push(dani.send("POST", H(h.id, "/reminders"), { title: "Basura", dueDate: inDays(30), recurrence: daily, rotation: { mode: "OCCURRENCE", memberIds: [h.carlos] } }));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      const [gone, late] = await Promise.all(replies);
      expect(gone?.status, gone?.text).toBe(200);
      expect(late?.status, late?.text).toBe(422);
      expect(await rowsOf(h.id)).toEqual([]);
    });

    it("RF-NUC-168 (g, baja mientras alguien lo borra): el borrado y la baja no se bloquean entre sí", async () => {
      const h = await home();
      const item = await createManual(ana, h.id, { recurrence: daily, rotation: { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] } });
      // La baja ya le ha quitado la asignación y se queda a punto de cambiar el turno.
      const held = await holdInTransaction((trx) => trx.selectFrom("core_rotation").select("id").where("id", "=", item.rotation?.id ?? "").forUpdate().execute());
      const replies: Array<Promise<Reply>> = [];
      try {
        replies.push(ana.send("DELETE", H(h.id, `/members/${h.carlos}`)));
        await waitForLockWaiters(1);
        replies.push(ana.send("DELETE", H(h.id, `/reminders/${item.id}`)));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      for (const reply of await Promise.all(replies)) expect(reply.status, reply.text).toBe(200);
      expect(await rowsOf(h.id)).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ Aislamiento

  describe("aislamiento", () => {
    it("RF-NUC-168 (i): el recordatorio con turno de otro hogar responde 404; un miembro de otro hogar en el turno, 422; un turno de otro hogar o de otro módulo en el puerto, error", async () => {
      const h = await home();
      const elsewhere = await home();
      const foreign = await createManual(ana, elsewhere.id, { recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [elsewhere.carlos] } });
      for (const action of ["complete", "skip"]) expect((await ana.send("POST", H(h.id, `/reminders/${foreign.id}/${action}`))).status).toBe(404);
      expect((await ana.get(H(h.id, `/reminders/${foreign.id}`))).status).toBe(404);
      expect((await ana.send("PATCH", H(h.id, `/reminders/${foreign.id}`), { rotation: null })).status).toBe(404);
      const mixed = await ana.send("POST", H(h.id, "/reminders"), { title: "Mezcla", dueDate: inDays(3), recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [h.carlos, elsewhere.dani] } });
      expect(mixed.status).toBe(422);

      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      await expect(upsert(ctx, declared({ rotationId: foreign.rotation?.id }))).rejects.toBeInstanceOf(ReminderError);
      const otherModule = await upsertRotation(ctx, { moduleId: "maintenance", entityType: "task", entityId: "caldera" }, { mode: "OCCURRENCE", memberIds: [h.carlos] });
      await expect(upsert(ctx, declared({ rotationId: otherModule.id }))).rejects.toBeInstanceOf(ReminderError);
      await expect(upsert(ctx, declared({ rotationId: otherModule.id, ref: vehicle(), assigneeMemberIds: [h.carlos] }))).rejects.toBeInstanceOf(ReminderError);
      expect((await rowsOf(h.id)).filter((row) => row.refModule === "vehicles")).toEqual([]);
      expect((await rowOf(foreign.id)).status).toBe("PENDING");
    });
  });

  // ------------------------------------------------------------------ Manuales por la API

  describe("recordatorios manuales con turno", () => {
    it("RF-NUC-168 (h): por turnos solo si se repite y sin asignados fijos (422); la salida lleva el turno con el siguiente", async () => {
      const h = await home();
      const rotation = { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] };
      const once = await ana.send("POST", H(h.id, "/reminders"), { title: "Una vez", dueDate: inDays(3), rotation });
      expect(once.status).toBe(422);
      const both = await ana.send("POST", H(h.id, "/reminders"), { title: "Las dos", dueDate: inDays(3), recurrence: weekly, rotation, assigneeMemberIds: [h.eva] });
      expect(both.status).toBe(422);
      const created = await createManual(dani, h.id, { recurrence: weekly, rotation });
      expect(created.assigneeMemberIds).toEqual([h.carlos]);
      expect(created.rotation).toMatchObject({ mode: "OCCURRENCE", memberIds: [h.carlos, h.dani], anchorDate: null, currentMemberId: h.carlos, nextMemberId: h.dani });
      expect(created).toMatchObject({ missedPolicy: "KEEP", showInCalendar: true, overdueNotifyMinutes: null, canComplete: true });
      // Al asignado del turno (Carlos, MEMBER) le deja editarlo; a Eva, que no está en él, no.
      expect((await eva.send("PATCH", H(h.id, `/reminders/${created.id}`), { title: "Otro" })).status).toBe(403);
      // DAY y WEEK parten por defecto del día del vencimiento.
      const byDay = await createManual(ana, h.id, { dueDate: inDays(10), recurrence: daily, rotation: { mode: "DAY", memberIds: [h.eva, h.carlos] } });
      expect(byDay.rotation).toMatchObject({ anchorDate: inDays(10), currentMemberId: null, nextMemberId: h.carlos });
      expect(byDay.assigneeMemberIds).toEqual([h.eva]);
    });

    it("RF-NUC-168 (h): cambiar el turno reasigna; quitarlo (`rotation: null`) deja como asignado fijo a quien le tocaba y borra el turno que ya nadie usa", async () => {
      const h = await home();
      const created = await createManual(ana, h.id, { recurrence: weekly, rotation: { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] } });
      const rotationId = created.rotation?.id ?? "";
      const changed = await ana.send("PATCH", H(h.id, `/reminders/${created.id}`), { rotation: { mode: "OCCURRENCE", memberIds: [h.eva, h.dani] } });
      expect(changed.status, changed.text).toBe(200);
      expect(changed.json).toMatchObject({ assigneeMemberIds: [h.eva], rotation: { id: rotationId, memberIds: [h.eva, h.dani], currentMemberId: h.eva, nextMemberId: h.dani } });
      // Con turno, asignados fijos no; sin repetición, tampoco.
      expect((await ana.send("PATCH", H(h.id, `/reminders/${created.id}`), { assigneeMemberIds: [h.carlos] })).status).toBe(422);
      expect((await ana.send("PATCH", H(h.id, `/reminders/${created.id}`), { recurrence: null })).status).toBe(422);
      const removed = await ana.send("PATCH", H(h.id, `/reminders/${created.id}`), { rotation: null });
      expect(removed.status, removed.text).toBe(200);
      expect(removed.json).toMatchObject({ assigneeMemberIds: [h.eva], rotation: null });
      expect(await integrationDb().selectFrom("core_rotation").select("id").where("id", "=", rotationId).execute()).toEqual([]);
      // Volver a ponerlo crea uno nuevo; con un cerrado que lo usa, quitarlo no lo borra.
      const again = await ana.send("PATCH", H(h.id, `/reminders/${created.id}`), { rotation: { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] }, missedPolicy: "SKIP", showInCalendar: false });
      expect(again.json).toMatchObject({ assigneeMemberIds: [h.carlos], missedPolicy: "SKIP", showInCalendar: false });
      const secondRotation = (again.json as unknown as Item).rotation?.id ?? "";
      const next = closing(await ana.send("POST", H(h.id, `/reminders/${created.id}/complete`))).next as Item;
      expect(next.assigneeMemberIds).toEqual([h.dani]);
      const plain = await ana.send("PATCH", H(h.id, `/reminders/${next.id}`), { rotation: null });
      expect(plain.json).toMatchObject({ assigneeMemberIds: [h.dani], rotation: null, missedPolicy: "SKIP" });
      expect(await integrationDb().selectFrom("core_rotation").select("id").where("id", "=", secondRotation).execute()).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ Rutinas y tomas desde un módulo

  describe("rutinas y tomas desde un módulo", () => {
    it("RF-NUC-169 (i): con acceso READ al módulo, completar, omitir o posponer su rutina desde el núcleo responde 403; un recordatorio normal (KEEP) del mismo módulo sí se completa", async () => {
      const h = await home();
      await setAccess(h.id, h.carlos, "vehicles", "READ");
      const ctx = await contextOf(ana, h.id);
      const dueAt = new Date(Date.now() + 2 * 24 * 60 * 60_000);
      const routine = await upsert(ctx, declared({ kind: "vehicles.wash", dedupeKey: "vehicles.wash:coche", dueAt, recurrence: daily, missedPolicy: "SKIP", showInCalendar: false }));
      const normal = await upsert(ctx, declared({ dueDate: inDays(5) }));
      const shown = (await carlos.get(H(h.id, `/reminders/${routine.id}`))).json as unknown as Item;
      expect(shown).toMatchObject({ missedPolicy: "SKIP", showInCalendar: false, canComplete: false });
      expect(((await dani.get(H(h.id, `/reminders/${routine.id}`))).json as unknown as Item).canComplete).toBe(true);
      for (const [action, body] of [
        ["complete", {}],
        ["skip", {}],
        ["snooze", { until: inDays(1) }],
      ] as const) {
        const reply = await carlos.send("POST", H(h.id, `/reminders/${routine.id}/${action}`), body);
        expect(reply.status, action).toBe(403);
      }
      expect((await rowOf(routine.id)).status).toBe("PENDING");
      expect(((await carlos.get(H(h.id, `/reminders/${normal.id}`))).json as unknown as Item).canComplete).toBe(true);
      expect((await carlos.send("POST", H(h.id, `/reminders/${normal.id}/complete`))).status).toBe(200);
      // El módulo, con su propio permiso ya comprobado, sí puede.
      expect((await complete(await contextOf(carlos, h.id), routine.id)).reminder.status).toBe("DONE");
    });

    it("RF-NUC-169 (h): completeFrom y skipFrom cierran con `origin: \"MODULE\"`; las rutas del núcleo, con `USER`", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const source = { householdId: h.id, db: ctx.db, now: ctx.now };
      const first = await upsert(ctx, declared({ recurrence: weekly }));
      const second = (await completeFrom(source, first.id, { completedOn: "2027-05-01" })).next;
      const third = (await skipFrom(source, second?.id ?? "")).next;
      expect((await ana.send("POST", H(h.id, `/reminders/${third?.id}/complete`))).status).toBe(200);
      const completed = await eventsOf(h.id, "core.reminder.completed");
      // El orden de la cola no cuenta: la del módulo lleva la hora fija de 2027.
      expect(Object.fromEntries(completed.map((payload) => [payload["reminderId"], payload["origin"]]))).toEqual({ [first.id]: "MODULE", [third?.id ?? ""]: "USER" });
      expect(completed.find((payload) => payload["reminderId"] === first.id)).toMatchObject({ completedByMemberId: null, dedupeKey: "vehicles.itv:coche" });
      expect((await eventsOf(h.id, "core.reminder.skipped")).map((payload) => payload["origin"])).toEqual(["MODULE"]);
      // Un manual no se cierra por aquí.
      const manual = await createManual(ana, h.id);
      await expect(completeFrom(source, manual.id)).rejects.toBeInstanceOf(ReminderError);
    });

    it("RF-NUC-169 (h, n): cancelByKey cancela SOLO esa serie; una toma cuya hora ya pasó queda sin confirmar, sin siguiente ni aviso", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const morning = await upsert(ctx, toma());
      const evening = await upsert(ctx, toma({ dedupeKey: "vehicles.dose:coche:20", dueAt: at("2027-05-20T18:00:00Z") }));
      await cancelByKey(ctx, "vehicles.dose:coche:10");
      expect((await rowOf(morning.id)).status).toBe("CANCELLED");
      expect((await rowOf(evening.id)).status).toBe("PENDING");
      await cancelByKey(ctx, "no-existe");

      // Pasada su hora: sin confirmar, no cancelada; y no crea la siguiente. Sin siguiente, la clave
      // se queda en ella: volver a declararla con la misma hora no la resucita.
      const late = await contextOf(ana, h.id, at("2027-05-20T18:30:00Z"));
      await cancelByKey(late, "vehicles.dose:coche:20");
      expect(await rowOf(evening.id)).toMatchObject({ status: "UNCONFIRMED", dedupeKey: "vehicles.dose:coche:20", completedAt: null });
      expect((await rowsOf(h.id)).filter((row) => row.status === "PENDING")).toEqual([]);
      expect(await reminderNotifications(h.id)).toEqual([]);
      expect((await eventsOf(h.id, "core.reminder.unconfirmed")).map((payload) => payload["reminderId"])).toEqual([evening.id]);
    });

    it("RF-NUC-169 (j, k, n, ñ): syncFor deja sin confirmar la toma vencida; listFor y la API las enseñan primero; completar cierra solo esa; reopen la devuelve sin aviso; cancelFor las cancela", async () => {
      const h = await home();
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani] });
      const dose = await upsert(ctx, toma({ rotationId: rotation.id }));
      expect(dose.assigneeMemberIds).toEqual([h.carlos]);
      const later = await contextOf(ana, h.id, at("2027-05-20T09:30:00Z"));
      // La toma ya no se declara: como pasó su hora, queda sin confirmar (y el turno avanza).
      await syncFor(later, vehicle(), [declared({ dueDate: "2027-06-01" })]);
      expect((await rowOf(dose.id)).status).toBe("UNCONFIRMED");
      expect(await turnOf(rotation.id)).toBe(h.dani);
      const listed = await listFor(later, vehicle());
      expect(listed.map((record) => record.status)).toEqual(["UNCONFIRMED", "PENDING"]);
      const api = (await ana.get(H(h.id, "/reminders?status=UNCONFIRMED"))).json?.["items"] as Item[];
      expect(api.map((item) => [item.id, item.status, item.canComplete])).toEqual([[dose.id, "UNCONFIRMED", true]]);
      expect((await ana.send("POST", H(h.id, `/reminders/${dose.id}/snooze`), { until: inDays(1) })).json?.["code"]).toBe("REMINDER_NOT_PENDING");

      // Completarla cierra solo esa: sin siguiente ni turno.
      const closed = await complete(later, dose.id);
      expect(closed.reminder.status).toBe("DONE");
      expect(closed.next).toBeNull();
      expect(await turnOf(rotation.id)).toBe(h.dani);
      expect((await complete(later, dose.id)).reminder.status).toBe("DONE");

      // Deshacer la marca: vuelve sin aviso; otra vez, igual; a una pendiente, 409.
      expect((await reopen(later, dose.id)).status).toBe("UNCONFIRMED");
      expect((await reopen(later, dose.id)).status).toBe("UNCONFIRMED");
      const pending = listed[1]?.id ?? "";
      await expect(reopen(later, pending)).rejects.toMatchObject({ code: "REMINDER_NOT_CLOSED" });
      expect(await reminderNotifications(h.id)).toEqual([]);
      // Omitirla también la cierra.
      expect((await skip(later, dose.id)).reminder.status).toBe("SKIPPED");
      await reopen(later, dose.id);

      await cancelFor(later, vehicle());
      expect((await rowsOf(h.id)).map((row) => row.status).sort()).toEqual(["CANCELLED", "CANCELLED"]);
    });

    it("RF-NUC-169 (ñ, antes de su hora) y RF-NUC-87: deshacer una toma adelantada retira el cierre; declararla otra vez mueve a ella la pendiente, con su aviso y sin duplicarla", async () => {
      const h = await home();
      const early = await contextOf(ana, h.id, at("2027-05-20T06:00:00Z"));
      const dose = await upsert(early, toma());
      const { next } = await complete(early, dose.id);
      expect(next?.dueAt).toEqual(at("2027-05-21T08:00:00Z"));
      expect(await reopen(early, dose.id)).toMatchObject({ status: "CANCELLED", completedAt: expect.any(Date) });
      expect(await upsert(early, toma())).toMatchObject({ id: next?.id, status: "PENDING", dueAt: at("2027-05-20T08:00:00Z") });
      expect((await rowsOf(h.id)).filter((row) => row.status === "PENDING")).toHaveLength(1);
      // Movida a una hora que ya pasó, su aviso solo cuenta si se pide.
      const late = await contextOf(ana, h.id, at("2027-05-22T09:00:00Z"));
      await upsert(late, toma({ dueAt: at("2027-05-22T08:00:00Z"), noticeSince: at("2027-05-22T07:00:00Z") }));
      expect((await rowOf(next?.id ?? "")).noticedUntil).toEqual(at("2027-05-22T07:00:00Z"));
      await upsert(late, toma({ dueAt: at("2027-05-22T08:30:00Z") }));
      expect((await rowOf(next?.id ?? "")).noticedUntil).toEqual(at("2027-05-22T09:00:00Z"));
    });
  });

  // ------------------------------------------------------------------ Regresiones

  describe("regresiones", () => {
    it("RF-NUC-168 (c): si al primero del turno (sin acceso al módulo) se le salta al guardar, completar pasa al tercero y no repite al segundo", async () => {
      const h = await home();
      await setAccess(h.id, h.carlos, "vehicles", "NONE");
      const ctx = await contextOf(ana, h.id, at("2027-05-01T10:00:00Z"));
      const rotation = await upsertRotation(ctx, vehicle(), { mode: "OCCURRENCE", memberIds: [h.carlos, h.dani, h.eva], currentMemberId: h.carlos });
      const first = await upsert(ctx, declared({ recurrence: weekly, rotationId: rotation.id }));
      expect(first.assigneeMemberIds).toEqual([h.dani]);
      const second = (await complete(ctx, first.id)).next;
      expect(await assigneesOf(second?.id ?? "")).toEqual([h.eva]);
      expect(await turnOf(rotation.id)).toBe(h.eva);
    });
  });
});
