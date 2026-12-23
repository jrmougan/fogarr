import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Primeros pasos (RF-NUC-04) contra PostgreSQL REAL. La instalación nace con código (RF-NUC-03):
// el asistente de verdad se completa aquí con él.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const CODE = "codigo-de-instalacion-1234";
const SESSION = "__Secure-fogarr_session";
const INVITE = "invite";
const PAIR = "pairDevice";

type Server = ReturnType<typeof createApp>;
interface User {
  id: string;
  cookie: string;
}

describe.skipIf(!integrationDatabaseAvailable())("primeros pasos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: Server;
  let withoutPairing: Server;
  let ana: User;
  let home = "";
  let personal = "";
  let passwordHash = "";
  let counter = 0;

  async function call(method: string, path: string, body?: unknown, cookie?: string, server: Server = app) {
    counter += 1;
    const response = await server.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        "x-forwarded-for": `10.0.${Math.floor(counter / 250)}.${counter % 250}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: (await response.json()) as Record<string, unknown>, cookies: response.headers.getSetCookie() };
  }
  const sessionOf = (cookies: string[]) => cookies.find((cookie) => cookie.startsWith(`${SESSION}=`))?.split(";")[0] ?? "";
  const signIn = async (email: string) => sessionOf((await call("POST", "/api/auth/sign-in/email", { email, password: PASSWORD })).cookies);

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const steps = async (user: User, householdId: string, server?: Server) => {
    const reply = await call("GET", H(householdId, "/first-steps"), undefined, user.cookie, server);
    expect(reply.status).toBe(200);
    return reply.json;
  };
  const close = (user: User, householdId: string) => call("POST", H(householdId, "/first-steps/close"), {}, user.cookie);
  const flag = async (user: User, householdId: string) => (await call("GET", H(householdId), undefined, user.cookie)).json["firstSteps"];
  const step = (id: string, done: boolean) => ({ id, done });

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${id}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, cookie: await signIn(email) };
  }
  const join = (householdId: string, user: User, role: MemberRole) =>
    integrationDb().insertInto("core_member").values({ id: createId(), householdId, userId: user.id, displayName: "Otra", role }).execute();
  const member = (householdId: string, user: User) =>
    integrationDb().selectFrom("core_member").select(["id", "preferences"]).where("householdId", "=", householdId).where("userId", "=", user.id).executeTakeFirstOrThrow();
  const setPreferences = (householdId: string, user: User, preferences: object) =>
    integrationDb().updateTable("core_member").set({ preferences: JSON.stringify(preferences) }).where("householdId", "=", householdId).where("userId", "=", user.id).execute();
  async function newHousehold(owner: User): Promise<string> {
    const created = await call("POST", "/api/v1/households", { name: "Otra casa", type: "HOME" }, owner.cookie);
    expect(created.status).toBe(201);
    return String(created.json["id"]);
  }
  async function invite(owner: User, householdId: string, role: MemberRole = "MEMBER") {
    const reply = await call("POST", H(householdId, "/invites"), { expiresAt: new Date(Date.now() + 86_400_000).toISOString(), role }, owner.cookie);
    expect(reply.status).toBe(201);
    return { id: String(reply.json["id"]), token: String(reply.json["token"]) };
  }
  async function claim(user: User, token: string) {
    const reply = await call("POST", "/api/v1/invites/claim", { token }, user.cookie);
    expect(reply.status).toBe(200);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_first_steps");
    const env = (extra: Record<string, string> = {}) =>
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_SETUP_TOKEN: CODE,
        ...extra,
      });
    withoutPairing = createApp(await bootstrap(registry, env({ FOGARR_DEVICE_PAIRING: "off" })));
    deps = await bootstrap(registry, env());
    app = createApp(deps);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  it("RF-NUC-03: con el código bueno, el asistente crea la instalación y abre la sesión", async () => {
    const reply = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
      setupToken: CODE,
    });
    expect(reply.status).toBe(201);
    home = String(reply.json["householdId"]);
    personal = String(reply.json["personalHouseholdId"]);
    ana = { id: String(reply.json["userId"]), cookie: sessionOf(reply.cookies) };
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
  });

  it("RF-NUC-04 (sin notificaciones): el asistente abre la tarjeta en el hogar HOME, no en el PERSONAL ni en uno que se crea después", async () => {
    expect(await steps(ana, home)).toEqual({ open: true, steps: [step(INVITE, false), step(PAIR, false)] });
    expect(await flag(ana, home)).toBe(true);
    // El hogar personal no admite invitaciones: el paso no existe.
    expect(await steps(ana, personal)).toEqual({ open: false, steps: [step(PAIR, false)] });
    expect(await flag(ana, personal)).toBe(false);
    const later = await newHousehold(ana);
    expect(await steps(ana, later)).toMatchObject({ open: false });
    expect((await member(later, ana)).preferences).toBeNull();
  });

  it("RF-NUC-04 (sin notificaciones): «invitar» se marca con un enlace sin revocar, aunque caduque, o con otra persona con cuenta", async () => {
    const house = await newHousehold(ana);
    const done = async () => ((await steps(ana, house))["steps"] as unknown[])[0];
    expect(await done()).toEqual(step(INVITE, false));
    // Un miembro sin cuenta no es haber invitado a nadie.
    expect((await call("POST", H(house, "/members"), { displayName: "Abuela" }, ana.cookie)).status).toBe(201);
    expect(await done()).toEqual(step(INVITE, false));
    const { id } = await invite(ana, house);
    expect(await done()).toEqual(step(INVITE, true));
    await integrationDb().updateTable("core_household_invite").set({ expiresAt: new Date(Date.now() - 1000) }).where("id", "=", id).execute();
    expect(await done()).toEqual(step(INVITE, true));
    expect((await call("DELETE", H(house, `/invites/${id}`), undefined, ana.cookie)).status).toBe(200);
    expect(await done()).toEqual(step(INVITE, false));
    await join(house, await createUser("Berta"), "MEMBER");
    expect(await done()).toEqual(step(INVITE, true));
  });

  it("RF-NUC-04 (sin notificaciones): emparejar se marca con un dispositivo MÍO sin desvincular, y con FOGARR_DEVICE_PAIRING=off no existe", async () => {
    const user = await createUser("Móvil");
    const other = await createUser("Sin móvil");
    const house = await newHousehold(user);
    await join(house, other, "MEMBER");
    const deviceId = createId();
    await integrationDb().insertInto("core_device").values({
      id: deviceId, userId: user.id, name: "Móvil", platform: "ANDROID", appVersion: "1.0.0", apiRevision: 43,
      accessTokenHash: `a-${deviceId}`, refreshTokenHash: `r-${deviceId}`, accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    }).execute();
    expect(await steps(user, house)).toMatchObject({ steps: [step(INVITE, true), step(PAIR, true)] });
    expect(await steps(other, house)).toMatchObject({ steps: [step(PAIR, false)] });
    await integrationDb().updateTable("core_device").set({ revokedAt: new Date(), revokedReason: "USER" }).where("id", "=", deviceId).execute();
    expect(await steps(user, house)).toMatchObject({ steps: [step(INVITE, true), step(PAIR, false)] });
    expect(await steps(user, house, withoutPairing)).toMatchObject({ steps: [step(INVITE, true)] });
  });

  it("RF-NUC-04 (sin notificaciones): «invitar» solo sale a quien puede invitar", async () => {
    const house = await newHousehold(ana);
    for (const [role, expected] of [["ADMIN", [INVITE, PAIR]], ["MEMBER", [PAIR]], ["LIMITED", [PAIR]]] as const) {
      const user = await createUser(role);
      await join(house, user, role);
      expect(((await steps(user, house))["steps"] as Array<{ id: string }>).map((item) => item.id), role).toEqual(expected);
      expect((await close(user, house)).status, role).toBe(200);
    }
  });

  it("RF-NUC-04 (sin notificaciones): unirse con una invitación, por canje o por registro, abre la tarjeta; el hogar personal de quien se registra, no", async () => {
    const claimed = await createUser("Canje");
    await claim(claimed, (await invite(ana, home)).token);
    expect(await steps(claimed, home)).toEqual({ open: true, steps: [step(PAIR, false)] });

    const { token } = await invite(ana, home, "ADMIN");
    expect((await call("POST", "/api/v1/register", { name: "Registro", email: "registro@fogarr.test", password: PASSWORD, inviteToken: token })).json).toEqual({ accepted: true });
    const row = await integrationDb().selectFrom("core_user").select("id").where("email", "=", "registro@fogarr.test").executeTakeFirstOrThrow();
    const registered = { id: row.id, cookie: await signIn("registro@fogarr.test") };
    expect(await steps(registered, home)).toEqual({ open: true, steps: [step(INVITE, true), step(PAIR, false)] });
    const own = await integrationDb().selectFrom("core_member").select("preferences").where("userId", "=", row.id).where("householdId", "!=", home).execute();
    expect(own).toEqual([{ preferences: null }]);
  });

  it("RF-NUC-04 (sin notificaciones): cerrarla solo afecta a mi miembro, conserva mis demás preferencias, se puede repetir y no deja actividad", async () => {
    const house = await newHousehold(ana);
    const user = await createUser("Cierra");
    const other = await createUser("Sigue");
    await claim(user, (await invite(ana, house)).token);
    await claim(other, (await invite(ana, house)).token);
    await setPreferences(house, user, { widgets: ["a", "b"], firstSteps: "open" });
    const activity = async () => (await integrationDb().selectFrom("core_activity").select("id").where("householdId", "=", house).execute()).length;
    const before = await activity();

    const closed = await close(user, house);
    expect(closed.status).toBe(200);
    expect(closed.json).toEqual({ open: false, steps: [step(PAIR, false)] });
    expect(await steps(user, house)).toEqual(closed.json);
    expect((await close(user, house)).json).toEqual(closed.json);
    expect(await flag(user, house)).toBe(false);
    expect((await member(house, user)).preferences).toEqual({ widgets: ["a", "b"], firstSteps: "closed" });
    expect(await flag(other, house)).toBe(true);
    expect((await member(house, other)).preferences).toEqual({ firstSteps: "open" });
    expect(await activity()).toBe(before);
  });

  it("RF-NUC-04 (sin notificaciones): quien vuelve tras cerrarla no la ve de nuevo; quien nunca la tuvo, sí, sin perder sus preferencias", async () => {
    const house = await newHousehold(ana);
    const leaveAndReturn = async (user: User) => {
      const { id } = await member(house, user);
      expect((await call("DELETE", H(house, `/members/${id}`), undefined, user.cookie)).status).toBe(200);
      await claim(user, (await invite(ana, house)).token);
    };
    const closer = await createUser("Cerró");
    await claim(closer, (await invite(ana, house)).token);
    await close(closer, house);
    await leaveAndReturn(closer);
    expect(await steps(closer, house)).toMatchObject({ open: false });

    const veteran = await createUser("Veterana");
    await join(house, veteran, "MEMBER");
    await setPreferences(house, veteran, { widgets: ["a"] });
    expect(await flag(veteran, house)).toBe(false);
    await leaveAndReturn(veteran);
    expect((await member(house, veteran)).preferences).toEqual({ widgets: ["a"], firstSteps: "open" });
  });

  it("RF-NUC-04 (sin notificaciones): en un hogar ajeno, 404 al leer y al cerrar; sin sesión, 401", async () => {
    const outsider = await createUser("Ajena");
    expect((await call("GET", H(home, "/first-steps"), undefined, outsider.cookie)).status).toBe(404);
    expect((await close(outsider, home)).status).toBe(404);
    expect((await call("GET", H(home, "/first-steps"))).status).toBe(401);
    expect(await flag(ana, home)).toBe(true);
  });

  it("RF-NUC-04 (sin notificaciones): con el hogar archivado también se cierra; invitar no sale, porque no se puede", async () => {
    expect((await call("POST", H(home, "/status"), { status: "ARCHIVED" }, ana.cookie)).json).toMatchObject({ status: "ARCHIVED", firstSteps: true });
    expect(await steps(ana, home)).toEqual({ open: true, steps: [step(PAIR, false)] });
    const closed = await close(ana, home);
    expect(closed.status).toBe(200);
    expect(closed.json).toEqual({ open: false, steps: [step(PAIR, false)] });
  });
});
