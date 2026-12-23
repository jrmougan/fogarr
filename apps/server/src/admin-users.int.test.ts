import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword, settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { lockInstanceAdmins } from "@/core/instance";
import { logger } from "@/core/kernel";
import { connectionsWaitingForLock, integrationDatabaseAvailable, integrationDb, useFreshDatabase, withSingleConnection, type FreshDatabase } from "@/core/testing/integration";
import { createPasswordReset } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Administración de cuentas y dispositivos (RF-NUC-18) por HTTP, contra el arranque de verdad y
// PostgreSQL REAL: quién puede, qué se corta y que nada de lo cortado revive.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";
const HOUR = 60 * 60_000;
const ADMIN_USERS = "/api/v1/admin/users";
const CONFIRMATION = "/api/v1/admin/confirmation";

type Json = Record<string, unknown>;
type Trx = Parameters<Parameters<ReturnType<ReturnType<typeof integrationDb>["transaction"]>["execute"]>[0]>[0];
interface Reply {
  status: number;
  json: Json | null;
  text: string;
  setCookies: string[];
}
interface CallOptions {
  cookie?: string;
  bearer?: string;
}
interface User {
  id: string;
  name: string;
  email: string;
  cookie: string;
  householdId: string;
}

function codeFor(base32: string, offset = 0): string {
  let bits = "";
  for (const symbol of base32) bits += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(symbol).toString(2).padStart(5, "0");
  const key = Buffer.from((bits.match(/[01]{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const digest = createHmac("sha1", key).update(counter).digest();
  return String((digest.readUInt32BE(digest.readUInt8(19) & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

describe.skipIf(!integrationDatabaseAvailable())("administración de cuentas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let passwordHash = "";
  let counter = 0;
  const freshIp = () => `10.2.${Math.floor((counter += 1) / 250)}.${counter % 250}`;
  const db = () => integrationDb();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_admin_users");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true" }),
    );
    app = createApp(deps);
    passwordHash = await hashPassword(PASSWORD);
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": freshIp(), origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    if (options.bearer) headers["authorization"] = `Bearer ${options.bearer}`;
    const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
    const text = await response.text();
    let json: Json | null = null;
    try {
      json = text ? (JSON.parse(text) as Json) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, setCookies: response.headers.getSetCookie() };
  }
  const cookiesOf = (reply: Reply) =>
    reply.setCookies
      .filter((cookie) => !/Max-Age=0(?:;|$)/i.test(cookie))
      .map((cookie) => cookie.split(";")[0] as string)
      .join("; ");
  const signIn = (email: string, password = PASSWORD) => call("POST", "/api/auth/sign-in/email", { email, password });
  async function openSession(email: string, password = PASSWORD): Promise<string> {
    const reply = await signIn(email, password);
    expect(reply.status, reply.text).toBe(200);
    expect(cookiesOf(reply)).toContain(`${SESSION}=`);
    return cookiesOf(reply);
  }
  const expectCode = (reply: Reply, status: number, code: string) => {
    expect(reply.status, reply.text).toBe(status);
    expect(reply.json).toMatchObject({ code });
  };
  const ok = (reply: Reply, status = 200): Json => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json as Json;
  };

  async function createUser(name: string, extra: { isInstanceAdmin?: boolean } = {}): Promise<User> {
    const id = createId();
    const householdId = createId();
    const email = `${name.toLowerCase().replace(/[^a-z0-9]/g, "")}-${(counter += 1)}@admin.test`;
    await db().insertInto("core_user").values({ id, name, email, locale: "es", isInstanceAdmin: extra.isInstanceAdmin ?? false }).execute();
    await db().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    await db().insertInto("core_household").values({ id: householdId, name: "Personal", type: "PERSONAL", timezone: "Europe/Madrid", createdByUserId: id }).execute();
    await db().insertInto("core_member").values({ id: createId(), householdId, userId: id, displayName: name, role: "OWNER" }).execute();
    return { id, name, email, householdId, cookie: await openSession(email) };
  }
  /** Administradora que acaba de confirmar su contraseña: lo que hacen las demás pruebas empieza ahí. */
  async function createAdmin(name = "Admin"): Promise<User> {
    const admin = await createUser(name, { isInstanceAdmin: true });
    await setConfirmedAt(admin.id, new Date());
    return admin;
  }
  const setConfirmedAt = (userId: string, adminConfirmedAt: Date | null) => db().updateTable("core_session").set({ adminConfirmedAt }).where("userId", "=", userId).execute();
  const confirm = (cookie: string, password = PASSWORD) => call("POST", CONFIRMATION, { password }, { cookie });
  /** Deja a esas personas como únicas administradoras. */
  const onlyAdmins = (...admins: User[]) =>
    db().updateTable("core_user").set({ isInstanceAdmin: false }).where("id", "not in", admins.map(({ id }) => id)).execute();

  const patch = (admin: User, userId: string, body: unknown) => call("PATCH", `${ADMIN_USERS}/${userId}`, body, { cookie: admin.cookie });
  const resetLink = (admin: User, userId: string) => call("POST", `${ADMIN_USERS}/${userId}/reset-link`, undefined, { cookie: admin.cookie });
  const getUser = async (admin: User, userId: string) => ok(await call("GET", `${ADMIN_USERS}/${userId}`, undefined, { cookie: admin.cookie }));
  const tokenOf = (url: unknown) => {
    const match = /^https:\/\/fogarr\.test\/reset-password#token=([A-Za-z0-9_-]{43})$/.exec(String(url));
    if (!match?.[1]) throw new Error("el enlace no tiene la forma esperada");
    return match[1];
  };
  const complete = (token: string, password = NEW_PASSWORD) => call("POST", "/api/v1/password-reset", { token, password });
  const me = (options: CallOptions) => call("GET", "/api/v1/me", undefined, options);

  async function pairingCode(user: User): Promise<string> {
    return String(ok(await call("POST", "/api/v1/devices/pairings", {}, { cookie: user.cookie }), 201)["code"]);
  }
  const redeem = (code: string) => call("POST", "/api/v1/devices/token", { grant: "pairing_code", code, device: { name: "Pixel", platform: "ANDROID", appVersion: "1.0.0", apiRevision: 44 } });
  const refresh = (refreshToken: string) => call("POST", "/api/v1/devices/token", { grant: "refresh_token", refreshToken });
  async function pair(user: User) {
    return ok(await redeem(await pairingCode(user))) as { deviceId: string; accessToken: string; refreshToken: string };
  }
  const apiKey = async (user: User) => String(ok(await call("POST", "/api/v1/me/api-keys", { name: "guion" }, { cookie: user.cookie }), 201)["key"]);
  async function enableTwoFactor(user: User): Promise<string> {
    const secret = String(ok(await call("POST", "/api/v1/me/two-factor", { password: PASSWORD }, { cookie: user.cookie }), 201)["secret"]);
    ok(await call("POST", "/api/v1/me/two-factor/confirm", { code: codeFor(secret) }, { cookie: user.cookie }));
    return secret;
  }

  const userRow = (id: string) => db().selectFrom("core_user").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const adminEvents = (userId: string) =>
    db().selectFrom("core_security_event").select(["kind", "detail", "deviceId", "ip"]).where("userId", "=", userId).where("kind", "like", "admin.%").orderBy("createdAt").execute();
  const kindsOf = async (userId: string) => (await adminEvents(userId)).map(({ kind }) => kind);
  const noticesOf = async (user: User) =>
    (await db().selectFrom("core_notification").select("type").where("householdId", "=", user.householdId).orderBy("createdAt").execute()).map(({ type }) => type);
  const activeAdmins = async () =>
    (await db().selectFrom("core_user").select("id").where("isInstanceAdmin", "=", true).where("disabledAt", "is", null).execute()).map(({ id }) => id);

  // ------------------------------------------------------------------ Quién puede

  it("RF-NUC-18 (guarda): para quien no es administrador con sesión web, toda ruta responde lo mismo que una que no existe", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const device = await pair(admin);
    const key = await apiKey(admin);
    const callers: Array<[string, CallOptions]> = [
      ["anónimo", {}],
      ["no administradora", { cookie: ana.cookie }],
      ["dispositivo de un administrador", { bearer: device.accessToken }],
      ["clave de un administrador", { bearer: key }],
    ];
    const routes: Array<[string, string, unknown?]> = [
      ["GET", ADMIN_USERS],
      ["POST", ADMIN_USERS, { name: "X", email: "x@admin.test" }],
      ["POST", ADMIN_USERS, "{mal formado"],
      ["GET", `${ADMIN_USERS}/${ana.id}`],
      ["PATCH", `${ADMIN_USERS}/${ana.id}`, { isInstanceAdmin: true }],
      ["POST", `${ADMIN_USERS}/${ana.id}/reset-link`],
      ["GET", `${ADMIN_USERS}/${admin.id}/devices`],
      ["DELETE", `${ADMIN_USERS}/${admin.id}/devices/${device.deviceId}`],
      ["POST", CONFIRMATION, { password: PASSWORD }],
    ];
    for (const [who, options] of callers) {
      const unknown = await call("GET", "/api/v1/esto-no-existe", undefined, options);
      expect(unknown.status, who).toBe(404);
      for (const [method, path, body] of routes) {
        const reply = await call(method, path, body, options);
        expect([reply.status, reply.text], `${who}: ${method} ${path}`).toEqual([unknown.status, unknown.text]);
      }
    }
    expect((await userRow(ana.id)).isInstanceAdmin).toBe(false);
    expect((await me({ bearer: device.accessToken })).status).toBe(200);
    // Retirar la administración vale en la petición siguiente.
    ok(await call("GET", ADMIN_USERS, undefined, { cookie: admin.cookie }));
    await db().updateTable("core_user").set({ isInstanceAdmin: false }).where("id", "=", admin.id).execute();
    expect((await call("GET", ADMIN_USERS, undefined, { cookie: admin.cookie })).status).toBe(404);
  });

  // ------------------------------------------------------------------ Confirmar con la contraseña

  it("RF-NUC-18 (confirmar): cada acción delicada pide la contraseña; vale 10 minutos y solo en esa sesión; ver no la pide", async () => {
    const admin = await createAdmin();
    await setConfirmedAt(admin.id, null);
    const other = await openSession(admin.email);
    const ana = await createUser("Ana");
    const device = await pair(ana);
    const user = `${ADMIN_USERS}/${ana.id}`;
    const email = `nueva-${(counter += 1)}@admin.test`;
    const actions: Array<[string, string, unknown, number]> = [
      ["POST", ADMIN_USERS, { name: "Nueva", email }, 201],
      ["POST", `${user}/reset-link`, undefined, 201],
      ["PATCH", user, { removeTwoFactor: true }, 200],
      ["PATCH", user, { isInstanceAdmin: true }, 200],
      ["PATCH", user, { isInstanceAdmin: false }, 200],
      ["DELETE", `${user}/devices/${device.deviceId}`, undefined, 200],
      ["PATCH", user, { disabled: true }, 200],
      ["PATCH", user, { disabled: false }, 200],
    ];
    const allRejected = async (cookie: string) => {
      for (const [method, path, body] of actions) {
        const reply = await call(method, path, body, { cookie });
        expectCode(reply, 403, "CONFIRMATION_REQUIRED");
        expect(reply.json?.["data"], `${method} ${path}`).toEqual({ method: "password" });
      }
    };
    await allRejected(admin.cookie);
    // Ni cambia nada, ni gasta el límite de enlaces, ni dice si la cuenta existe.
    expect(await kindsOf(ana.id)).toEqual([]);
    expect(await userRow(ana.id)).toMatchObject({ disabledAt: null, isInstanceAdmin: false });
    expect((await me({ bearer: device.accessToken })).status).toBe(200);
    expect(await db().selectFrom("core_rate_limit").select("key").where("key", "=", `admin-password-link:${admin.id}`).execute()).toEqual([]);
    expectCode(await patch(admin, "no-existe", { disabled: true }), 403, "CONFIRMATION_REQUIRED");
    for (const path of [ADMIN_USERS, user, `${user}/devices`]) ok(await call("GET", path, undefined, { cookie: admin.cookie }));

    const before = Date.now();
    const until = new Date(String(ok(await confirm(admin.cookie))["confirmedUntil"])).getTime();
    expect(until).toBeGreaterThanOrEqual(before + 10 * 60_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
    // La otra sesión de la misma persona sigue sin confirmar.
    await allRejected(other);
    for (const [method, path, body, status] of actions) ok(await call(method, path, body, { cookie: admin.cookie }), status);

    await setConfirmedAt(admin.id, new Date(Date.now() - 10 * 60_000));
    await allRejected(admin.cookie);
    // Ni una marca del futuro, si el reloj retrocede.
    await setConfirmedAt(admin.id, new Date(Date.now() + 60 * 60_000));
    await allRejected(admin.cookie);
    await setConfirmedAt(admin.id, new Date(Date.now() - 9 * 60_000));
    ok(await resetLink(admin, ana.id), 201);
  });

  it("RF-NUC-18 (confirmar): una contraseña mala no confirma y queda anotada; 5 intentos en 15 minutos, aciertos incluidos", async () => {
    const admin = await createAdmin();
    await setConfirmedAt(admin.id, null);
    const ana = await createUser("Ana");
    for (let attempt = 0; attempt < 4; attempt += 1) expectCode(await confirm(admin.cookie, "no-es-esta-contraseña"), 403, "PASSWORD_INCORRECT");
    expect(await adminEvents(admin.id)).toMatchObject(Array.from({ length: 4 }, () => ({ kind: "admin.confirmationFailed", detail: { byUserId: admin.id } })));
    expectCode(await resetLink(admin, ana.id), 403, "CONFIRMATION_REQUIRED");
    ok(await confirm(admin.cookie));
    const limited = await confirm(await openSession(admin.email));
    expectCode(limited, 429, "RATE_LIMITED");
    // El límite no deshace lo ya confirmado.
    ok(await resetLink(admin, ana.id), 201);
  });

  it("RF-NUC-18 (confirmar): salir, cambiar la contraseña y dejar de administrar anulan la confirmación", async () => {
    const boss = await createAdmin("Jefa");
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    // Dejar de administrar, aunque se recupere enseguida.
    ok(await patch(boss, admin.id, { isInstanceAdmin: false }));
    ok(await patch(boss, admin.id, { isInstanceAdmin: true }));
    expectCode(await resetLink(admin, ana.id), 403, "CONFIRMATION_REQUIRED");
    // Cambiar la contraseña: la sesión sigue, la confirmación no.
    ok(await confirm(admin.cookie));
    ok(await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie: admin.cookie }));
    expectCode(await resetLink(admin, ana.id), 403, "CONFIRMATION_REQUIRED");
    expectCode(await confirm(admin.cookie, PASSWORD), 403, "PASSWORD_INCORRECT");
    ok(await confirm(admin.cookie, NEW_PASSWORD));
    ok(await resetLink(admin, ana.id), 201);
    // Salir y volver a entrar con la contraseña: hay que confirmar otra vez.
    ok(await call("POST", "/api/auth/sign-out", {}, { cookie: admin.cookie }));
    expect((await resetLink(admin, ana.id)).status).toBe(404);
    expectCode(await call("POST", `${ADMIN_USERS}/${ana.id}/reset-link`, undefined, { cookie: await openSession(admin.email, NEW_PASSWORD) }), 403, "CONFIRMATION_REQUIRED");
  });

  /** Ejecuta `request` con la cuenta bloqueada, aplica `change` cuando ya la está esperando y la suelta. */
  async function whileWaiting(userId: string, request: () => Promise<Reply>, change: (trx: Trx) => Promise<unknown>): Promise<Reply> {
    let reply: Promise<Reply> | undefined;
    await db()
      .transaction()
      .execute(async (trx) => {
        await trx.selectFrom("core_user").select("id").where("id", "=", userId).forNoKeyUpdate().execute();
        reply = request();
        await vi.waitFor(
          async () => expect(await connectionsWaitingForLock()).toBeGreaterThan(0),
          { timeout: 10_000, interval: 25 },
        );
        await change(trx);
      });
    return reply as Promise<Reply>;
  }

  it("RF-NUC-18 (confirmar, carrera): si la contraseña cambia mientras se comprueba, la anterior no confirma", async () => {
    const admin = await createAdmin();
    await setConfirmedAt(admin.id, null);
    const password = await hashPassword(NEW_PASSWORD);
    const reply = await whileWaiting(admin.id, () => confirm(admin.cookie), (trx) => trx.updateTable("core_account").set({ password }).where("userId", "=", admin.id).execute());
    expectCode(reply, 403, "PASSWORD_INCORRECT");
    expectCode(await resetLink(admin, admin.id), 403, "CONFIRMATION_REQUIRED");
  });

  it("RF-NUC-13, RF-NUC-15, RF-NUC-18 (carreras): desactivada a mitad, ni se cambia la contraseña ni se activa el segundo factor", async () => {
    const disable = (id: string) => (trx: Trx) => trx.updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", id).execute();
    const ana = await createUser("Ana");
    const changed = await whileWaiting(ana.id, () => call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie: ana.cookie }), disable(ana.id));
    expect(changed.status, changed.text).toBe(401);
    expect((await db().selectFrom("core_account").select("password").where("userId", "=", ana.id).executeTakeFirstOrThrow()).password).toBe(passwordHash);

    const berta = await createUser("Berta");
    const secret = String(ok(await call("POST", "/api/v1/me/two-factor", { password: PASSWORD }, { cookie: berta.cookie }), 201)["secret"]);
    const activated = await whileWaiting(berta.id, () => call("POST", "/api/v1/me/two-factor/confirm", { code: codeFor(secret) }, { cookie: berta.cookie }), disable(berta.id));
    expect(activated.status, activated.text).toBe(401);
    expect((await userRow(berta.id)).twoFactorEnabled).toBe(false);
  });

  // ------------------------------------------------------------------ Lista

  it("RF-NUC-18 (listar): por nombre y en páginas, con sus recuentos, sin invitados y buscando el texto tal cual", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Zz_Ana%1");
    const berta = await createUser("ZzXAnaY1");
    await db().insertInto("core_user").values({ id: createId(), name: "Zz invitado", isGuest: true }).execute();
    await pair(ana);
    await apiKey(ana);
    await enableTwoFactor(ana);

    const addHousehold = async (status: "ACTIVE" | "ARCHIVED", members: Array<[User | null, "OWNER" | "MEMBER"]>) => {
      const id = createId();
      await db().insertInto("core_household").values({ id, name: "Casa", type: "HOME", timezone: "Europe/Madrid", createdByUserId: ana.id, status, ...(status === "ARCHIVED" ? { archivedAt: new Date() } : {}) }).execute();
      for (const [user, role] of members) {
        await db().insertInto("core_member").values({ id: createId(), householdId: id, userId: user?.id ?? null, displayName: user?.name ?? "Sin cuenta", role }).execute();
      }
    };
    await addHousehold("ACTIVE", [[ana, "OWNER"], [berta, "MEMBER"]]); // única propietaria
    await addHousehold("ACTIVE", [[ana, "OWNER"], [berta, "OWNER"]]); // hay otra
    await addHousehold("ACTIVE", [[ana, "OWNER"], [null, "MEMBER"]]); // nadie más con cuenta
    await addHousehold("ARCHIVED", [[ana, "OWNER"], [berta, "MEMBER"]]);

    expect(await getUser(admin, ana.id)).toMatchObject({
      name: ana.name,
      email: ana.email,
      disabledAt: null,
      isInstanceAdmin: false,
      twoFactorEnabled: true,
      pendingPassword: false,
      householdCount: 4,
      soleOwnerCount: 1,
      deviceCount: 1,
      apiKeyCount: 1,
      isSelf: false,
    });
    // Con la otra propietaria desactivada, Ana pasa a ser la única también allí.
    ok(await patch(admin, berta.id, { disabled: true }));
    expect(await getUser(admin, ana.id)).toMatchObject({ soleOwnerCount: 2 });
    expect(await getUser(admin, admin.id)).toMatchObject({ isSelf: true, householdCount: 0 });

    const list = async (query: string) => ok(await call("GET", `${ADMIN_USERS}?${query}`, undefined, { cookie: admin.cookie })) as { items: Array<{ id: string; name: string }>; nextCursor: string | null };
    expect((await list("q=zz")).items.map(({ id }) => id).sort()).toEqual([ana.id, berta.id].sort());
    expect((await list(`q=${encodeURIComponent("zz_ana%1")}`)).items.map(({ id }) => id)).toEqual([ana.id]);
    expect((await list(`q=${encodeURIComponent(ana.email.toUpperCase())}`)).items.map(({ id }) => id)).toEqual([ana.id]);

    const all = (await list("limit=100")).items.map(({ id }) => id);
    const paged: string[] = [];
    for (let cursor: string | null = ""; cursor !== null; ) {
      const page: { items: Array<{ id: string }>; nextCursor: string | null } = await list(`limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      paged.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(all);
    expect((await call("GET", `${ADMIN_USERS}/no-existe`, undefined, { cookie: admin.cookie })).status).toBe(404);
  });

  it("RF-NUC-18 (último acceso): se anota al usar la cuenta, como mucho una vez por hora y sin cambiar updatedAt", async () => {
    const ana = await createUser("Ana");
    const before = await userRow(ana.id);
    expect(before.lastSeenAt).toBeNull();
    await me({ cookie: ana.cookie });
    await settleLastSeen();
    const seen = await userRow(ana.id);
    expect(seen.lastSeenAt).toBeInstanceOf(Date);
    expect(seen.updatedAt).toEqual(before.updatedAt);
    await me({ cookie: ana.cookie });
    await settleLastSeen();
    expect((await userRow(ana.id)).lastSeenAt).toEqual(seen.lastSeenAt);
  });

  // ------------------------------------------------------------------ Crear y enlaces

  it("RF-NUC-18 (crear): nace sin contraseña y con su hogar personal; el enlace vale 24 horas y una vez, y con él se entra", async () => {
    const admin = await createAdmin();
    const email = `nueva-${createId()}@admin.test`;
    const created = ok(await call("POST", ADMIN_USERS, { name: "Nueva", email: ` ${email.toUpperCase()} ` }, { cookie: admin.cookie }), 201) as { user: Json; link: { url: string; expiresAt: string } };
    expect(created.user).toMatchObject({ name: "Nueva", email, pendingPassword: true, isInstanceAdmin: false, householdCount: 0, lastSeenAt: null });
    const userId = String(created.user["id"]);
    const ttl = new Date(created.link.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(23.9 * HOUR);
    expect(ttl).toBeLessThanOrEqual(24 * HOUR);
    const personal = await db().selectFrom("core_member as m").innerJoin("core_household as h", "h.id", "m.householdId").select(["h.type", "m.role"]).where("m.userId", "=", userId).execute();
    expect(personal).toEqual([{ type: "PERSONAL", role: "OWNER" }]);
    expect(await kindsOf(userId)).toEqual(["admin.userCreated"]);

    expect((await signIn(email, NEW_PASSWORD)).status).toBe(401);
    ok(await complete(tokenOf(created.link.url)));
    expectCode(await complete(tokenOf(created.link.url)), 403, "RESET_LINK_INVALID");
    expect((await me({ cookie: await openSession(email, NEW_PASSWORD) })).json).toMatchObject({ id: userId, isInstanceAdmin: false });
    expect(await getUser(admin, userId)).toMatchObject({ pendingPassword: false });
  });

  it("RF-NUC-18 (correo repetido): 409 EMAIL_TAKEN, también con dos altas a la vez, y no queda nada a medias", async () => {
    const admin = await createAdmin();
    const email = `carrera-${createId()}@admin.test`;
    const create = () => call("POST", ADMIN_USERS, { name: "Doble", email }, { cookie: admin.cookie });
    const replies = await Promise.all([create(), create(), create()]);
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409, 409]);
    for (const reply of replies.filter(({ status }) => status === 409)) expect(reply.json).toMatchObject({ code: "EMAIL_TAKEN" });
    expect(await db().selectFrom("core_member").select("id").where("displayName", "=", "Doble").execute()).toHaveLength(1);

    // El choque con el índice único: otra transacción inserta el correo y confirma después.
    const raced = `indice-${createId()}@admin.test`;
    let pending: Promise<Reply> | undefined;
    await db()
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto("core_user").values({ id: createId(), name: "Registro", email: raced }).execute();
        pending = call("POST", ADMIN_USERS, { name: "Tarde", email: raced }, { cookie: admin.cookie });
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
    expectCode(await (pending as Promise<Reply>), 409, "EMAIL_TAKEN");
  });

  it("RF-NUC-13, RF-NUC-18 (enlace de restablecimiento): 1 hora, anula el anterior, avisa a la persona y queda anotado; 24 horas si aún no tiene contraseña", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const first = ok(await resetLink(admin, ana.id), 201);
    const second = ok(await resetLink(admin, ana.id), 201);
    const ttl = new Date(String(second["expiresAt"])).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(0.9 * HOUR);
    expect(ttl).toBeLessThanOrEqual(HOUR);
    expectCode(await complete(tokenOf(first["url"])), 403, "RESET_LINK_INVALID");
    // Generarlo no cambia nada todavía: Ana sigue dentro. Canjearlo mueve `updatedAt`, de lo que
    // depende el importador de killbill para no pisar la contraseña (07, apartado 7).
    const credential = () => db().selectFrom("core_account").select(["createdAt", "updatedAt"]).where("userId", "=", ana.id).executeTakeFirstOrThrow();
    const untouched = await credential();
    expect(untouched.updatedAt).toEqual(untouched.createdAt);
    expect((await me({ cookie: ana.cookie })).status).toBe(200);
    ok(await complete(tokenOf(second["url"])));
    expect((await credential()).updatedAt).not.toEqual(untouched.updatedAt);
    expect((await me({ cookie: ana.cookie })).status).toBe(401);
    expect(await kindsOf(ana.id)).toEqual(["admin.resetLinkCreated", "admin.resetLinkCreated"]);
    expect((await adminEvents(ana.id))[0]?.detail).toEqual({ byUserId: admin.id });
    expect(await noticesOf(ana)).toEqual(["core.account.adminPasswordLink", "core.account.adminPasswordLink"]);
    const cookie = await openSession(ana.email, NEW_PASSWORD);
    const inbox = ok(await call("GET", `/api/v1/households/${ana.householdId}/notifications`, undefined, { cookie })) as { items: Json[] };
    expect(inbox.items[0]).toMatchObject({ title: "Enlace para cambiar tu contraseña" });

    // Cuenta sin nada con lo que entrar.
    await db().deleteFrom("core_account").where("userId", "=", ana.id).execute();
    const pending = ok(await resetLink(admin, ana.id), 201);
    expect(new Date(String(pending["expiresAt"])).getTime() - Date.now()).toBeGreaterThan(23.9 * HOUR);
    ok(await complete(tokenOf(pending["url"])));
    await openSession(ana.email, NEW_PASSWORD);

    // Sobre uno mismo no hay aviso.
    ok(await resetLink(admin, admin.id), 201);
    expect(await noticesOf(admin)).toEqual([]);
    expect((await resetLink(admin, "no-existe")).status).toBe(404);
  });

  it("RF-NUC-18 (límite): 20 enlaces por administrador en 10 minutos entre altas y restablecimientos; después, 429", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    ok(await call("POST", ADMIN_USERS, { name: "Una", email: `una-${createId()}@admin.test` }, { cookie: admin.cookie }), 201);
    for (let index = 0; index < 19; index += 1) ok(await resetLink(admin, ana.id), 201);
    expectCode(await resetLink(admin, ana.id), 429, "RATE_LIMITED");
    expectCode(await call("POST", ADMIN_USERS, { name: "Otra", email: `otra-${createId()}@admin.test` }, { cookie: admin.cookie }), 429, "RATE_LIMITED");
  });

  it("RNF-NUC-02, RF-NUC-18 (secretos): ni el enlace ni su token llegan a los registros, al historial, a los avisos ni a la base de datos", async () => {
    const lines: string[] = [];
    const spies = (["debug", "info", "warn", "error", "fatal"] as const).map((level) => vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => void lines.push(JSON.stringify(args))) as never));
    try {
      const admin = await createAdmin();
      const ana = await createUser("Ana");
      const created = ok(await call("POST", ADMIN_USERS, { name: "Nueva", email: `secreta-${createId()}@admin.test` }, { cookie: admin.cookie }), 201) as { link: Json };
      const tokens = [tokenOf(created.link["url"]), tokenOf(ok(await resetLink(admin, ana.id), 201)["url"])];
      const stored = JSON.stringify([
        await db().selectFrom("core_security_event").selectAll().execute(),
        await db().selectFrom("core_notification").selectAll().execute(),
        await db().selectFrom("core_verification").selectAll().execute(),
        await db().selectFrom("core_activity").selectAll().execute(),
      ]);
      for (const token of tokens) {
        expect(stored).not.toContain(token);
        expect(lines.join("\n")).not.toContain(token);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  // ------------------------------------------------------------------ Desactivar y reactivar

  it("RF-NUC-18 (desactivar y reactivar): corta en el acto sesión, dispositivo, clave, enlace y emparejamiento; reactivar no revive nada", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const other = await openSession(ana.email);
    const device = await pair(ana);
    await db().updateTable("core_device").set({ pushToken: "ExponentPushToken[x]", pushProvider: "EXPO" }).where("id", "=", device.deviceId).execute();
    const key = await apiKey(ana);
    const code = await pairingCode(ana);
    const link = tokenOf(ok(await resetLink(admin, ana.id), 201)["url"]);

    const disabled = ok(await patch(admin, ana.id, { disabled: true }));
    expect(disabled).toMatchObject({ revoked: { sessions: 2, devices: 1, apiKeys: 1 }, user: { deviceCount: 0, apiKeyCount: 0 } });
    expect((disabled["user"] as Json)["disabledAt"]).not.toBeNull();

    const nothingWorks = async (label: string) => {
      expect((await me({ cookie: ana.cookie })).status, label).toBe(401);
      expect((await me({ cookie: other })).status, label).toBe(401);
      expectCode(await me({ bearer: device.accessToken }), 401, "DEVICE_REVOKED");
      expectCode(await refresh(device.refreshToken), 401, "DEVICE_REVOKED");
      expect((await me({ bearer: key })).status, label).toBe(401);
      expectCode(await redeem(code), 403, "PAIRING_CODE_INVALID");
      expectCode(await complete(link), 403, "RESET_LINK_INVALID");
    };
    await nothingWorks("desactivada");
    expect(await db().selectFrom("core_device").select(["revokedReason", "pushToken"]).where("id", "=", device.deviceId).executeTakeFirst()).toEqual({ revokedReason: "USER_DISABLED", pushToken: null });
    // La misma respuesta que con la contraseña mal, y sin cookie.
    const right = await signIn(ana.email);
    const wrong = await signIn(ana.email, "no-es-la-contraseña");
    expect([right.status, right.text, right.setCookies]).toEqual([wrong.status, wrong.text, wrong.setCookies]);
    expect(right).toMatchObject({ status: 401, setCookies: [] });
    // Sigue en sus hogares.
    expect(await db().selectFrom("core_member").select("status").where("userId", "=", ana.id).execute()).toEqual([{ status: "ACTIVE" }]);
    expectCode(await resetLink(admin, ana.id), 409, "USER_DISABLED");
    expectCode(await patch(admin, ana.id, { isInstanceAdmin: true }), 409, "USER_DISABLED");
    // Repetirlo no hace nada.
    expect(ok(await patch(admin, ana.id, { disabled: true }))["revoked"]).toEqual({ sessions: 0, devices: 0, apiKeys: 0 });

    // Lo que se colara justo mientras se desactivaba: ni vale ahora ni al reactivar.
    const { token: late } = (await createPasswordReset(ana.email, { now: new Date() })) ?? { token: "" };
    expectCode(await complete(late), 403, "RESET_LINK_INVALID");
    await db().insertInto("core_session").values({ id: createId(), userId: ana.id, token: createId(), expiresAt: new Date(Date.now() + HOUR) }).execute();
    await db().updateTable("core_device").set({ revokedAt: null, revokedReason: null }).where("id", "=", device.deviceId).execute();
    await db().updateTable("core_api_key").set({ revokedAt: null, revokedReason: null }).where("userId", "=", ana.id).execute();
    expect((await me({ bearer: key })).status).toBe(401);
    expect(ok(await patch(admin, ana.id, { disabled: false }))).toMatchObject({ user: { disabledAt: null }, revoked: { sessions: 1, devices: 1, apiKeys: 1 } });
    await nothingWorks("reactivada");
    expectCode(await complete(late), 403, "RESET_LINK_INVALID");
    expect((await me({ cookie: await openSession(ana.email) })).status).toBe(200);
    expect(await kindsOf(ana.id)).toEqual(["admin.resetLinkCreated", "admin.userDisabled", "admin.userEnabled"]);
    expect(await noticesOf(ana)).toEqual(["core.account.adminPasswordLink", "core.account.adminAccountEnabled"]);
  });

  it("RF-NUC-15, RF-NUC-18 (segundo paso): con la cuenta desactivada, la contraseña buena no da reto y uno ya abierto no se completa", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const secret = await enableTwoFactor(ana);
    const challenge = await signIn(ana.email);
    expect(challenge.json).toMatchObject({ twoFactorRedirect: true });
    ok(await patch(admin, ana.id, { disabled: true }));
    const verify = (cookie: string, offset: number) => call("POST", "/api/auth/two-factor/verify-totp", { code: codeFor(secret, offset) }, { cookie });
    const dead = await verify(cookiesOf(challenge), 1);
    expectCode(dead, 401, "INVALID_TWO_FACTOR_COOKIE");
    const right = await signIn(ana.email);
    const wrong = await signIn(ana.email, "no-es-la-contraseña");
    expect([right.status, right.text, right.setCookies]).toEqual([wrong.status, wrong.text, wrong.setCookies]);

    // El reto sobrevive si la desactivación llega sin borrarlo (carrera): tampoco abre sesión.
    ok(await patch(admin, ana.id, { disabled: false }));
    const alive = await signIn(ana.email);
    await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", ana.id).execute();
    await db().updateTable("core_two_factor").set({ lastUsedStep: null }).where("userId", "=", ana.id).execute();
    const refused = await verify(cookiesOf(alive), 0);
    expectCode(refused, 401, "INVALID_TWO_FACTOR_COOKIE");
    expect(cookiesOf(refused)).not.toContain(SESSION);
    expect(await db().selectFrom("core_session").select("id").where("userId", "=", ana.id).execute()).toEqual([]);
  });

  it("RF-NUC-18 (carreras): sesiones, claves y emparejamientos creados a la vez que se desactiva no valen ni entonces ni al reactivar", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const codes = [await pairingCode(ana)];
    const [disabled, session, key, paired] = await Promise.all([
      patch(admin, ana.id, { disabled: true }),
      signIn(ana.email),
      call("POST", "/api/v1/me/api-keys", { name: "carrera" }, { cookie: ana.cookie }),
      redeem(codes[0] as string),
    ]);
    ok(disabled);
    const attempts: CallOptions[] = [];
    if (session.status === 200) attempts.push({ cookie: cookiesOf(session) });
    if (key.status === 201) attempts.push({ bearer: String(key.json?.["key"]) });
    if (paired.status === 200) attempts.push({ bearer: String(paired.json?.["accessToken"]) });
    for (const options of attempts) expect((await me(options)).status).toBe(401);
    ok(await patch(admin, ana.id, { disabled: false }));
    for (const options of attempts) expect((await me(options)).status).toBe(401);
  });

  it("RF-NUC-18 (carreras): lo creado con la desactivación ya en marcha se corta también", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    // Con la cuenta retenida, la desactivación espera y la sesión se abre seguro mientras tanto. La clave
    // espera también a la cuenta: nace antes, y se revoca, o ya no nace.
    const { disabling, creating, cookie } = await db()
      .transaction()
      .execute(async (trx) => {
        await trx.selectFrom("core_user").select("id").where("id", "=", ana.id).forNoKeyUpdate().execute();
        const disabling = patch(admin, ana.id, { disabled: true });
        const creating = call("POST", "/api/v1/me/api-keys", { name: "carrera" }, { cookie: ana.cookie });
        return { disabling, creating, cookie: await openSession(ana.email) };
      });
    ok(await disabling);
    const key = await creating;
    const attempts: CallOptions[] = [{ cookie }, ...(key.status === 201 ? [{ bearer: String(key.json?.["key"]) }] : [])];
    for (const options of attempts) expect((await me(options)).status).toBe(401);
    ok(await patch(admin, ana.id, { disabled: false }));
    for (const options of attempts) expect((await me(options)).status).toBe(401);
  });

  it("RF-NUC-18 (invitaciones): las que creó dejan de servir al desactivarla, y no reviven al reactivarla", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const householdId = String(ok(await call("POST", "/api/v1/households", { name: "Casa", type: "HOME" }, { cookie: ana.cookie }), 201)["id"]);
    const created = ok(await call("POST", `/api/v1/households/${householdId}/invites`, { role: "ADMIN", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }, { cookie: ana.cookie }), 201);
    const token = String(created["token"]);
    const register = () => call("POST", "/api/v1/register", { name: "Otra Ana", email: `otra-${createId()}@admin.test`, password: PASSWORD, inviteToken: token });
    ok(await patch(admin, ana.id, { disabled: true }));
    expectCode(await register(), 403, "INVITE_REQUIRED");
    // Aunque la fila no se hubiera revocado, quien la creó ya no puede invitar.
    await db().updateTable("core_household_invite").set({ revokedAt: null }).where("householdId", "=", householdId).execute();
    expectCode(await register(), 403, "INVITE_REQUIRED");
    ok(await patch(admin, ana.id, { disabled: false }));
    expectCode(await register(), 403, "INVITE_REQUIRED");
    expect(await db().selectFrom("core_member").select("userId").where("householdId", "=", householdId).execute()).toEqual([{ userId: ana.id }]);
  });

  // ------------------------------------------------------------------ Administradores

  it("RF-NUC-18 (administradores): conceder y retirar; nadie se desactiva a sí mismo ni deja la instancia sin administrador", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    await onlyAdmins(admin);
    expectCode(await patch(admin, admin.id, { disabled: true }), 409, "CANNOT_DISABLE_SELF");
    expectCode(await patch(admin, admin.id, { isInstanceAdmin: false }), 409, "LAST_ADMIN");

    expect(ok(await patch(admin, ana.id, { isInstanceAdmin: true }))).toMatchObject({ user: { isInstanceAdmin: true } });
    ok(await patch(admin, ana.id, { isInstanceAdmin: true }));
    ok(await call("GET", ADMIN_USERS, undefined, { cookie: ana.cookie }));
    // Una administradora desactivada no cuenta.
    ok(await patch(admin, ana.id, { disabled: true }));
    expectCode(await patch(admin, admin.id, { isInstanceAdmin: false }), 409, "LAST_ADMIN");
    ok(await patch(admin, ana.id, { disabled: false }));
    // Ni quien aún no tiene con qué entrar: su enlace puede caducar.
    const { password } = await db().selectFrom("core_account").select("password").where("userId", "=", ana.id).executeTakeFirstOrThrow();
    await db().updateTable("core_account").set({ password: null }).where("userId", "=", ana.id).execute();
    expectCode(await patch(admin, admin.id, { isInstanceAdmin: false }), 409, "LAST_ADMIN");
    await db().updateTable("core_account").set({ password }).where("userId", "=", ana.id).execute();
    // Un vínculo de SSO sin ese SSO configurado tampoco es una forma de entrar.
    const linkId = createId();
    await db().updateTable("core_account").set({ password: null }).where("userId", "=", ana.id).execute();
    await db().insertInto("core_account").values({ id: linkId, userId: ana.id, accountId: "https://retirado.test#ana", providerId: "oidc" }).execute();
    expectCode(await patch(admin, admin.id, { isInstanceAdmin: false }), 409, "LAST_ADMIN");
    await db().deleteFrom("core_account").where("id", "=", linkId).execute();
    await db().updateTable("core_account").set({ password }).where("userId", "=", ana.id).execute();
    // Con otra activa, sí puede dejarlo, y pierde el acceso en la siguiente petición.
    ok(await patch(admin, admin.id, { isInstanceAdmin: false }));
    expect((await call("GET", ADMIN_USERS, undefined, { cookie: admin.cookie })).status).toBe(404);
    expect(await activeAdmins()).toEqual([ana.id]);
    expect(await kindsOf(ana.id)).toEqual(["admin.adminGranted", "admin.userDisabled", "admin.userEnabled"]);
    expect(await kindsOf(admin.id)).toEqual(["admin.adminRevoked"]);

    const again = { ...ana, cookie: await openSession(ana.email) };
    for (const body of [{}, { disabled: true, isInstanceAdmin: true }, { removeTwoFactor: false }]) expect((await patch(again, admin.id, body)).status).toBe(400);
    ok(await confirm(again.cookie));
    const guest = createId();
    await db().insertInto("core_user").values({ id: guest, name: "Invitada", isGuest: true }).execute();
    expect((await patch(again, guest, { isInstanceAdmin: true })).status).toBe(404);
  });

  it("RF-NUC-18 (a la vez): dos administradores que se retiran o desactivan mutuamente dejan siempre uno", async () => {
    for (const change of [{ isInstanceAdmin: false }, { disabled: true }]) {
      for (let round = 0; round < 4; round += 1) {
        const [ana, berta] = [await createAdmin("Ana"), await createAdmin("Berta")];
        await onlyAdmins(ana, berta);
        const replies = await Promise.all([patch(ana, berta.id, change), patch(berta, ana.id, change)]);
        expect(replies.map(({ status }) => status).sort()).toEqual([200, 404]);
        expect(await activeAdmins()).toHaveLength(1);
        // Y las dos dejándolo a la vez.
        const [carla, dora] = [await createAdmin("Carla"), await createAdmin("Dora")];
        await onlyAdmins(carla, dora);
        const leaving = await Promise.all([patch(carla, carla.id, { isInstanceAdmin: false }), patch(dora, dora.id, { isInstanceAdmin: false })]);
        expect(leaving.map(({ status }) => status).sort()).toEqual([200, 409]);
        expect(await activeAdmins()).toHaveLength(1);
      }
    }
  });

  it("RF-NUC-18 (a la vez, entre réplicas): el cambio espera al que está en marcha en otro proceso y vuelve a comprobar quién lo pide", async () => {
    const [ana, berta] = [await createAdmin("Ana"), await createAdmin("Berta")];
    await onlyAdmins(ana, berta);
    let pending: Promise<Reply> | undefined;
    let finished = false;
    await db()
      .transaction()
      .execute(async (trx) => {
        await lockInstanceAdmins(trx, ana.id);
        await trx.updateTable("core_user").set({ isInstanceAdmin: false }).where("id", "=", berta.id).execute();
        pending = patch(berta, ana.id, { isInstanceAdmin: false }).finally(() => (finished = true));
        await new Promise((resolve) => setTimeout(resolve, 400));
        expect(finished).toBe(false);
      });
    expect((await (pending as Promise<Reply>)).status).toBe(404);
    expect(await activeAdmins()).toEqual([ana.id]);
  });

  // ------------------------------------------------------------------ Segundo factor y dispositivos

  it("RF-NUC-15, RF-NUC-18 (quitar el segundo factor): cierra las sesiones, se entra solo con la contraseña y la persona recibe el aviso; repetirlo no hace nada", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    await enableTwoFactor(ana);
    expect(ok(await patch(admin, ana.id, { removeTwoFactor: true }))).toMatchObject({ user: { twoFactorEnabled: false }, revoked: { sessions: 1, devices: 0, apiKeys: 0 } });
    expect((await me({ cookie: ana.cookie })).status).toBe(401);
    expect((await me({ cookie: await openSession(ana.email) })).status).toBe(200);
    ok(await patch(admin, ana.id, { removeTwoFactor: true }));
    expect(await kindsOf(ana.id)).toEqual(["admin.twoFactorRemoved"]);
    expect(await noticesOf(ana)).toEqual(["core.account.adminTwoFactorRemoved"]);
    expect((await patch(admin, "no-existe", { removeTwoFactor: true })).status).toBe(404);
  });

  it("RF-NUC-18, RF-NUC-156 (dispositivos ajenos): se listan sin IP ni tokens y se desvinculan con aviso; el de otra cuenta es 404", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const berta = await createUser("Berta");
    const device = await pair(ana);
    const path = (user: User) => `${ADMIN_USERS}/${user.id}/devices`;
    const remove = (user: User) => call("DELETE", `${path(user)}/${device.deviceId}`, undefined, { cookie: admin.cookie });
    const listed = ok(await call("GET", path(ana), undefined, { cookie: admin.cookie })) as { items: Json[] };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ id: device.deviceId, name: "Pixel", platform: "ANDROID" });
    expect(Object.keys(listed.items[0] ?? {}).sort()).toEqual(["appVersion", "createdAt", "id", "lastSeenAt", "name", "platform"]);

    expect((await remove(berta)).status).toBe(404);
    expect((await me({ bearer: device.accessToken })).status).toBe(200);
    ok(await remove(ana));
    expectCode(await me({ bearer: device.accessToken }), 401, "DEVICE_REVOKED");
    expect(ok(await call("GET", path(ana), undefined, { cookie: admin.cookie }))["items"]).toEqual([]);
    ok(await remove(ana));
    expect(await adminEvents(ana.id)).toMatchObject([{ kind: "admin.deviceRevoked", deviceId: device.deviceId, detail: { byUserId: admin.id } }]);
    expect(await noticesOf(ana)).toEqual(["core.account.adminDeviceRevoked"]);
    const inbox = ok(await call("GET", `/api/v1/households/${ana.householdId}/notifications`, undefined, { cookie: ana.cookie })) as { items: Json[] };
    expect(String(inbox.items[0]?.["body"])).toContain("«Pixel»");
    expect((await call("GET", `${ADMIN_USERS}/no-existe/devices`, undefined, { cookie: admin.cookie })).status).toBe(404);
  });

  it("RF-NUC-18 (sin conexiones libres): ninguna acción pide una segunda conexión con la cuenta bloqueada", async () => {
    const admin = await createAdmin();
    const ana = await createUser("Ana");
    const device = await pair(ana);
    await enableTwoFactor(ana);
    const replies = await withSingleConnection(async () => {
      const done = [await call("DELETE", `${ADMIN_USERS}/${ana.id}/devices/${device.deviceId}`, undefined, { cookie: admin.cookie }), await resetLink(admin, ana.id)];
      for (const body of [{ removeTwoFactor: true }, { isInstanceAdmin: true }, { isInstanceAdmin: false }, { disabled: true }, { disabled: false }]) done.push(await patch(admin, ana.id, body));
      done.push(await call("POST", ADMIN_USERS, { name: "Nueva", email: `sola-${(counter += 1)}@admin.test` }, { cookie: admin.cookie }), await confirm(admin.cookie));
      return done;
    });
    expect(replies.map(({ status }) => status)).toEqual([200, 201, 200, 200, 200, 200, 200, 201, 200]);
    expect(await noticesOf(ana)).toHaveLength(4);
  });

  it("RF-NUC-18 (muchas a la vez): más cambios simultáneos que conexiones no se bloquean entre sí", async () => {
    const admin = await createAdmin();
    const users = await Promise.all(Array.from({ length: 15 }, (_, index) => createUser(`U${index}`)));
    const replies = await Promise.all(users.map((user) => resetLink(admin, user.id)));
    expect(replies.map(({ status }) => status)).toEqual(users.map(() => 201));
  });
});
