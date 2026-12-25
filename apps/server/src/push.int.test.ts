import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { API_REVISION } from "@fogarr/api/revision";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import { createTranslatorFactory, type TranslatorFactory } from "@/core/i18n";
import { logger, type HouseholdContext, type JobRun } from "@/core/kernel";
import {
  checkPushReceipts,
  configurePush,
  createExpoPushProvider,
  deliverPendingPush,
  EXPO_PUSH_RECEIPTS_URL,
  EXPO_PUSH_SEND_URL,
  notify,
  PUSH_DELIVER_JOB,
  PUSH_MAX_ATTEMPTS,
  PUSH_TEST_JOB,
  pushJobs,
  sendTestPush,
  type FetchLike,
  type NotifyInput,
  type PushProvider,
} from "@/core/notifications";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { moduleMessages } from "@/modules/messages";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, coreJobs, type Bootstrapped } from "./bootstrap";

// Notificaciones push nativas (RF-NUC-91) de extremo a extremo contra PostgreSQL REAL: el
// arranque de verdad (`bootstrap` + `createApp`) y la entrega con el adaptador de Expo de
// verdad sobre un `fetch` FALSO, inyectado en la prueba. Ninguna llamada sale del proceso:
// el servicio push de Expo no se toca y no hace falta red.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const SECRET = "int-0123456789abcdef0123456789abcdef0123456789";
const MINUTE = 60_000;
const PHONE = { name: "Pixel de pruebas", platform: "ANDROID", appVersion: "1.6.0", apiRevision: API_REVISION };

let tokenCounter = 0;
/** Un *token* push con forma de Expo, distinto en cada llamada. */
const newToken = () => `ExponentPushToken[pr${String((tokenCounter += 1)).padStart(4, "0")}${createId().slice(0, 14)}]`;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface ExpoCall {
  url: string;
  body: unknown;
}

describe.skipIf(!integrationDatabaseAvailable())("notificaciones push (PostgreSQL, servicio push falso)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let translator: TranslatorFactory;
  let passwordHash = "";
  let ipCounter = 0;

  /** Todo lo que el servidor ha respondido y registrado: ningún *token* push puede aparecer ahí. */
  const responses: string[] = [];
  const logLines: string[] = [];
  const tokens: string[] = [];
  const token = () => {
    const value = newToken();
    tokens.push(value);
    return value;
  };

  // El servicio push de Expo, falso: guarda cada petición y responde lo que diga `expoReply`.
  const expoCalls: ExpoCall[] = [];
  type ExpoReply = (call: ExpoCall) => Response;
  const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
  let ticketCounter = 0;
  const okTickets: ExpoReply = (call) => json({ data: (call.body as unknown[]).map(() => ({ status: "ok", id: `ticket-${(ticketCounter += 1)}` })) });
  let expoReply: ExpoReply = okTickets;
  const fakeFetch: FetchLike = async (url, init) => {
    const call = { url, body: JSON.parse(String(init.body)) as unknown };
    expoCalls.push(call);
    return expoReply(call);
  };
  const sends = () => expoCalls.filter((call) => call.url === EXPO_PUSH_SEND_URL);
  const sentMessages = () => sends().flatMap((call) => call.body as { to: string; title: string; body: string; data: Record<string, string> }[]);
  let enqueued: { job: string; payload: Record<string, unknown> }[] = [];

  const usePush = (overrides: Partial<Parameters<typeof configurePush>[0]> = {}, provider: PushProvider = createExpoPushProvider({ fetch: fakeFetch })) =>
    configurePush({
      mode: "expo",
      content: "generic",
      provider,
      translator,
      defaultLocale: "es",
      enqueue: async (job, payload) => {
        enqueued.push({ job, payload });
        return `job-${enqueued.length}`;
      },
      kickDelaysMs: [],
      ...overrides,
    });

  async function call(method: string, path: string, body?: unknown, options: { cookie?: string; bearer?: string } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `10.9.${Math.floor((ipCounter += 1) / 250) % 250}.${ipCounter % 250}` };
    if (options.bearer !== undefined) headers["authorization"] = `Bearer ${options.bearer}`;
    else headers["origin"] = ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    responses.push(text, JSON.stringify([...response.headers.entries()]));
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    return { status: response.status, json: parsed, text };
  }

  interface User {
    id: string;
    name: string;
    cookie: string;
  }
  interface Device {
    deviceId: string;
    accessToken: string;
  }
  let userCounter = 0;
  async function createUser(name: string, locale = "es"): Promise<User> {
    const id = createId();
    userCounter += 1;
    const email = `${name.toLowerCase()}-${userCounter}@push.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email, locale }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    const signIn = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `10.8.${userCounter % 250}.1` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return { id, name, cookie: cookie.split(";")[0] as string };
  }
  async function pair(user: User): Promise<Device> {
    const created = await call("POST", "/api/v1/devices/pairings", {}, { cookie: user.cookie });
    expect(created.status, created.text).toBe(201);
    const redeemed = await app.request("/api/v1/devices/token", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `10.7.${(ipCounter += 1) % 250}.2` },
      body: JSON.stringify({ grant: "pairing_code", code: created.json?.["code"], device: PHONE }),
    });
    expect(redeemed.status).toBe(200);
    return (await redeemed.json()) as Device;
  }
  const setToken = (device: Device, value: string) => call("PUT", "/api/v1/me/devices/current/push-token", { token: value }, { bearer: device.accessToken });
  async function pairWithToken(user: User): Promise<Device & { token: string }> {
    const device = await pair(user);
    const value = token();
    const reply = await setToken(device, value);
    expect(reply.status, reply.text).toBe(200);
    return { ...device, token: value };
  }
  const deviceRow = (id: string) => integrationDb().selectFrom("core_device").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const notificationRow = (id: string) => integrationDb().selectFrom("core_notification").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  /** La notificación de un destinatario con una `dedupeKey` (cada aviso de estas pruebas lleva la suya). */
  const rowOf = (memberId: string, dedupeKey: string) =>
    integrationDb().selectFrom("core_notification").selectAll().where("recipientMemberId", "=", memberId).where("dedupeKey", "=", dedupeKey).executeTakeFirstOrThrow();
  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const memberOf = async (householdId: string, userId: string) =>
    (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).executeTakeFirstOrThrow()).id;
  async function contextOf(user: User, householdId: string, now = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }
  const notice = (input: Partial<NotifyInput> & Pick<NotifyInput, "recipients">): NotifyInput => ({
    type: "core.test.notice",
    titleKey: "core.notifications.memberJoined.title",
    bodyKey: "core.notifications.memberJoined.body",
    params: { name: "Secreto Pérez 123,45 €" },
    ...input,
  });
  const listsNotice = (input: Partial<NotifyInput> & Pick<NotifyInput, "recipients">) =>
    notice({ type: "lists.list.shared", ref: { moduleId: "lists", entityType: "list", entityId: listId }, ...input });

  let ana: User;
  let berta: User;
  let casa = "";
  /** La lista con la que nace: un aviso de una que no existe no lo ve nadie. */
  let listId = "";
  let anaMember = "";
  let bertaMember = "";

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_push");
    for (const level of ["trace", "debug", "info", "warn", "error", "fatal"] as const) {
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logLines.push(`${level} ${JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value))}`);
      });
    }
    deps = await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true" }));
    app = createApp(deps);
    translator = await createTranslatorFactory(moduleMessages);
    passwordHash = await hashPassword(PASSWORD);
    usePush();

    ana = await createUser("Ana");
    berta = await createUser("Berta");
    const created = await call("POST", "/api/v1/households", { name: "Casa Secreta de Ana", type: "HOME" }, { cookie: ana.cookie });
    expect(created.status, created.text).toBe(201);
    casa = String(created.json?.["id"]);
    listId = (await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", casa).executeTakeFirstOrThrow()).id;
    const invite = await call("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 24 * 60 * MINUTE).toISOString(), maxUses: 5 }, { cookie: ana.cookie });
    expect(invite.status, invite.text).toBe(201);
    expect((await call("POST", "/api/v1/invites/claim", { token: invite.json?.["token"] }, { cookie: berta.cookie })).status).toBe(200);
    anaMember = await memberOf(casa, ana.id);
    bertaMember = await memberOf(casa, berta.id);
  });

  beforeEach(async () => {
    expoCalls.length = 0;
    expoReply = okTickets;
    enqueued = [];
    usePush();
    // Cada prueba empieza sin entregas pendientes de otra.
    await integrationDb().updateTable("core_notification").set({ pushStatus: "SKIPPED" }).where("pushStatus", "=", "PENDING").execute();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    configurePush({});
    await deps?.jobs.stop();
    await database?.drop();
  });

  // ------------------------------------------------------------------ Registro del token

  it("RF-NUC-91 (a): el token push se registra y se borra SOLO con la credencial del dispositivo; la sesión web recibe 403 y otro dispositivo no lo toca", async () => {
    const carla = await createUser("Carla");
    const first = await pair(carla);
    const second = await pair(carla);
    const value = token();

    const fromWeb = await call("PUT", "/api/v1/me/devices/current/push-token", { token: value }, { cookie: carla.cookie });
    expect(fromWeb.status, fromWeb.text).toBe(403);
    expect((await call("DELETE", "/api/v1/me/devices/current/push-token", undefined, { cookie: carla.cookie })).status).toBe(403);

    const set = await setToken(first, value);
    expect(set.status, set.text).toBe(200);
    expect(set.json).toEqual({ pushEnabled: true });
    expect(await deviceRow(first.deviceId)).toMatchObject({ pushToken: value, pushProvider: "EXPO" });
    expect((await deviceRow(first.deviceId)).pushTokenUpdatedAt).toBeInstanceOf(Date);
    expect((await deviceRow(second.deviceId)).pushToken).toBeNull();
    // Repetirlo es inocuo.
    expect((await setToken(first, value)).json).toEqual({ pushEnabled: true });

    // El segundo dispositivo borra el SUYO: el del primero sigue.
    const cleared = await call("DELETE", "/api/v1/me/devices/current/push-token", undefined, { bearer: second.accessToken });
    expect(cleared.status, cleared.text).toBe(200);
    expect(cleared.json).toEqual({ pushEnabled: false });
    expect((await deviceRow(first.deviceId)).pushToken).toBe(value);

    // La lista dice si tienen avisos, nunca el token, ni a la web ni al dispositivo.
    for (const options of [{ cookie: carla.cookie }, { bearer: first.accessToken }]) {
      const listed = await call("GET", "/api/v1/me/devices", undefined, options);
      expect(listed.status).toBe(200);
      const items = listed.json?.["items"] as Record<string, unknown>[];
      expect(items.find((item) => item["id"] === first.deviceId)).toMatchObject({ pushEnabled: true });
      expect(items.find((item) => item["id"] === second.deviceId)).toMatchObject({ pushEnabled: false });
      for (const item of items) expect(Object.keys(item).sort()).toEqual(["appVersion", "createdAt", "current", "id", "lastSeenAt", "name", "platform", "pushEnabled"]);
      expect(listed.text).not.toContain(value);
    }

    // Lo borra quien lo tiene: queda sin avisos.
    expect((await call("DELETE", "/api/v1/me/devices/current/push-token", undefined, { bearer: first.accessToken })).json).toEqual({ pushEnabled: false });
    expect(await deviceRow(first.deviceId)).toMatchObject({ pushToken: null, pushProvider: null, pushTokenUpdatedAt: null });
  });

  it("RF-NUC-91 (a): un token mal formado responde 400 sin repetirlo; el mismo token en otro emparejamiento se mueve (nunca dos filas con él)", async () => {
    const dani = await createUser("Dani");
    const phone = await pair(dani);
    const almost = "ExponentPushToken[corto]";
    const bad = await setToken(phone, almost);
    expect(bad.status, bad.text).toBe(400);
    expect(bad.text).not.toContain("corto");
    expect((await setToken(phone, "no-es-un-token-de-expo")).status).toBe(400);

    const value = token();
    expect((await setToken(phone, value)).status).toBe(200);
    // El mismo móvil se vincula de nuevo (otra cuenta, sin desvincular antes) y registra su token.
    const eli = await createUser("Eli");
    const again = await pair(eli);
    expect((await setToken(again, value)).status).toBe(200);
    expect((await deviceRow(phone.deviceId)).pushToken).toBeNull();
    expect((await deviceRow(again.deviceId)).pushToken).toBe(value);
    expect(await integrationDb().selectFrom("core_device").select("id").where("pushToken", "=", value).execute()).toHaveLength(1);
  });

  it("RF-NUC-91 (a), RF-NUC-156: desvincular desde la aplicación o desde la web borra el token push", async () => {
    const fede = await createUser("Fede");
    const own = await pairWithToken(fede);
    const other = await pairWithToken(fede);
    expect((await call("DELETE", "/api/v1/me/devices/current", undefined, { bearer: own.accessToken })).status).toBe(200);
    expect(await deviceRow(own.deviceId)).toMatchObject({ pushToken: null, pushProvider: null });
    expect((await call("DELETE", `/api/v1/me/devices/${other.deviceId}`, undefined, { cookie: fede.cookie })).status).toBe(200);
    expect((await deviceRow(other.deviceId)).pushToken).toBeNull();
    // Un dispositivo desvinculado ya no puede registrar nada.
    expect((await setToken(own, token())).status).toBe(401);
  });

  // ------------------------------------------------------------------ Entrega

  it("RF-NUC-91 (b, c), RF-NUC-90: notify() deja PENDIENTE solo a quien tiene token, no llama a nada en la petición, y el trabajo envía el aviso GENÉRICO con { notificationId, path }", async () => {
    const phone = await pairWithToken(berta);
    const ctx = await contextOf(ana, casa);
    await notify(ctx, notice({ recipients: [bertaMember, anaMember], dedupeKey: "push:core" }));
    await notify(ctx, listsNotice({ recipients: [bertaMember], dedupeKey: "push:lists" }));
    expect(expoCalls).toHaveLength(0);

    const coreRow = await rowOf(bertaMember, "push:core");
    const listsRow = await rowOf(bertaMember, "push:lists");
    expect(coreRow.pushStatus).toBe("PENDING");
    expect(listsRow.pushStatus).toBe("PENDING");
    // Ana no tiene ningún dispositivo con avisos: su fila no queda pendiente.
    expect((await rowOf(anaMember, "push:core")).pushStatus).toBe("SKIPPED");

    const result = await deliverPendingPush({ now: new Date() });
    expect(result).toMatchObject({ sent: 2, failed: 0, retried: 0 });
    expect(sends()).toHaveLength(1);
    const messages = sentMessages().sort((x, y) => x.title.localeCompare(y.title));
    expect(messages).toEqual([
      { to: phone.token, title: "Hogar", body: "Tienes un aviso nuevo", data: { notificationId: coreRow.id, path: `/h/${casa}/notifications` }, sound: "default", channelId: "default" },
      { to: phone.token, title: "Listas", body: "Tienes un aviso nuevo", data: { notificationId: listsRow.id, path: `/h/${casa}/lists/${listId}` }, sound: "default", channelId: "default" },
    ]);
    // Nada del hogar, de las personas ni del servidor viaja al tercero.
    const outgoing = JSON.stringify(expoCalls);
    for (const forbidden of ["Secreto", "123,45", "Casa Secreta", "Ana", "Berta", ana.id, berta.id, bertaMember, ORIGIN, "fogarr.test", "@push.test"]) {
      expect(outgoing, forbidden).not.toContain(forbidden);
    }
    expect((await notificationRow(coreRow.id)).pushStatus).toBe("SENT");
    expect((await notificationRow(listsRow.id)).pushStatus).toBe("SENT");
    const tickets = await integrationDb().selectFrom("core_push_ticket").selectAll().where("deviceId", "=", phone.deviceId).execute();
    expect(tickets).toHaveLength(2);
    // Un segundo pase no vuelve a enviar nada.
    await deliverPendingPush({ now: new Date() });
    expect(sends()).toHaveLength(1);
  });

  it("RF-NUC-91 (b): tras un notify() se avisa a la cola (`core.notifications.deliver`); el trabajo usa el proveedor configurado y solo existe con FOGARR_PUSH=expo", async () => {
    await pairWithToken(berta);
    usePush({ kickDelaysMs: [1] });
    await notify(await contextOf(ana, casa), notice({ recipients: [bertaMember] }));
    await vi.waitFor(() => expect(enqueued.map((item) => item.job)).toContain(PUSH_DELIVER_JOB));
    expect(enqueued.find((item) => item.job === PUSH_DELIVER_JOB)?.payload).toEqual({});
    expect(sends()).toHaveLength(0);

    const deliverJob = pushJobs("expo").find((job) => job.name === PUSH_DELIVER_JOB);
    expect(deliverJob?.cron).toBe("* * * * *");
    const run: JobRun = { id: "prueba", attempt: 1, signal: new AbortController().signal, now: new Date() };
    await (await deliverJob!.handler())({}, run);
    expect(sends()).toHaveLength(1);

    const names = (push: "expo" | "off") => coreJobs({ FOGARR_ACTIVITY_RETENTION_DAYS: 730, FOGARR_BACKUP_CRON: "off", FOGARR_BACKUP_KEEP: 7, FOGARR_DATA_DIR: "/tmp", FOGARR_PUSH: push }).map((job) => job.name);
    expect(names("expo")).toEqual(expect.arrayContaining(["core.notifications.deliver", "core.notifications.receipts", "core.notifications.testPush"]));
    expect(names("off").filter((name) => name.startsWith("core.notifications."))).toEqual([]);
  });

  it("RF-NUC-96 (push): el mismo `dedupeKey` deja UNA notificación y UN aviso por dispositivo; con `recipients: \"all\"` el autor no recibe el suyo", async () => {
    const bertaPhone = await pairWithToken(berta);
    const anaPhone = await pairWithToken(ana);
    const ctx = await contextOf(ana, casa);
    await Promise.all([notify(ctx, notice({ recipients: "all", dedupeKey: "push:dedupe" })), notify(ctx, notice({ recipients: "all", dedupeKey: "push:dedupe" }))]);
    await deliverPendingPush({ now: new Date() });
    const targets = sentMessages().map((message) => message.to);
    expect(targets.filter((to) => to === bertaPhone.token)).toHaveLength(1);
    expect(targets).not.toContain(anaPhone.token);
    // Ana deja de recibir: las uniones de las pruebas siguientes no le envían nada.
    expect((await call("DELETE", `/api/v1/me/devices/${anaPhone.deviceId}`, undefined, { cookie: ana.cookie })).status).toBe(200);
  });

  it("RF-NUC-91 (b), RF-NUC-36 (push): un aviso cuyo destinatario ya no ve el módulo no se envía; sin acceso desde el principio, ni se crea", async () => {
    await pairWithToken(berta);
    const ctx = await contextOf(ana, casa);
    await notify(ctx, listsNotice({ recipients: [bertaMember], dedupeKey: "push:access:1" }));
    const row = await rowOf(bertaMember, "push:access:1");
    expect(row.pushStatus).toBe("PENDING");
    await integrationDb().insertInto("core_member_module_access").values({ householdId: casa, memberId: bertaMember, moduleId: "lists", access: "NONE" }).execute();
    try {
      expect(await deliverPendingPush({ now: new Date() })).toMatchObject({ sent: 0, skipped: 1 });
      expect(expoCalls).toHaveLength(0);
      expect((await notificationRow(row.id)).pushStatus).toBe("SKIPPED");
      await notify(await contextOf(ana, casa), listsNotice({ recipients: [bertaMember], dedupeKey: "push:access:2" }));
      await expect(rowOf(bertaMember, "push:access:2")).rejects.toThrow();
      await deliverPendingPush({ now: new Date() });
      expect(expoCalls).toHaveLength(0);
    } finally {
      await integrationDb().deleteFrom("core_member_module_access").where("memberId", "=", bertaMember).execute();
    }
  });

  it("RF-NUC-91 (b), RF-NUC-82 (push): un aviso de una entidad con permiso de lectura no se envía a quien lo ha perdido mientras esperaba", async () => {
    await pairWithToken(berta);
    const ctx = await contextOf(ana, casa);
    await integrationDb().updateTable("core_household_module").set({ enabled: true }).where("householdId", "=", casa).where("moduleId", "=", "maintenance").execute();
    const contractNotice = (dedupeKey: string) =>
      notice({ type: "maintenance.contract.renewalDue", ref: { moduleId: "maintenance", entityType: "contract", entityId: "contrato_1" }, recipients: [bertaMember], dedupeKey });
    // Con el permiso (MEMBER lee contratos), llega.
    await notify(ctx, contractNotice("push:readperm:1"));
    expect(await deliverPendingPush({ now: new Date() })).toMatchObject({ sent: 1 });
    expect(expoCalls).toHaveLength(1);
    await notify(ctx, contractNotice("push:readperm:2"));
    const row = await rowOf(bertaMember, "push:readperm:2");
    expect(row.pushStatus).toBe("PENDING");
    // Pasa a LIMITED, que no lee contratos, antes de que salga: no debe llegarle nada.
    await integrationDb().updateTable("core_member").set({ role: "LIMITED" }).where("id", "=", bertaMember).execute();
    try {
      expect(await deliverPendingPush({ now: new Date() })).toMatchObject({ sent: 0, skipped: 1 });
      expect(expoCalls).toHaveLength(1);
      expect((await notificationRow(row.id)).pushStatus).toBe("SKIPPED");
    } finally {
      await integrationDb().updateTable("core_member").set({ role: "MEMBER" }).where("id", "=", bertaMember).execute();
    }
  });

  it("RF-NUC-91 (b), RF-NUC-156: un dispositivo revocado no recibe; los demás del usuario sí", async () => {
    const gala = await createUser("Gala");
    const invite = await call("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 24 * 60 * MINUTE).toISOString() }, { cookie: ana.cookie });
    expect((await call("POST", "/api/v1/invites/claim", { token: invite.json?.["token"] }, { cookie: gala.cookie })).status).toBe(200);
    const galaMember = await memberOf(casa, gala.id);
    const kept = await pairWithToken(gala);
    const revoked = await pairWithToken(gala);
    await notify(await contextOf(ana, casa), notice({ recipients: [galaMember] }));
    // Se revoca DESPUÉS de crear el aviso y antes de entregarlo.
    expect((await call("DELETE", `/api/v1/me/devices/${revoked.deviceId}`, undefined, { cookie: gala.cookie })).status).toBe(200);
    await deliverPendingPush({ now: new Date() });
    expect(sentMessages().map((message) => message.to).filter((to) => to === kept.token || to === revoked.token)).toEqual([kept.token]);
  });

  it("RF-NUC-91 (a, b): DeviceNotRegistered al enviar borra el token de ESE dispositivo; si nada se acepta, la notificación queda FAILED", async () => {
    const hugo = await createUser("Hugo");
    const invite = await call("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 24 * 60 * MINUTE).toISOString() }, { cookie: ana.cookie });
    expect((await call("POST", "/api/v1/invites/claim", { token: invite.json?.["token"] }, { cookie: hugo.cookie })).status).toBe(200);
    const hugoMember = await memberOf(casa, hugo.id);
    const gone = await pairWithToken(hugo);
    const alive = await pairWithToken(hugo);
    expoReply = (call) =>
      json({
        data: (call.body as { to: string }[]).map((message) =>
          message.to === gone.token ? { status: "error", message: `"${gone.token}" is not a registered push notification recipient`, details: { error: "DeviceNotRegistered" } } : { status: "error", details: { error: "MessageRateExceeded" } },
        ),
      });
    await notify(await contextOf(ana, casa), notice({ recipients: [hugoMember], dedupeKey: "push:gone" }));
    const row = await rowOf(hugoMember, "push:gone");
    const result = await deliverPendingPush({ now: new Date() });
    expect(result).toMatchObject({ sent: 0, failed: 1, tokensCleared: 1 });
    expect((await deviceRow(gone.deviceId)).pushToken).toBeNull();
    expect((await deviceRow(alive.deviceId)).pushToken).toBe(alive.token);
    expect((await notificationRow(row.id)).pushStatus).toBe("FAILED");
  });

  it("RF-NUC-91 (b): 429 y 5xx se reintentan con espera creciente (Retry-After si es mayor) y, agotados los intentos, la notificación queda FAILED", async () => {
    await pairWithToken(berta);
    const start = new Date();
    await notify(await contextOf(ana, casa, start), notice({ recipients: [bertaMember], dedupeKey: "push:retry:1" }));
    const row = await rowOf(bertaMember, "push:retry:1");

    expoReply = () => json({ errors: [{ code: "TOO_MANY_REQUESTS" }] }, { status: 429, headers: { "retry-after": "120" } });
    expect(await deliverPendingPush({ now: start })).toMatchObject({ retried: 1, sent: 0 });
    let stored = await notificationRow(row.id);
    expect(stored).toMatchObject({ pushStatus: "PENDING", pushAttempts: 1 });
    expect(stored.pushNextAttemptAt?.getTime()).toBe(start.getTime() + 120_000);

    // Antes de su hora no se vuelve a intentar.
    await deliverPendingPush({ now: new Date(start.getTime() + 60_000) });
    expect(sends()).toHaveLength(1);

    expoReply = () => new Response("caído", { status: 503 });
    let now = new Date(start.getTime() + 120_000);
    await deliverPendingPush({ now });
    stored = await notificationRow(row.id);
    expect(stored).toMatchObject({ pushStatus: "PENDING", pushAttempts: 2 });
    // Segundo intento fallido: 2 minutos (30 s × 4).
    expect(stored.pushNextAttemptAt?.getTime()).toBe(now.getTime() + 2 * MINUTE);

    // Vuelve el servicio: se entrega.
    expoReply = okTickets;
    now = new Date(now.getTime() + 2 * MINUTE);
    expect(await deliverPendingPush({ now })).toMatchObject({ sent: 1 });
    expect((await notificationRow(row.id)).pushStatus).toBe("SENT");

    // Otra que nunca llega: tras PUSH_MAX_ATTEMPTS intentos, FAILED.
    await notify(await contextOf(ana, casa, now), notice({ recipients: [bertaMember], dedupeKey: "push:retry:2" }));
    const failing = await rowOf(bertaMember, "push:retry:2");
    expoReply = () => new Response("caído", { status: 500 });
    let at = now;
    for (let attempt = 1; attempt <= PUSH_MAX_ATTEMPTS; attempt += 1) {
      await deliverPendingPush({ now: at });
      at = new Date(at.getTime() + 3 * 60 * MINUTE);
    }
    expect(await notificationRow(failing.id)).toMatchObject({ pushStatus: "FAILED", pushAttempts: PUSH_MAX_ATTEMPTS });
  });

  it("RF-NUC-91 (b): por lotes del tamaño del proveedor; un aviso de más de un día ya no se envía", async () => {
    const ines = await createUser("Ines");
    const invite = await call("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 24 * 60 * MINUTE).toISOString() }, { cookie: ana.cookie });
    expect((await call("POST", "/api/v1/invites/claim", { token: invite.json?.["token"] }, { cookie: ines.cookie })).status).toBe(200);
    const inesMember = await memberOf(casa, ines.id);
    const phones = [await pairWithToken(ines), await pairWithToken(ines), await pairWithToken(ines)];
    const expo = createExpoPushProvider({ fetch: fakeFetch });
    usePush({}, { ...expo, batchSize: 2 });
    await notify(await contextOf(ana, casa), notice({ recipients: [inesMember] }));
    await deliverPendingPush({ now: new Date() });
    expect(sends().map((call) => (call.body as unknown[]).length)).toEqual([2, 1]);
    expect(sentMessages().map((message) => message.to).sort()).toEqual(phones.map((phone) => phone.token).sort());

    expoCalls.length = 0;
    const old = new Date(Date.now() - 25 * 60 * MINUTE);
    await notify(await contextOf(ana, casa, old), notice({ recipients: [inesMember], dedupeKey: "push:old" }));
    const stale = await rowOf(inesMember, "push:old");
    await deliverPendingPush({ now: new Date() });
    expect(expoCalls).toHaveLength(0);
    expect((await notificationRow(stale.id)).pushStatus).toBe("FAILED");
  });

  it("RF-NUC-91 (b): recibos — DeviceNotRegistered borra el token (salvo que se registrara otro después), los resueltos se borran, los pendientes esperan y los de más de 24 h caducan", async () => {
    const julia = await createUser("Julia");
    const [gone, renewed, fine, waiting] = [await pairWithToken(julia), await pairWithToken(julia), await pairWithToken(julia), await pairWithToken(julia)];
    const now = new Date();
    const ago = (minutes: number) => new Date(now.getTime() - minutes * MINUTE);
    await integrationDb()
      .insertInto("core_push_ticket")
      .values([
        { id: "r-gone", deviceId: gone.deviceId, createdAt: ago(20) },
        { id: "r-renewed", deviceId: renewed.deviceId, createdAt: ago(20) },
        { id: "r-fine", deviceId: fine.deviceId, createdAt: ago(20) },
        { id: "r-waiting", deviceId: waiting.deviceId, createdAt: ago(20) },
        { id: "r-recent", deviceId: fine.deviceId, createdAt: ago(5) },
        { id: "r-expired", deviceId: fine.deviceId, createdAt: ago(25 * 60) },
      ])
      .execute();
    // Todos registraron su token hace una hora; la aplicación de `renewed`, otro DESPUÉS de aquel envío.
    await integrationDb()
      .updateTable("core_device")
      .set({ pushTokenUpdatedAt: ago(60) })
      .where("id", "in", [gone.deviceId, renewed.deviceId, fine.deviceId, waiting.deviceId])
      .execute();
    await integrationDb().updateTable("core_device").set({ pushTokenUpdatedAt: ago(1) }).where("id", "=", renewed.deviceId).execute();
    const notRegistered = { status: "error", message: "not registered", details: { error: "DeviceNotRegistered" } };
    expoReply = () => json({ data: { "r-gone": notRegistered, "r-renewed": notRegistered, "r-fine": { status: "ok" } } });

    const result = await checkPushReceipts({ now });
    expect(result).toEqual({ checked: 3, tokensCleared: 1, expired: 1 });
    const asked = expoCalls.filter((call) => call.url === EXPO_PUSH_RECEIPTS_URL);
    expect(asked).toHaveLength(1);
    expect((asked[0]!.body as { ids: string[] }).ids.sort()).toEqual(["r-fine", "r-gone", "r-renewed", "r-waiting"]);
    expect((await deviceRow(gone.deviceId)).pushToken).toBeNull();
    expect((await deviceRow(renewed.deviceId)).pushToken).toBe(renewed.token);
    expect((await deviceRow(fine.deviceId)).pushToken).toBe(fine.token);
    const left = (await integrationDb().selectFrom("core_push_ticket").select("id").where("id", "like", "r-%").execute()).map((row) => row.id).sort();
    expect(left).toEqual(["r-recent", "r-waiting"]);
  });

  it("RF-NUC-91 (c): con FOGARR_PUSH_CONTENT=full el aviso lleva el título y el cuerpo reales en el idioma del destinatario", async () => {
    const kai = await createUser("Kai", "gl");
    const invite = await call("POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + 24 * 60 * MINUTE).toISOString() }, { cookie: ana.cookie });
    expect((await call("POST", "/api/v1/invites/claim", { token: invite.json?.["token"] }, { cookie: kai.cookie })).status).toBe(200);
    const kaiMember = await memberOf(casa, kai.id);
    const phone = await pairWithToken(kai);
    usePush({ content: "full" });
    await notify(await contextOf(ana, casa), notice({ recipients: [kaiMember], params: { name: { member: anaMember } } }));
    await deliverPendingPush({ now: new Date() });
    expect(sentMessages().filter((message) => message.to === phone.token).map((message) => [message.title, message.body])).toEqual([["Novo membro", "Ana uniuse ao fogar"]]);
  });

  it("RF-NUC-15 (aviso), RF-NUC-91 (c): el aviso de seguridad de la cuenta viaja SIEMPRE con el texto genérico, también con FOGARR_PUSH_CONTENT=full", async () => {
    const eva = await createUser("Eva");
    const home = await call("POST", "/api/v1/households", { name: "Casa de Eva", type: "HOME" }, { cookie: eva.cookie });
    const householdId = String(home.json?.["id"]);
    const phone = await pairWithToken(eva);
    usePush({ content: "full" });
    await notify(await contextOf(eva, householdId), {
      type: "core.account.twoFactorFailures",
      recipients: [await memberOf(householdId, eva.id)],
      titleKey: "core.notifications.twoFactorFailures.title",
      bodyKey: "core.notifications.twoFactorFailures.body",
      params: { count: 10, days: 30 },
      ref: { moduleId: "core", entityType: "account", entityId: "security" },
    });
    await deliverPendingPush({ now: new Date() });
    const [message, ...rest] = sentMessages().filter((sent) => sent.to === phone.token);
    expect(rest).toHaveLength(0);
    expect(message).toMatchObject({ title: "Hogar", body: "Tienes un aviso nuevo", data: { path: `/h/${householdId}/notifications` } });
  });

  // ------------------------------------------------------------------ Aviso de prueba

  it("RF-NUC-91 (e): aviso de prueba — de la web o del dispositivo a uno de MIS dispositivos con avisos; el de otra persona, 404; sin token, 409; se envía en el trabajo", async () => {
    const leo = await createUser("Leo");
    const withPush = await pairWithToken(leo);
    const without = await pair(leo);
    const stranger = await pairWithToken(await createUser("Mara"));

    const fromWeb = await call("POST", `/api/v1/me/devices/${withPush.deviceId}/test-push`, {}, { cookie: leo.cookie });
    expect(fromWeb.status, fromWeb.text).toBe(202);
    expect(fromWeb.json).toEqual({ queued: true });
    expect(enqueued).toEqual([{ job: PUSH_TEST_JOB, payload: { deviceId: withPush.deviceId } }]);
    expect(expoCalls).toHaveLength(0);
    expect((await call("POST", `/api/v1/me/devices/${withPush.deviceId}/test-push`, {}, { bearer: without.accessToken })).status).toBe(202);

    const notMine = await call("POST", `/api/v1/me/devices/${stranger.deviceId}/test-push`, {}, { cookie: leo.cookie });
    const missing = await call("POST", `/api/v1/me/devices/${createId()}/test-push`, {}, { cookie: leo.cookie });
    expect(notMine.status).toBe(404);
    expect(notMine.json?.["code"]).toBe(missing.json?.["code"]);
    const noToken = await call("POST", `/api/v1/me/devices/${without.deviceId}/test-push`, {}, { cookie: leo.cookie });
    expect(noToken.status).toBe(409);
    expect(noToken.json?.["code"]).toBe("PUSH_NOT_ENABLED");

    expect(await sendTestPush(withPush.deviceId, { now: new Date() })).toBe("sent");
    expect(sentMessages()).toEqual([{ to: withPush.token, title: "fogarr", body: "Aviso de prueba: las notificaciones de este dispositivo funcionan", data: {}, sound: "default", channelId: "default" }]);

    // Cinco cada diez minutos por usuario.
    const statuses: number[] = [];
    for (let index = 0; index < 4; index += 1) statuses.push((await call("POST", `/api/v1/me/devices/${withPush.deviceId}/test-push`, {}, { cookie: leo.cookie })).status);
    expect(statuses).toEqual([202, 202, 202, 429]);
  });

  // ------------------------------------------------------------------ FOGARR_PUSH=off

  it("RF-NUC-91 (b): con FOGARR_PUSH=off no se guarda ningún token, nada queda pendiente y no se llama a ningún servicio; la bandeja sigue", async () => {
    const off = await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_PUSH: "off" }));
    const offApp = createApp(off);
    try {
      expect(off.jobs.jobs.map((job) => job.name).filter((name) => name.startsWith("core.notifications."))).toEqual([]);
      const meta = await offApp.request("/api/v1/meta");
      expect(((await meta.json()) as { features: { push: string } }).features.push).toBe("off");

      const phone = await pair(berta);
      const response = await offApp.request("/api/v1/me/devices/current/push-token", {
        method: "PUT",
        headers: { authorization: `Bearer ${phone.accessToken}`, "content-type": "application/json", "x-forwarded-for": "10.6.0.1" },
        body: JSON.stringify({ token: token() }),
      });
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe("FEATURE_DISABLED");
      expect((await deviceRow(phone.deviceId)).pushToken).toBeNull();

      // Berta tiene otro dispositivo con token de antes: aun así, nada queda pendiente ni sale.
      await integrationDb().updateTable("core_device").set({ pushToken: token(), pushProvider: "EXPO", pushTokenUpdatedAt: new Date() }).where("id", "=", phone.deviceId).execute();
      await notify(await contextOf(ana, casa), notice({ recipients: [bertaMember], dedupeKey: "push:off" }));
      const row = await rowOf(bertaMember, "push:off");
      expect(row.pushStatus).toBe("SKIPPED");
      expect(await deliverPendingPush({ now: new Date() })).toEqual({ sent: 0, failed: 0, skipped: 0, retried: 0, tokensCleared: 0 });
      expect(await checkPushReceipts({ now: new Date() })).toEqual({ checked: 0, tokensCleared: 0, expired: 0 });
      expect(await sendTestPush(phone.deviceId, { now: new Date() })).toBe("skipped");
      const test = await offApp.request(`/api/v1/me/devices/${phone.deviceId}/test-push`, {
        method: "POST",
        headers: { authorization: `Bearer ${phone.accessToken}`, "content-type": "application/json", "x-forwarded-for": "10.6.0.2" },
        body: "{}",
      });
      expect(test.status).toBe(403);
      expect(expoCalls).toHaveLength(0);
      // La bandeja sigue funcionando.
      const inbox = await offApp.request(H(casa, "/notifications"), { headers: { authorization: `Bearer ${phone.accessToken}`, "x-forwarded-for": "10.6.0.3" } });
      expect(inbox.status).toBe(200);
      expect(((await inbox.json()) as { items: { id: string }[] }).items.map((item) => item.id)).toContain(row.id);
      await integrationDb().updateTable("core_device").set({ pushToken: null, pushProvider: null, pushTokenUpdatedAt: null }).where("id", "=", phone.deviceId).execute();
    } finally {
      await off.jobs.stop();
    }
  });

  // ------------------------------------------------------------------ Secretos

  it("RF-NUC-91 (a), RNF-NUC-02: ningún token push aparece en ninguna respuesta de la API ni en ningún registro", () => {
    expect(tokens.length).toBeGreaterThan(10);
    const everything = [...responses, ...logLines].join("\n");
    for (const value of tokens) {
      expect(everything).not.toContain(value);
      // Ni siquiera su parte interior.
      expect(everything).not.toContain(value.slice("ExponentPushToken[".length, -1));
    }
    // Y los registros de la entrega llevan recuentos y códigos, no el contenido del aviso.
    expect(logLines.join("\n")).not.toMatch(/Tienes un aviso nuevo|Secreto Pérez|Casa Secreta/);
  });
});
