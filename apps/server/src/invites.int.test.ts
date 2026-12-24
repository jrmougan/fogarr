import { createHash } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Invitaciones y registro de extremo a extremo contra PostgreSQL REAL: el arranque de verdad
// (`bootstrap` + `createApp`, con Better Auth) en memoria, sobre una base de datos recién
// creada. Una invitación es una credencial: esta batería demuestra, una por una, las
// propiedades de seguridad del cambio `docs/cambios/2026-12-09-invitaciones-y-registro.md`.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const DAY = 24 * 60 * 60 * 1000;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
  setCookies: string[];
}

type Server = ReturnType<typeof createApp>;

interface CallOptions {
  cookie?: string;
  ip?: string;
  origin?: string | null;
  headers?: Record<string, string>;
  server?: Server;
}

describe.skipIf(!integrationDatabaseAvailable())("invitaciones y registro (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: Server;
  /** El mismo servidor con otra política de registro o con un tope de miembros pequeño. */
  let closed: Server;
  let open: Server;
  let small: Server;
  let ipCounter = 0;
  /** Una IP distinta por llamada, para que una prueba no gaste el cupo de otra. */
  const freshIp = () => {
    ipCounter += 1;
    return `10.${Math.floor(ipCounter / 62500) % 250}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
  };

  const env = (extra: Record<string, string> = {}) =>
    loadEnv({
      DATABASE_URL: database.url,
      FOGARR_URL: ORIGIN,
      FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
      FOGARR_WORKER: "off",
      FOGARR_TRUST_PROXY: "true",
      ...extra,
    });

  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), ...options.headers };
    if (options.origin !== null) headers["origin"] = options.origin ?? ORIGIN;
    if (body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await (options.server ?? app).request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers, setCookies: response.headers.getSetCookie() };
  }

  interface User {
    id: string;
    name: string;
    email: string;
    cookie: string;
    get(path: string, options?: CallOptions): Promise<Reply>;
    send(method: string, path: string, body?: unknown, options?: CallOptions): Promise<Reply>;
  }

  async function openSession(email: string, password = PASSWORD): Promise<string> {
    const response = await call("POST", "/api/auth/sign-in/email", { email, password });
    expect(response.status, `inicio de sesión de ${email}`).toBe(200);
    const cookie = response.setCookies.find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }

  const userOf = (id: string, name: string, email: string, cookie: string): User => ({
    id,
    name,
    email,
    cookie,
    get: (path, options = {}) => call("GET", path, undefined, { cookie, ...options }),
    send: (method, path, body = {}, options = {}) => call(method, path, body, { cookie, ...options }),
  });

  let passwordHash = "";
  let userCounter = 0;
  /** Usuario con cuenta y sesión creado a mano (como los que dejará la migración de killbill). */
  async function createUser(name: string): Promise<User> {
    const id = createId();
    userCounter += 1;
    const email = `${name.toLowerCase()}-${userCounter}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb()
      .insertInto("core_account")
      .values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash })
      .execute();
    return userOf(id, name, email, await openSession(email));
  }

  /** Mete a un usuario en un hogar directamente en la base de datos. */
  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const inDays = (count: number) => new Date(Date.now() + count * DAY).toISOString();
  const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

  interface Created {
    id: string;
    token: string;
  }
  async function invite(user: User, householdId: string, body: Record<string, unknown> = {}): Promise<Created> {
    const reply = await user.send("POST", H(householdId, "/invites"), { expiresAt: inDays(7), ...body });
    expect(reply.status, reply.text).toBe(201);
    return { id: String(reply.json?.["id"]), token: String(reply.json?.["token"]) };
  }
  const inviteRow = (id: string) =>
    integrationDb().selectFrom("core_household_invite").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const setInvite = (id: string, patch: { expiresAt?: Date; usedCount?: number; maxUses?: number; createdAt?: Date }) =>
    integrationDb().updateTable("core_household_invite").set(patch).where("id", "=", id).execute();
  const membersOf = (householdId: string) =>
    integrationDb().selectFrom("core_member").select(["id", "userId", "displayName", "role", "status", "joinedAt", "leftAt"]).where("householdId", "=", householdId).orderBy("joinedAt").orderBy("id").execute();
  const membershipsOf = (householdId: string, userId: string) =>
    integrationDb().selectFrom("core_member").select(["id", "role", "status", "displayName", "joinedAt"]).where("householdId", "=", householdId).where("userId", "=", userId).execute();
  const userCount = async () => Number((await integrationDb().selectFrom("core_user").select(sql<number>`count(*)::int`.as("count")).executeTakeFirstOrThrow()).count);
  const userByEmail = (email: string) => integrationDb().selectFrom("core_user").selectAll().where("email", "=", email).executeTakeFirst();

  const preview = (token: string, options: CallOptions = {}) => call("POST", "/api/v1/invites/preview", { token }, options);
  const claim = (user: User, token: string, options: CallOptions = {}) => user.send("POST", "/api/v1/invites/claim", { token }, options);
  const register = (body: Record<string, unknown>, options: CallOptions = {}) => call("POST", "/api/v1/register", body, options);
  const newHousehold = async (owner: User, name: string, type: "HOME" | "GROUP" = "HOME"): Promise<string> => {
    const created = await owner.send("POST", "/api/v1/households", { name, type });
    expect(created.status).toBe(201);
    return String(created.json?.["id"]);
  };

  // Ana: administradora de la instancia y OWNER de «Casa A». Dani: ADMIN. Carlos: MEMBER.
  // Eva: LIMITED. Berta: OWNER de «Casa B», ajena a Casa A.
  let ana: User;
  let berta: User;
  let carlos: User;
  let dani: User;
  let eva: User;
  let casaA = "";
  let casaB = "";
  let personalA = "";
  let anaMember = "";

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_invites");
    deps = await bootstrap(registry, env());
    app = createApp(deps);
    closed = createApp(await bootstrap(registry, env({ FOGARR_REGISTRATION: "closed" })));
    open = createApp(await bootstrap(registry, env({ FOGARR_REGISTRATION: "open" })));
    small = createApp(await bootstrap(registry, env({ FOGARR_MAX_MEMBERS: "3" })));

    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    });
    expect(setup.status).toBe(201);
    casaA = String(setup.json?.["householdId"]);
    personalA = String(setup.json?.["personalHouseholdId"]);
    ana = userOf(String(setup.json?.["userId"]), "Ana", "ana@fogarr.test", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";

    [berta, carlos, dani, eva] = (await Promise.all(["Berta", "Carlos", "Dani", "Eva"].map(createUser))) as [User, User, User, User];
    anaMember = (await membershipsOf(casaA, ana.id))[0]?.id ?? "";
    await join(casaA, dani, "ADMIN");
    await join(casaA, carlos, "MEMBER");
    await join(casaA, eva, "LIMITED");
    casaB = await newHousehold(berta, "Casa B");
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  // ------------------------------------------------------------------ Crear, listar y revocar

  describe("crear, listar y revocar", () => {
    it("RF-NUC-45 (clase MEMBER): crear devuelve el token una vez; en la base de datos solo quedan su sha256 y sus 8 primeros caracteres", async () => {
      const reply = await ana.send("POST", H(casaA, "/invites"), { expiresAt: inDays(7) });
      expect(reply.status).toBe(201);
      const token = String(reply.json?.["token"]);
      // 32 bytes aleatorios en base64url: 43 caracteres, 256 bits.
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
      // Por defecto: rol MEMBER y un solo uso.
      expect(reply.json).toMatchObject({ kind: "MEMBER", role: "MEMBER", maxUses: 1, usedCount: 0, status: "VALID", tokenPrefix: token.slice(0, 8), revokedAt: null });
      expect(reply.json?.["createdBy"]).toEqual({ memberId: anaMember, displayName: "Ana" });
      expect(reply.text).not.toContain(sha256(token));

      const row = await inviteRow(String(reply.json?.["id"]));
      expect(row).toMatchObject({ householdId: casaA, tokenHash: sha256(token), tokenPrefix: token.slice(0, 8), kind: "MEMBER", role: "MEMBER", claimMemberId: null, sentToEmail: null, createdByMemberId: anaMember });
      // El token en claro no está en NINGUNA columna de la tabla, ni en las claves del límite de peticiones.
      const dump = await integrationDb().selectFrom("core_household_invite").selectAll().execute();
      expect(dump.length).toBeGreaterThan(0);
      for (const line of dump) expect(JSON.stringify(line)).not.toContain(token);
      const keys = await integrationDb().selectFrom("core_rate_limit").select("key").execute();
      for (const { key } of keys) expect(key).not.toContain(token);
    });

    it("RF-NUC-45 (clase MEMBER): dos invitaciones nunca comparten token", async () => {
      const tokens = await Promise.all(Array.from({ length: 20 }, () => invite(ana, casaA)));
      expect(new Set(tokens.map((item) => item.token)).size).toBe(20);
    });

    it("RF-NUC-45 (clase MEMBER): la caducidad es obligatoria, futura y a 30 días como mucho; los usos, de 1 a 50; el rol, MEMBER, LIMITED o ADMIN", async () => {
      const before = (await ana.get(H(casaA, "/invites"))).json?.["items"] as unknown[];
      const invalid: Array<[string, Record<string, unknown>, number]> = [
        ["sin caducidad", {}, 400],
        ["caducidad pasada", { expiresAt: inDays(-1) }, 422],
        ["caducidad a 31 días", { expiresAt: inDays(31) }, 422],
        ["caducidad que no es un instante", { expiresAt: "mañana" }, 400],
        ["cero usos", { expiresAt: inDays(7), maxUses: 0 }, 400],
        ["51 usos", { expiresAt: inDays(7), maxUses: 51 }, 400],
        ["rol OWNER", { expiresAt: inDays(7), role: "OWNER" }, 400],
        ["rol GUEST", { expiresAt: inDays(7), role: "GUEST" }, 400],
        ["rol inventado", { expiresAt: inDays(7), role: "ROOT" }, 400],
      ];
      for (const [name, body, status] of invalid) expect((await ana.send("POST", H(casaA, "/invites"), body)).status, name).toBe(status);
      expect((await ana.get(H(casaA, "/invites"))).json?.["items"]).toHaveLength(before.length);

      const full = await ana.send("POST", H(casaA, "/invites"), { expiresAt: inDays(30), maxUses: 50, role: "LIMITED" });
      expect(full.status).toBe(201);
      expect(full.json).toMatchObject({ role: "LIMITED", maxUses: 50 });
    });

    it("RF-NUC-45 (clase MEMBER): un OWNER invita con rol ADMIN; un ADMIN, solo con MEMBER o LIMITED; MEMBER y LIMITED no invitan, ni listan, ni revocan", async () => {
      const asAdmin = await invite(ana, casaA, { role: "ADMIN" });
      expect((await dani.send("POST", H(casaA, "/invites"), { expiresAt: inDays(7), role: "ADMIN" })).status).toBe(403);
      for (const role of ["MEMBER", "LIMITED"]) expect((await dani.send("POST", H(casaA, "/invites"), { expiresAt: inDays(7), role })).status, role).toBe(201);
      for (const user of [carlos, eva]) {
        const replies = [
          await user.send("POST", H(casaA, "/invites"), { expiresAt: inDays(7) }),
          await user.get(H(casaA, "/invites")),
          await user.send("DELETE", H(casaA, `/invites/${asAdmin.id}`)),
        ];
        for (const reply of replies) {
          expect(reply.status, user.name).toBe(403);
          expect(reply.json).toMatchObject({ code: "FORBIDDEN" });
          expect(reply.text).not.toContain(asAdmin.token.slice(0, 8));
        }
      }
      expect((await inviteRow(asAdmin.id)).revokedAt).toBeNull();
    });

    it("RF-NUC-20 (reglas del hogar personal), RF-NUC-45 (clase MEMBER): el hogar personal no admite invitaciones (409 POLICY_NOT_ALLOWED)", async () => {
      const reply = await ana.send("POST", H(personalA, "/invites"), { expiresAt: inDays(7) });
      expect(reply.status).toBe(409);
      expect(reply.json).toMatchObject({ code: "POLICY_NOT_ALLOWED" });
      expect(await integrationDb().selectFrom("core_household_invite").select("id").where("householdId", "=", personalA).execute()).toEqual([]);
    });

    it("RF-NUC-45 (clase MEMBER): la base de datos rechaza una invitación que conceda OWNER, o GUEST sin ser de clase GUEST", async () => {
      const row = (role: MemberRole, kind: "MEMBER" | "GUEST") =>
        integrationDb()
          .insertInto("core_household_invite")
          .values({ id: createId(), householdId: casaA, tokenHash: sha256(createId()), tokenPrefix: "x", kind, role, expiresAt: new Date(Date.now() + DAY) })
          .execute();
      await expect(row("OWNER", "MEMBER")).rejects.toThrow(/core_household_invite_role_check/);
      await expect(row("OWNER", "GUEST")).rejects.toThrow(/core_household_invite_role_check/);
      await expect(row("GUEST", "MEMBER")).rejects.toThrow(/core_household_invite_role_check/);
      await expect(row("MEMBER", "GUEST")).rejects.toThrow(/core_household_invite_role_check/);
    });

    it("RF-NUC-46: la lista muestra prefijo, clase, rol, usos, caducidad, estado y creador, de la más reciente a la más antigua, y nunca el token ni su hash", async () => {
      const home = await newHousehold(ana, "Lista");
      const valid = await invite(ana, home, { role: "LIMITED", maxUses: 3 });
      const revoked = await invite(ana, home);
      const expired = await invite(ana, home);
      const exhausted = await invite(ana, home);
      expect((await ana.send("DELETE", H(home, `/invites/${revoked.id}`))).status).toBe(200);
      await setInvite(expired.id, { expiresAt: new Date(Date.now() - 1000) });
      await setInvite(exhausted.id, { usedCount: 1 });

      const list = await ana.get(H(home, "/invites"));
      expect(list.status).toBe(200);
      const items = list.json?.["items"] as Array<Record<string, unknown>>;
      expect(items.map((item) => item["id"])).toEqual([exhausted.id, expired.id, revoked.id, valid.id]);
      expect(items.map((item) => item["status"])).toEqual(["EXHAUSTED", "EXPIRED", "REVOKED", "VALID"]);
      expect(items[3]).toMatchObject({ tokenPrefix: valid.token.slice(0, 8), kind: "MEMBER", role: "LIMITED", maxUses: 3, usedCount: 0 });
      expect(Object.keys(items[3] ?? {}).sort()).toEqual(["claimMember", "createdAt", "createdBy", "expiresAt", "id", "kind", "maxUses", "revokedAt", "role", "sentToEmail", "status", "tokenPrefix", "usedCount"]);
      for (const created of [valid, revoked, expired, exhausted]) {
        expect(list.text).not.toContain(created.token);
        expect(list.text).not.toContain(sha256(created.token));
      }
    });

    it("RF-NUC-46: revocar es inmediato: el enlace deja de servir en la siguiente petición, y revocar dos veces no cambia nada", async () => {
      const target = await invite(ana, casaA);
      expect((await preview(target.token)).json).toEqual({ status: "valid" });
      const revoked = await dani.send("DELETE", H(casaA, `/invites/${target.id}`));
      expect(revoked.status).toBe(200);
      expect(revoked.json).toMatchObject({ id: target.id, status: "REVOKED" });
      expect(revoked.text).not.toContain(target.token);
      const { revokedAt } = await inviteRow(target.id);
      expect(revokedAt).toBeInstanceOf(Date);

      expect((await preview(target.token)).json).toEqual({ status: "revoked" });
      const outsider = await createUser("Revocado");
      const attempt = await claim(outsider, target.token);
      expect(attempt.status).toBe(409);
      expect(attempt.json).toMatchObject({ code: "INVITE_REVOKED" });
      expect(await membershipsOf(casaA, outsider.id)).toEqual([]);

      const again = await ana.send("DELETE", H(casaA, `/invites/${target.id}`));
      expect(again.status).toBe(200);
      expect((await inviteRow(target.id)).revokedAt).toEqual(revokedAt);
    });

    it("RF-NUC-46: un ADMIN no revoca una invitación que concede ADMIN, y nadie toca las de otro hogar (404, idéntico al de una inexistente)", async () => {
      const asAdmin = await invite(ana, casaA, { role: "ADMIN" });
      expect((await dani.send("DELETE", H(casaA, `/invites/${asAdmin.id}`))).status).toBe(403);
      expect((await inviteRow(asAdmin.id)).revokedAt).toBeNull();

      // Berta es OWNER de Casa B: con SU hogar en la ruta, la invitación de Casa A no existe.
      const foreign = await berta.send("DELETE", H(casaB, `/invites/${asAdmin.id}`));
      const missing = await berta.send("DELETE", H(casaB, `/invites/${createId()}`));
      expect(foreign.status).toBe(404);
      expect(foreign.text).toBe(missing.text);
      // Y con el hogar ajeno en la ruta, el hogar no existe para ella.
      expect((await berta.send("DELETE", H(casaA, `/invites/${asAdmin.id}`))).status).toBe(404);
      expect((await berta.get(H(casaA, "/invites"))).status).toBe(404);
      expect((await berta.send("POST", H(casaA, "/invites"), { expiresAt: inDays(7) })).status).toBe(404);
      expect((await inviteRow(asAdmin.id)).revokedAt).toBeNull();
      expect((await berta.get(H(casaB, "/invites"))).json?.["items"]).toEqual([]);
    });

    it("RF-NUC-46, RF-NUC-25 (invitaciones en ARCHIVED): con el hogar archivado se listan y se revocan, pero no se crean ni se canjean", async () => {
      const home = await newHousehold(ana, "Archivable");
      const first = await invite(ana, home);
      const second = await invite(ana, home);
      const admin = await createUser("Adminarchivo");
      await join(home, admin, "ADMIN");
      const member = await createUser("Miembroarchivo");
      await join(home, member, "MEMBER");
      expect((await ana.send("POST", H(home, "/status"), { status: "ARCHIVED" })).status).toBe(200);

      const created = await ana.send("POST", H(home, "/invites"), { expiresAt: inDays(7) });
      expect(created.status).toBe(409);
      expect(created.json).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE" });
      const list = await admin.get(H(home, "/invites"));
      expect(list.status).toBe(200);
      expect(list.json?.["items"]).toHaveLength(2);
      // Quien no tendría el permiso con el hogar activo recibe 403, no la lista.
      expect((await member.get(H(home, "/invites"))).status).toBe(403);
      expect((await member.send("DELETE", H(home, `/invites/${first.id}`))).status).toBe(403);

      // El enlace, que por sí mismo valdría, no sirve: el hogar no admite miembros.
      expect((await preview(first.token)).json).toEqual({ status: "closed" });
      const outsider = await createUser("Tarde");
      const attempt = await claim(outsider, first.token);
      expect(attempt.status).toBe(409);
      expect(attempt.json).toMatchObject({ code: "INVITE_CLOSED" });
      expect((await inviteRow(first.id)).usedCount).toBe(0);

      const revoked = await admin.send("DELETE", H(home, `/invites/${first.id}`));
      expect(revoked.status).toBe(200);
      expect(revoked.json).toMatchObject({ status: "REVOKED" });
      // Al reabrir, la revocada sigue revocada y la otra vuelve a servir.
      expect((await ana.send("POST", H(home, "/status"), { status: "ACTIVE" })).status).toBe(200);
      expect((await preview(first.token)).json).toEqual({ status: "revoked" });
      expect((await preview(second.token)).json).toEqual({ status: "valid" });
      // Los permisos efectivos de un hogar archivado no cambian por esta excepción.
      await ana.send("POST", H(home, "/status"), { status: "ARCHIVED" });
      expect((await ana.get(H(home))).json?.["permissions"]).not.toContain("core.member.invite");
    });
  });

  // ------------------------------------------------------------------ Vista previa

  describe("vista previa pública", () => {
    it("RF-NUC-47 (vista previa): sin sesión solo se devuelve el estado del enlace: ni el nombre del hogar, ni quién invita, ni el rol", async () => {
      const target = await invite(ana, casaA, { role: "LIMITED" });
      const anonymous = await preview(target.token);
      expect(anonymous.status).toBe(200);
      expect(anonymous.json).toEqual({ status: "valid" });
      for (const secret of ["Casa A", casaA, "Ana", "LIMITED", "HOME", anaMember, target.id]) expect(anonymous.text, secret).not.toContain(secret);
      // Las respuestas no se dejan en el `Referer` de otro origen (el token va en la URL de la página).
      expect(anonymous.headers.get("referrer-policy")).toBe("same-origin");
    });

    it("RF-NUC-47 (vista previa): con sesión y el enlace válido muestra nombre y tipo del hogar, quién invita y el rol, sin consumir usos ni unir a nadie", async () => {
      const target = await invite(dani, casaA, { role: "LIMITED" });
      const visitor = await createUser("Visitante");
      for (let round = 0; round < 3; round += 1) {
        const reply = await preview(target.token, { cookie: visitor.cookie });
        expect(reply.status).toBe(200);
        expect(reply.json).toEqual({ status: "valid", kind: "MEMBER", household: { name: "Casa A", type: "HOME" }, invitedBy: "Dani", role: "LIMITED", alreadyMember: false });
      }
      expect((await inviteRow(target.id)).usedCount).toBe(0);
      expect(await membershipsOf(casaA, visitor.id)).toEqual([]);
      // Quien ya es miembro lo ve, con el hogar al que ir.
      expect((await preview(target.token, { cookie: carlos.cookie })).json).toMatchObject({ status: "valid", alreadyMember: true, householdId: casaA });
    });

    it("RF-NUC-47 (vista previa): un token desconocido responde 404, igual que uno mal formado; nada distingue «no existe» de «no tiene forma de token»", async () => {
      const real = await invite(ana, casaA);
      const unknown = await preview(`${real.token.slice(0, 42)}${real.token.endsWith("A") ? "B" : "A"}`);
      expect(unknown.status).toBe(404);
      expect(unknown.json).toMatchObject({ code: "NOT_FOUND" });
      for (const token of ["corto", "x".repeat(200), `${real.token}=`, real.token.slice(1), sha256(real.token), real.id]) {
        const reply = await preview(token);
        expect(reply.status, token).toBe(404);
        expect(reply.text, token).toBe(unknown.text);
      }
      // Tampoco con sesión, y el canje responde lo mismo.
      expect((await preview(sha256(real.token), { cookie: berta.cookie })).status).toBe(404);
      expect((await claim(berta, sha256(real.token))).status).toBe(404);
      expect((await call("POST", "/api/v1/invites/preview", {})).status).toBe(400);
    });

    it("RF-NUC-47 (orden de los motivos): un enlace que no sirve dice por qué, por orden revocado → caducado → agotado, sin datos del hogar ni siquiera con sesión", async () => {
      const home = await newHousehold(ana, "Motivos");
      const target = await invite(ana, home, { maxUses: 2 });
      const visitor = await createUser("Curioso");
      const expectStatus = async (status: string) => {
        expect((await preview(target.token)).json).toEqual({ status });
        const signedIn = await preview(target.token, { cookie: visitor.cookie });
        expect(signedIn.json).toEqual({ status, alreadyMember: false });
        expect(signedIn.text).not.toContain("Motivos");
      };
      await setInvite(target.id, { usedCount: 2 });
      await expectStatus("exhausted");
      await setInvite(target.id, { expiresAt: new Date(Date.now() - 1000) });
      await expectStatus("expired");
      expect((await ana.send("DELETE", H(home, `/invites/${target.id}`))).status).toBe(200);
      await expectStatus("revoked");
    });

    it("RNF-NUC-02 (límite por IP en la vista previa): la petición 31 desde una IP en 10 minutos recibe 429, exista o no el token", async () => {
      const target = await invite(ana, casaA);
      const ip = freshIp();
      for (let attempt = 1; attempt <= 30; attempt += 1) {
        const reply = await preview(attempt % 2 === 0 ? target.token : "no-existe", { ip });
        expect([200, 404], `intento ${attempt}`).toContain(reply.status);
      }
      const blocked = await preview(target.token, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      // Desde otra IP sigue respondiendo.
      expect((await preview(target.token)).status).toBe(200);
    });

    it("una invitación de clase GUEST (reservada) no existe para la vista previa ni para el canje", async () => {
      const token = "G".repeat(43);
      await integrationDb()
        .insertInto("core_household_invite")
        .values({ id: createId(), householdId: casaA, tokenHash: sha256(token), tokenPrefix: token.slice(0, 8), kind: "GUEST", role: "GUEST", maxUses: 10, expiresAt: new Date(Date.now() + DAY), createdByMemberId: anaMember })
        .execute();
      expect((await preview(token)).status).toBe(404);
      expect((await claim(berta, token)).status).toBe(404);
      expect(await membershipsOf(casaA, berta.id)).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ Canje

  describe("canje", () => {
    it("RF-NUC-48 (canje; sin evento ni aviso): aceptar una invitación da EXACTAMENTE el rol con el que se creó, con el nombre del usuario, y consume un uso", async () => {
      const home = await newHousehold(ana, "Roles");
      for (const role of ["MEMBER", "LIMITED", "ADMIN"] as const) {
        const target = await invite(ana, home, { role });
        const user = await createUser(`Nuevo${role}`);
        const reply = await claim(user, target.token);
        expect(reply.status, role).toBe(200);
        expect(reply.json).toEqual({ householdId: home, alreadyMember: false });
        expect(await membershipsOf(home, user.id)).toMatchObject([{ role, status: "ACTIVE", displayName: user.name }]);
        expect((await inviteRow(target.id)).usedCount).toBe(1);
        // El hogar ya existe para él, con los permisos de su rol y nada más.
        const detail = await user.get(H(home));
        expect(detail.status).toBe(200);
        expect(detail.json).toMatchObject({ member: { role } });
        expect(((detail.json?.["permissions"] ?? []) as string[]).includes("core.member.invite")).toBe(role === "ADMIN");
        expect(detail.json?.["permissions"]).not.toContain("core.household.archive");
      }
      // Ningún canje ha creado un propietario: sigue habiendo uno, quien creó el hogar.
      expect((await membersOf(home)).filter((member) => member.role === "OWNER").map((member) => member.userId)).toEqual([ana.id]);
    });

    it("RF-NUC-48 (canje; sin evento ni aviso): sin sesión no se canjea (401) y con un Bearer cualquiera, tampoco", async () => {
      const target = await invite(ana, casaA);
      const anonymous = await call("POST", "/api/v1/invites/claim", { token: target.token });
      expect(anonymous.status).toBe(401);
      const bearer = await call("POST", "/api/v1/invites/claim", { token: target.token }, { cookie: berta.cookie, headers: { authorization: "Bearer fgr_cualquiera" } });
      expect(bearer.status).toBe(401);
      expect((await inviteRow(target.id)).usedCount).toBe(0);
    });

    it("RF-NUC-48 (canje; sin evento ni aviso): el token es de un solo uso: el segundo usuario recibe 409 INVITE_EXHAUSTED y no entra", async () => {
      const home = await newHousehold(ana, "Un uso");
      const target = await invite(ana, home);
      const [first, second] = [await createUser("Primera"), await createUser("Segundo")];
      expect((await claim(first, target.token)).status).toBe(200);
      const late = await claim(second, target.token);
      expect(late.status).toBe(409);
      expect(late.json).toMatchObject({ code: "INVITE_EXHAUSTED" });
      expect(await membershipsOf(home, second.id)).toEqual([]);
      expect((await second.get(H(home))).status).toBe(404);
      expect((await inviteRow(target.id)).usedCount).toBe(1);
      expect((await preview(target.token)).json).toEqual({ status: "exhausted" });
    });

    it("RF-NUC-48 (canje; sin evento ni aviso): quien ya es miembro activo recibe alreadyMember: true sin consumir uso y sin duplicarse, aunque el enlace esté agotado o revocado", async () => {
      const home = await newHousehold(ana, "Repetido");
      const target = await invite(ana, home, { maxUses: 5 });
      const user = await createUser("Repetidora");
      expect((await claim(user, target.token)).json).toEqual({ householdId: home, alreadyMember: false });
      for (let round = 0; round < 3; round += 1) {
        const again = await claim(user, target.token);
        expect(again.status).toBe(200);
        expect(again.json).toEqual({ householdId: home, alreadyMember: true });
      }
      // Quien creó el hogar tampoco se duplica ni cambia de rol con su propio enlace.
      expect((await claim(ana, target.token)).json).toEqual({ householdId: home, alreadyMember: true });
      expect((await inviteRow(target.id)).usedCount).toBe(1);
      expect(await membershipsOf(home, user.id)).toHaveLength(1);
      expect(await membershipsOf(home, ana.id)).toMatchObject([{ role: "OWNER" }]);

      await setInvite(target.id, { usedCount: 5 });
      expect((await claim(user, target.token)).json).toEqual({ householdId: home, alreadyMember: true });
      await ana.send("DELETE", H(home, `/invites/${target.id}`));
      expect((await claim(user, target.token)).json).toEqual({ householdId: home, alreadyMember: true });
      expect(await membersOf(home)).toHaveLength(2);
    });

    it("RF-NUC-48 (canje; sin evento ni aviso): dos aceptaciones simultáneas del último uso crean un solo miembro; la otra recibe 409 INVITE_EXHAUSTED", async () => {
      const home = await newHousehold(ana, "Carrera");
      for (let round = 0; round < 5; round += 1) {
        const target = await invite(ana, home);
        const rivals = await Promise.all([createUser(`RivalA${round}`), createUser(`RivalB${round}`), createUser(`RivalC${round}`)]);
        const before = (await membersOf(home)).length;
        const replies = await Promise.all(rivals.map((user) => claim(user, target.token)));
        expect(replies.map((reply) => reply.status).sort(), `ronda ${round}`).toEqual([200, 409, 409]);
        for (const reply of replies.filter((item) => item.status === 409)) expect(reply.json).toMatchObject({ code: "INVITE_EXHAUSTED" });
        expect((await membersOf(home)).length).toBe(before + 1);
        expect((await inviteRow(target.id)).usedCount).toBe(1);
      }
    });

    it("RF-NUC-48 (canje; sin evento ni aviso): el mismo usuario canjeando a la vez desde varias pestañas queda una sola vez como miembro y gasta un solo uso", async () => {
      const home = await newHousehold(ana, "Pestañas");
      const target = await invite(ana, home, { maxUses: 10 });
      const user = await createUser("Impaciente");
      const replies = await Promise.all(Array.from({ length: 6 }, () => claim(user, target.token)));
      expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200, 200, 200]);
      expect(replies.filter((reply) => reply.json?.["alreadyMember"] === false)).toHaveLength(1);
      expect(await membershipsOf(home, user.id)).toHaveLength(1);
      expect((await inviteRow(target.id)).usedCount).toBe(1);
    });

    it("RF-NUC-48 (canje; sin evento ni aviso): una invitación caducada no une a nadie (409 INVITE_EXPIRED), tampoco un milisegundo después de caducar", async () => {
      const target = await invite(ana, casaA);
      await setInvite(target.id, { expiresAt: new Date(Date.now() - 1) });
      const user = await createUser("Tardona");
      const reply = await claim(user, target.token);
      expect(reply.status).toBe(409);
      expect(reply.json).toMatchObject({ code: "INVITE_EXPIRED" });
      expect(await membershipsOf(casaA, user.id)).toEqual([]);
      expect((await inviteRow(target.id)).usedCount).toBe(0);
    });

    it("RF-NUC-45 (clase MEMBER), RF-NUC-48 (canje; sin evento ni aviso): una invitación nunca da un rol superior al que tiene HOY quien la creó: si pierde el rol o sale, el enlace cuenta como revocado", async () => {
      const home = await newHousehold(ana, "Degradado");
      const second = await createUser("Segunda");
      const secondMember = await join(home, second, "OWNER");
      const asAdmin = await invite(second, home, { role: "ADMIN" });
      const asMember = await invite(second, home, { role: "MEMBER" });
      expect((await preview(asAdmin.token)).json).toEqual({ status: "valid" });

      // Segunda pasa de OWNER a ADMIN: ya no puede conceder ADMIN, pero sí MEMBER.
      expect((await ana.send("PATCH", H(home, `/members/${secondMember}`), { role: "ADMIN", password: PASSWORD })).status).toBe(200);
      expect((await preview(asAdmin.token)).json).toEqual({ status: "revoked" });
      expect((await preview(asMember.token)).json).toEqual({ status: "valid" });
      const climber = await createUser("Trepa");
      const attempt = await claim(climber, asAdmin.token);
      expect(attempt.status).toBe(409);
      expect(attempt.json).toMatchObject({ code: "INVITE_REVOKED" });
      expect(await membershipsOf(home, climber.id)).toEqual([]);
      const list = (await ana.get(H(home, "/invites"))).json?.["items"] as Array<Record<string, unknown>>;
      expect(list.find((item) => item["id"] === asAdmin.id)).toMatchObject({ status: "REVOKED", revokedAt: null });
      expect(list.find((item) => item["id"] === asMember.id)).toMatchObject({ status: "VALID" });

      // Segunda pasa a MEMBER: ya no puede invitar a nadie.
      expect((await ana.send("PATCH", H(home, `/members/${secondMember}`), { role: "MEMBER" })).status).toBe(200);
      expect((await claim(climber, asMember.token)).json).toMatchObject({ code: "INVITE_REVOKED" });
      // Y si vuelve a ser ADMIN pero sale del hogar, tampoco.
      expect((await ana.send("PATCH", H(home, `/members/${secondMember}`), { role: "ADMIN" })).status).toBe(200);
      expect((await preview(asMember.token)).json).toEqual({ status: "valid" });
      expect((await second.send("DELETE", H(home, `/members/${secondMember}`))).status).toBe(200);
      expect((await claim(climber, asMember.token)).json).toMatchObject({ code: "INVITE_REVOKED" });
      expect(await membershipsOf(home, climber.id)).toEqual([]);
      expect((await inviteRow(asMember.id)).usedCount).toBe(0);
    });

    it("RF-NUC-31, RF-NUC-48 (canje; sin evento ni aviso): no se supera el tope de miembros por invitación: 409 HOUSEHOLD_FULL y el uso no se gasta", async () => {
      const home = await newHousehold(ana, "Tope");
      const guest = await createUser("Dentro");
      await join(home, guest, "MEMBER");
      expect((await ana.send("POST", H(home, "/members"), { displayName: "Niña" }, { server: small })).status).toBe(201);
      // Tres miembros activos (uno sin cuenta) y el tope en 3.
      const target = await invite(ana, home, { maxUses: 5 });
      const extra = await createUser("Sobrante");
      const reply = await claim(extra, target.token, { server: small });
      expect(reply.status).toBe(409);
      expect(reply.json).toMatchObject({ code: "HOUSEHOLD_FULL" });
      expect(await membershipsOf(home, extra.id)).toEqual([]);
      expect((await inviteRow(target.id)).usedCount).toBe(0);
      expect((await membersOf(home)).filter((member) => member.status === "ACTIVE")).toHaveLength(3);
      // Quien ya está dentro no choca con el tope.
      expect((await claim(guest, target.token, { server: small })).json).toEqual({ householdId: home, alreadyMember: true });
    });

    it("RF-NUC-31, RF-NUC-48 (canje; sin evento ni aviso): varios canjes simultáneos en el último hueco, cada uno con SU invitación, dejan entrar a uno, también mezclados con el alta de un miembro sin cuenta", async () => {
      for (let round = 0; round < 6; round += 1) {
        const home = await newHousehold(ana, `Hueco ${round}`);
        const inside = await createUser(`Ya${round}`);
        await join(home, inside, "MEMBER");
        // Invitaciones distintas: lo único que los canjes comparten es el hogar.
        const rivals = await Promise.all(
          ["A", "B", "C"].map(async (suffix) => ({ user: await createUser(`Hueco${suffix}${round}`), target: await invite(ana, home, { maxUses: 10 }) })),
        );
        // Rondas pares: solo canjes entre sí. Impares: además, el alta de un miembro sin cuenta.
        const replies = await Promise.all([
          ...rivals.map(({ user, target }) => claim(user, target.token, { server: small })),
          ...(round % 2 === 1 ? [ana.send("POST", H(home, "/members"), { displayName: "Sin cuenta" }, { server: small })] : []),
        ]);
        expect(replies.filter((reply) => reply.status === 200 || reply.status === 201), `ronda ${round}`).toHaveLength(1);
        for (const reply of replies.filter((item) => item.status !== 200 && item.status !== 201)) {
          expect(reply.status).toBe(409);
          expect(reply.json).toMatchObject({ code: "HOUSEHOLD_FULL" });
        }
        expect((await membersOf(home)).filter((member) => member.status === "ACTIVE")).toHaveLength(3);
        // Quien no cupo no gastó su invitación.
        const used = await Promise.all(rivals.map(async ({ target }) => (await inviteRow(target.id)).usedCount));
        expect(used.reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(1);
      }
    });

    it("RF-NUC-40: quien salió del hogar recupera su MISMA fila de miembro, con el rol de la invitación", async () => {
      const home = await newHousehold(ana, "Reingreso");
      const user = await createUser("Vuelve");
      const first = await invite(ana, home, { role: "ADMIN" });
      expect((await claim(user, first.token)).status).toBe(200);
      const [original] = await membershipsOf(home, user.id);
      expect((await user.send("DELETE", H(home, `/members/${original?.id}`))).json).toMatchObject({ status: "LEFT" });
      expect((await user.get(H(home))).status).toBe(404);

      const second = await invite(ana, home, { role: "LIMITED" });
      expect((await claim(user, second.token)).json).toEqual({ householdId: home, alreadyMember: false });
      const rows = await membershipsOf(home, user.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: original?.id, role: "LIMITED", status: "ACTIVE", joinedAt: original?.joinedAt });
      expect((await membersOf(home)).find((member) => member.id === original?.id)?.leftAt).toBeNull();
      expect((await inviteRow(second.id)).usedCount).toBe(1);
    });

    it("RF-NUC-40: un expulsado no vuelve con un enlace anterior a su expulsión (409 MEMBER_REMOVED); con uno creado después, sí, y a su misma fila", async () => {
      const home = await newHousehold(ana, "Expulsión");
      const user = await createUser("Expulsado");
      const old = await invite(ana, home, { maxUses: 5 });
      expect((await claim(user, old.token)).status).toBe(200);
      const [original] = await membershipsOf(home, user.id);
      expect((await ana.send("DELETE", H(home, `/members/${original?.id}`))).json).toMatchObject({ status: "REMOVED" });

      const attempt = await claim(user, old.token);
      expect(attempt.status).toBe(409);
      expect(attempt.json).toMatchObject({ code: "MEMBER_REMOVED" });
      expect(await membershipsOf(home, user.id)).toMatchObject([{ status: "REMOVED" }]);
      expect((await inviteRow(old.id)).usedCount).toBe(1);
      expect((await user.get(H(home))).status).toBe(404);

      const fresh = await invite(ana, home);
      // La invitación nueva es posterior a la expulsión aunque el reloj no haya avanzado un milisegundo.
      await setInvite(fresh.id, { createdAt: new Date(Date.now() + 1000) });
      expect((await claim(user, fresh.token)).json).toEqual({ householdId: home, alreadyMember: false });
      expect(await membershipsOf(home, user.id)).toMatchObject([{ id: original?.id, status: "ACTIVE", role: "MEMBER" }]);
    });

    it("RF-NUC-48 (límite de canjes): el undécimo canje desde una IP en 10 minutos recibe 429, también con un token válido, y no une a nadie", async () => {
      const home = await newHousehold(ana, "Límite");
      const target = await invite(ana, home);
      const user = await createUser("Insistente");
      const ip = freshIp();
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        expect((await claim(user, "A".repeat(43), { ip })).status, `intento ${attempt}`).toBe(404);
      }
      const blocked = await claim(user, target.token, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      expect(await membershipsOf(home, user.id)).toEqual([]);
      expect((await inviteRow(target.id)).usedCount).toBe(0);
      // Desde otra IP, el mismo usuario sí entra.
      expect((await claim(user, target.token)).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Registro

  describe("registro", () => {
    const account = (name: string, extra: Record<string, unknown> = {}) => ({ name, email: `${name.toLowerCase()}@registro.test`, password: PASSWORD, ...extra });

    it("RF-NUC-10 (política invite): sin una invitación válida no se crea ninguna cuenta: sin token, con uno inexistente, caducado, revocado, agotado o de un hogar archivado, la respuesta es el mismo 403", async () => {
      const home = await newHousehold(ana, "Cerrado al registro");
      const [expired, revoked, exhausted] = [await invite(ana, home), await invite(ana, home), await invite(ana, home)];
      await setInvite(expired.id, { expiresAt: new Date(Date.now() - 1000) });
      await ana.send("DELETE", H(home, `/invites/${revoked.id}`));
      await setInvite(exhausted.id, { usedCount: 1 });
      const archived = await newHousehold(ana, "Archivado al registro");
      const closedInvite = await invite(ana, archived);
      await ana.send("POST", H(archived, "/status"), { status: "ARCHIVED" });

      const before = await userCount();
      const none = await register(account("Nadie"));
      expect(none.status).toBe(403);
      expect(none.json).toMatchObject({ code: "INVITE_REQUIRED" });
      for (const inviteToken of ["Z".repeat(43), "corto", expired.token, revoked.token, exhausted.token, closedInvite.token, sha256(expired.token)]) {
        const reply = await register(account("Nadie", { inviteToken }));
        expect(reply.status, inviteToken).toBe(403);
        // Ni el estado ni el cuerpo dicen por qué no sirve el enlace.
        expect(reply.text, inviteToken).toBe(none.text);
        expect(reply.setCookies).toEqual([]);
      }
      expect(await userCount()).toBe(before);
      expect(await userByEmail("nadie@registro.test")).toBeUndefined();
      // El registro de Better Auth sigue sin existir: no hay otra puerta.
      expect((await call("POST", "/api/auth/sign-up/email", account("Nadie"))).status).toBe(404);
      expect(await userCount()).toBe(before);
      expect((await call("GET", "/api/v1/meta")).json).toMatchObject({ features: { registration: "invite" } });
    });

    it("RF-NUC-10 (política invite), RF-NUC-20 (alta del hogar personal), RF-LIS-06 CA3 (registro): con una invitación válida se crea la cuenta con su hogar PERSONAL y, en el mismo paso, queda unida al hogar que invita con el rol exacto y el uso consumido; sin sesión y sin privilegios", async () => {
      const home = await newHousehold(ana, "Con registro");
      const target = await invite(ana, home, { role: "LIMITED" });
      const reply = await register({ name: "  Gema  ", email: "  Gema@Registro.TEST ", password: PASSWORD, locale: "gl", inviteToken: target.token });
      expect(reply.status).toBe(202);
      expect(reply.json).toEqual({ accepted: true });
      // No abre sesión: no hay ninguna cookie.
      expect(reply.setCookies).toEqual([]);

      const user = await userByEmail("gema@registro.test");
      expect(user).toMatchObject({ name: "Gema", email: "gema@registro.test", locale: "gl", isInstanceAdmin: false, isGuest: false, emailVerified: false, disabledAt: null });
      const accounts = await integrationDb().selectFrom("core_account").select(["providerId", "accountId", "password"]).where("userId", "=", user?.id ?? "").execute();
      expect(accounts).toMatchObject([{ providerId: "credential", accountId: user?.id }]);
      expect(accounts[0]?.password).not.toContain(PASSWORD);
      expect(accounts[0]?.password).not.toBe(passwordHash);

      // Dos hogares: el personal, del que es OWNER, y el que invita, con el rol de la invitación.
      const households = await integrationDb()
        .selectFrom("core_member as m")
        .innerJoin("core_household as h", "h.id", "m.householdId")
        .select(["h.id", "h.name", "h.type", "h.status", "h.locale", "h.createdByUserId", "m.role", "m.status as memberStatus", "m.displayName"])
        .where("m.userId", "=", user?.id ?? "")
        .execute();
      households.sort((a, b) => Number(b.type === "PERSONAL") - Number(a.type === "PERSONAL"));
      expect(households).toMatchObject([
        { name: "Personal", type: "PERSONAL", status: "ACTIVE", locale: "gl", createdByUserId: user?.id, role: "OWNER", memberStatus: "ACTIVE", displayName: "Gema" },
        { id: home, type: "HOME", role: "LIMITED", memberStatus: "ACTIVE", displayName: "Gema" },
      ]);
      const modules = await integrationDb().selectFrom("core_household_module").select("moduleId").where("householdId", "=", households[0]?.id ?? "").where("enabled", "=", true).execute();
      expect(modules.map((row) => row.moduleId).sort()).toEqual(["expenses", "lists"]);
      // RF-LIS-06 CA3: el hogar personal nace con su lista «Compra».
      const lists = await integrationDb().selectFrom("lists_list").select(["name", "type", "visibility"]).where("householdId", "=", households[0]?.id ?? "").execute();
      expect(lists).toEqual([{ name: "Compra", type: "SHOPPING", visibility: "HOUSEHOLD" }]);
      // El uso se ha consumido en el mismo paso.
      expect((await inviteRow(target.id)).usedCount).toBe(1);
      expect((await preview(target.token)).json).toEqual({ status: "exhausted" });

      // Inicia sesión con su contraseña y ya está dentro; canjear después es inocuo.
      const gema = userOf(user?.id ?? "", "Gema", "gema@registro.test", await openSession("gema@registro.test"));
      expect((await gema.get(H(home))).json).toMatchObject({ name: "Con registro", member: { displayName: "Gema", role: "LIMITED" } });
      expect((await claim(gema, target.token)).json).toEqual({ householdId: home, alreadyMember: true });
      expect((await inviteRow(target.id)).usedCount).toBe(1);
      expect(await membershipsOf(home, gema.id)).toHaveLength(1);
      expect((await gema.get("/api/v1/me")).json?.["households"]).toHaveLength(2);
      // El enlace, de un solo uso, no crea una segunda cuenta.
      const before = await userCount();
      const second = await register(account("Otra", { inviteToken: target.token }));
      expect(second.status).toBe(403);
      expect(second.json).toMatchObject({ code: "INVITE_REQUIRED" });
      expect(await userCount()).toBe(before);
      expect(await userByEmail("otra@registro.test")).toBeUndefined();
    });

    it("RF-NUC-10 (política invite), RF-NUC-48 (canje; sin evento ni aviso): dos registros simultáneos con el último uso crean una sola cuenta y un solo miembro; el otro recibe 403 y no deja nada", async () => {
      const home = await newHousehold(ana, "Carrera de registro");
      const personalCount = async () => (await integrationDb().selectFrom("core_household").select("id").where("type", "=", "PERSONAL").execute()).length;
      const personalBefore = await personalCount();
      for (let round = 0; round < 5; round += 1) {
        const target = await invite(ana, home);
        const before = await userCount();
        const membersBefore = (await membersOf(home)).length;
        const emails = ["a", "b", "c"].map((suffix) => `carrera-${round}-${suffix}@registro.test`);
        const replies = await Promise.all(emails.map((email) => register({ name: `Carrera ${round}`, email, password: PASSWORD, inviteToken: target.token })));
        expect(replies.map((reply) => reply.status).sort(), `ronda ${round}`).toEqual([202, 403, 403]);
        for (const reply of replies.filter((item) => item.status === 403)) expect(reply.json).toMatchObject({ code: "INVITE_REQUIRED" });
        expect(await userCount()).toBe(before + 1);
        expect((await membersOf(home)).length).toBe(membersBefore + 1);
        expect((await inviteRow(target.id)).usedCount).toBe(1);
        // Quien perdió no dejó ni usuario, ni cuenta, ni hogar personal.
        const created = (await Promise.all(emails.map(userByEmail))).filter((user) => user !== undefined);
        expect(created).toHaveLength(1);
        expect(await membershipsOf(home, created[0]?.id ?? "")).toMatchObject([{ role: "MEMBER", status: "ACTIVE" }]);
      }
      expect((await personalCount()) - personalBefore).toBe(5);
    });

    it("RF-NUC-10 (política invite), RF-NUC-48 (canje; sin evento ni aviso): un registro y un canje simultáneos del último uso dejan entrar a uno solo", async () => {
      const home = await newHousehold(ana, "Registro contra canje");
      for (let round = 0; round < 4; round += 1) {
        const target = await invite(ana, home);
        const rival = await createUser(`Canjea${round}`);
        const before = await userCount();
        const email = `mixta-${round}@registro.test`;
        const [registered, claimed] = await Promise.all([register({ name: "Mixta", email, password: PASSWORD, inviteToken: target.token }), claim(rival, target.token)]);
        expect([registered.status, claimed.status].sort(), `ronda ${round}`).toEqual(registered.status === 202 ? [202, 409] : [200, 403]);
        expect((await inviteRow(target.id)).usedCount).toBe(1);
        expect(await userCount()).toBe(before + (registered.status === 202 ? 1 : 0));
        expect((await userByEmail(email)) !== undefined).toBe(registered.status === 202);
        expect(await membershipsOf(home, rival.id)).toHaveLength(claimed.status === 200 ? 1 : 0);
      }
    });

    it("RF-NUC-10 (política invite), RF-NUC-31: con el hogar lleno no se crea ninguna cuenta (409 HOUSEHOLD_FULL) ni se gasta el uso, y varios registros simultáneos en el último hueco dejan una sola", async () => {
      const home = await newHousehold(ana, "Lleno al registro");
      const inside = await createUser("Ocupa");
      await join(home, inside, "MEMBER");
      // Dos miembros y el tope en 3: queda un hueco. Cada registro, con SU invitación.
      const targets = await Promise.all([invite(ana, home, { maxUses: 10 }), invite(ana, home, { maxUses: 10 }), invite(ana, home, { maxUses: 10 })]);
      const before = await userCount();
      const replies = await Promise.all(
        targets.map((target, index) => register({ name: "Hueco", email: `hueco-registro-${index}@registro.test`, password: PASSWORD, inviteToken: target.token }, { server: small })),
      );
      expect(replies.map((reply) => reply.status).sort()).toEqual([202, 409, 409]);
      for (const reply of replies.filter((item) => item.status === 409)) expect(reply.json).toMatchObject({ code: "HOUSEHOLD_FULL" });
      expect(await userCount()).toBe(before + 1);
      expect((await membersOf(home)).filter((member) => member.status === "ACTIVE")).toHaveLength(3);
      const used = await Promise.all(targets.map(async (target) => (await inviteRow(target.id)).usedCount));
      expect(used.reduce((sum, count) => sum + count, 0)).toBe(1);

      // Lleno: ni cuenta ni uso, con un correo nuevo… y la MISMA respuesta con uno que ya existe.
      const fresh = await register({ name: "Tarde", email: "tarde-lleno@registro.test", password: PASSWORD, inviteToken: targets[0]?.token }, { server: small });
      const taken = await register({ name: "Tarde", email: "ana@fogarr.test", password: PASSWORD, inviteToken: targets[0]?.token }, { server: small });
      expect(fresh.status).toBe(409);
      expect(taken.status).toBe(409);
      expect(taken.text).toBe(fresh.text);
      expect(await userCount()).toBe(before + 1);
      expect(await userByEmail("tarde-lleno@registro.test")).toBeUndefined();
    });

    it("RF-NUC-10 (sin enumeración): registrarse con un correo que ya existe responde EXACTAMENTE lo mismo que un alta, no crea nada, no consume el uso, no cambia la cuenta existente y no abre sesión", async () => {
      const home = await newHousehold(ana, "Enumeración");
      const target = await invite(ana, home, { maxUses: 50 });
      const fresh = await register(account("Hugo", { inviteToken: target.token }));
      expect(fresh.status).toBe(202);
      const victim = await userByEmail("ana@fogarr.test");
      const before = await userCount();
      const sessionsBefore = await integrationDb().selectFrom("core_session").select("id").where("userId", "=", ana.id).execute();

      for (const email of ["ana@fogarr.test", " ANA@Fogarr.Test ", "hugo@registro.test"]) {
        const reply = await register({ name: "Intruso", email, password: "otra-contraseña-distinta", inviteToken: target.token });
        expect(reply.status, email).toBe(fresh.status);
        expect(reply.text, email).toBe(fresh.text);
        expect(reply.setCookies).toEqual([]);
        const names = (response: Reply) => [...response.headers.keys()].filter((name) => name !== "x-request-id").sort();
        expect(names(reply)).toEqual(names(fresh));
      }
      expect(await userCount()).toBe(before);
      // Con un correo existente no se consume ningún uso ni se une a nadie: solo cuenta el alta de Hugo.
      const outsider = await register({ name: "Intruso", email: berta.email, password: "otra-contraseña-distinta", inviteToken: target.token });
      expect(outsider.text).toBe(fresh.text);
      expect((await inviteRow(target.id)).usedCount).toBe(1);
      expect(await membershipsOf(home, berta.id)).toEqual([]);
      expect(await membersOf(home)).toHaveLength(2);
      // Un enlace que ya no sirve responde el mismo 403 con un correo nuevo y con uno existente.
      await setInvite(target.id, { usedCount: 50 });
      const spentNew = await register({ name: "Intruso", email: "nuevo-agotado@registro.test", password: PASSWORD, inviteToken: target.token });
      const spentTaken = await register({ name: "Intruso", email: "ana@fogarr.test", password: PASSWORD, inviteToken: target.token });
      expect(spentNew.status).toBe(403);
      expect(spentTaken.status).toBe(403);
      expect(spentTaken.text).toBe(spentNew.text);
      // La cuenta existente no ha cambiado: mismo nombre, mismo hash, mismas sesiones; la contraseña del intruso no entra.
      expect(await userByEmail("ana@fogarr.test")).toEqual(victim);
      expect((await integrationDb().selectFrom("core_account").select("password").where("userId", "=", ana.id).executeTakeFirstOrThrow()).password).toBe(passwordHash);
      expect(await integrationDb().selectFrom("core_session").select("id").where("userId", "=", ana.id).execute()).toEqual(sessionsBefore);
      expect((await call("POST", "/api/auth/sign-in/email", { email: "ana@fogarr.test", password: "otra-contraseña-distinta" })).status).toBe(401);
      expect((await ana.get("/api/v1/me")).status).toBe(200);
    });

    it("RF-NUC-10 (sin enumeración): el tiempo de respuesta no delata si el correo existe (el hash de la contraseña se calcula en los dos casos)", async () => {
      const home = await newHousehold(ana, "Tiempos");
      const target = await invite(ana, home, { maxUses: 50 });
      let counter = 0;
      const time = async (email: () => string) => {
        const samples: number[] = [];
        for (let round = 0; round < 5; round += 1) {
          const startedAt = performance.now();
          expect((await register({ name: "Tiempo", email: email(), password: PASSWORD, inviteToken: target.token })).status).toBe(202);
          samples.push(performance.now() - startedAt);
        }
        return samples.sort((a, b) => a - b)[2] as number;
      };
      await time(() => "ana@fogarr.test"); // calentamiento
      const existing = await time(() => "ana@fogarr.test");
      const created = await time(() => `tiempo-${(counter += 1)}@registro.test`);
      expect(existing / created, `existente ${existing.toFixed(1)} ms, nuevo ${created.toFixed(1)} ms`).toBeGreaterThan(0.5);
      expect(existing / created).toBeLessThan(2);
    });

    it("RF-NUC-10 (reglas del alta): la contraseña sigue las reglas del asistente (10 a 128 caracteres) y el nombre y el correo se validan; nada de ello crea una cuenta", async () => {
      const home = await newHousehold(ana, "Validación");
      const target = await invite(ana, home, { maxUses: 50 });
      const before = await userCount();
      const invalid: Array<[string, Record<string, unknown>]> = [
        ["contraseña de 9 caracteres", { password: "123456789" }],
        ["contraseña de 129 caracteres", { password: "x".repeat(129) }],
        ["sin contraseña", { password: undefined }],
        ["correo mal formado", { email: "no-es-un-correo" }],
        ["sin nombre", { name: "   " }],
        ["nombre de 61 caracteres", { name: "n".repeat(61) }],
        ["idioma desconocido", { locale: "fr" }],
      ];
      for (const [name, patch] of invalid) {
        const reply = await register({ ...account("Valida"), inviteToken: target.token, ...patch });
        expect(reply.status, name).toBe(400);
      }
      expect(await userCount()).toBe(before);
      // Los límites exactos sí valen, igual que en el asistente.
      expect((await register({ ...account("Diez"), password: "1234567890", inviteToken: target.token })).status).toBe(202);
      expect((await register({ ...account("Maxima"), password: "x".repeat(128), inviteToken: target.token })).status).toBe(202);
      expect(await userCount()).toBe(before + 2);
      await openSession("diez@registro.test", "1234567890");
      // Campos de más (privilegios) se ignoran: la cuenta nunca nace administradora.
      expect((await register({ ...account("Lista"), inviteToken: target.token, isInstanceAdmin: true, role: "OWNER", emailVerified: true })).status).toBe(202);
      expect(await userByEmail("lista@registro.test")).toMatchObject({ isInstanceAdmin: false, emailVerified: false });
    });

    it("RF-NUC-10 (reglas del alta): dos registros simultáneos con el mismo correo crean una sola cuenta y los dos reciben la misma respuesta", async () => {
      const home = await newHousehold(ana, "Simultáneo");
      const target = await invite(ana, home, { maxUses: 50 });
      const before = await userCount();
      const replies = await Promise.all(Array.from({ length: 4 }, () => register(account("Gemelo", { inviteToken: target.token }))));
      expect(replies.map((reply) => reply.status)).toEqual([202, 202, 202, 202]);
      expect(await userCount()).toBe(before + 1);
      const user = await userByEmail("gemelo@registro.test");
      // Una cuenta, con su hogar personal y una sola fila en el hogar que invita; un solo uso gastado.
      expect(await integrationDb().selectFrom("core_member").select("id").where("userId", "=", user?.id ?? "").execute()).toHaveLength(2);
      expect(await membershipsOf(home, user?.id ?? "")).toHaveLength(1);
      expect((await inviteRow(target.id)).usedCount).toBe(1);
    });

    it("RNF-NUC-02 (límite por IP en el registro): el undécimo intento desde una IP en 10 minutos recibe 429 y no crea nada, con invitación válida o sin ella", async () => {
      const home = await newHousehold(ana, "Límite de registro");
      const target = await invite(ana, home, { maxUses: 50 });
      const ip = freshIp();
      for (let attempt = 1; attempt <= 10; attempt += 1) expect((await register(account("Bot"), { ip })).status, `intento ${attempt}`).toBe(403);
      const before = await userCount();
      const blocked = await register(account("Bot", { inviteToken: target.token }), { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      expect(await userCount()).toBe(before);
    });

    it("RF-NUC-10 (política closed): nadie crea una cuenta, ni con una invitación válida; quien ya tiene cuenta sí canjea", async () => {
      const home = await newHousehold(ana, "Instancia cerrada");
      const target = await invite(ana, home, { maxUses: 5 });
      const before = await userCount();
      for (const body of [account("Fuera"), account("Fuera", { inviteToken: target.token })]) {
        const reply = await register(body, { server: closed });
        expect(reply.status).toBe(403);
        expect(reply.json).toMatchObject({ code: "REGISTRATION_CLOSED" });
      }
      expect(await userCount()).toBe(before);
      expect((await call("GET", "/api/v1/meta", undefined, { server: closed })).json).toMatchObject({ features: { registration: "closed" } });
      const existing = await createUser("Existente");
      expect((await claim(existing, target.token, { server: closed })).json).toEqual({ householdId: home, alreadyMember: false });
    });

    it("RF-NUC-10 (política open): sin token se crea solo la cuenta, con su hogar PERSONAL, y sigue sin enumerar correos; con token se comporta como invite", async () => {
      const before = await userCount();
      const reply = await register(account("Libre"), { server: open });
      expect(reply.status).toBe(202);
      expect(reply.setCookies).toEqual([]);
      expect(await userCount()).toBe(before + 1);
      const user = await userByEmail("libre@registro.test");
      expect(user).toMatchObject({ isInstanceAdmin: false });
      expect(await integrationDb().selectFrom("core_member as m").innerJoin("core_household as h", "h.id", "m.householdId").select(["h.type", "m.role"]).where("m.userId", "=", user?.id ?? "").execute()).toEqual([{ type: "PERSONAL", role: "OWNER" }]);
      const taken = await register({ name: "Otra", email: "ana@fogarr.test", password: "otra-contraseña-distinta" }, { server: open });
      expect(taken.status).toBe(202);
      expect(taken.text).toBe(reply.text);
      expect(await userCount()).toBe(before + 1);
      expect((await call("GET", "/api/v1/meta", undefined, { server: open })).json).toMatchObject({ features: { registration: "open" } });

      // Con un token se comporta como con `invite`: une y consume; si el enlace no sirve, no hay cuenta.
      const home = await newHousehold(ana, "Abierto con enlace");
      const target = await invite(ana, home, { role: "ADMIN" });
      expect((await register(account("Enlazada", { inviteToken: target.token }), { server: open })).status).toBe(202);
      const joined = await userByEmail("enlazada@registro.test");
      expect(await membershipsOf(home, joined?.id ?? "")).toMatchObject([{ role: "ADMIN", status: "ACTIVE" }]);
      expect((await inviteRow(target.id)).usedCount).toBe(1);
      for (const inviteToken of [target.token, "Z".repeat(43)]) {
        const spent = await register(account("Rechazada", { inviteToken }), { server: open });
        expect(spent.status).toBe(403);
        expect(spent.json).toMatchObject({ code: "INVITE_REQUIRED" });
      }
      expect(await userByEmail("rechazada@registro.test")).toBeUndefined();
    });
  });

  // ------------------------------------------------------------------ CSRF y registros

  describe("protección CSRF y registros", () => {
    it("RNF-NUC-02 (origen de las mutaciones): las rutas de invitación de un hogar y el canje rechazan la cookie de sesión desde otro origen (403) y no cambian nada", async () => {
      const home = await newHousehold(ana, "CSRF");
      const target = await invite(ana, home);
      const victim = await createUser("Victima");
      const count = async () => (await integrationDb().selectFrom("core_household_invite").select("id").where("householdId", "=", home).execute()).length;
      const before = await count();
      for (const origin of ["https://otra.web", "https://fogarr.test.otra.web", "null"]) {
        const replies = [
          await ana.send("POST", H(home, "/invites"), { expiresAt: inDays(7) }, { origin }),
          await ana.send("DELETE", H(home, `/invites/${target.id}`), {}, { origin }),
          await claim(victim, target.token, { origin }),
        ];
        for (const reply of replies) {
          expect(reply.status, origin).toBe(403);
          expect(reply.json).toMatchObject({ code: "WRONG_ADDRESS" });
        }
      }
      // Sin `Origin` y sin `Sec-Fetch-Site: same-origin`, tampoco.
      expect((await claim(victim, target.token, { origin: null })).status).toBe(403);
      // Un formulario de otra web (`text/plain`) con la cookie, tampoco.
      expect((await call("POST", "/api/v1/invites/claim", JSON.stringify({ token: target.token }), { cookie: victim.cookie, headers: { "content-type": "text/plain" } })).status).toBe(403);
      expect(await count()).toBe(before);
      expect((await inviteRow(target.id)).revokedAt).toBeNull();
      expect(await membershipsOf(home, victim.id)).toEqual([]);
    });

    it("RNF-NUC-02 (origen de las mutaciones): el registro, la vista previa y el canje exigen el origen propio aunque no haya cookie, y solo aceptan JSON", async () => {
      const home = await newHousehold(ana, "Origen");
      const target = await invite(ana, home, { maxUses: 5 });
      const before = await userCount();
      const body = { name: "Remoto", email: "remoto@registro.test", password: PASSWORD, inviteToken: target.token };
      for (const origin of ["https://otra.web", null]) {
        expect((await register(body, { origin })).status, String(origin)).toBe(403);
        expect((await preview(target.token, { origin })).status, String(origin)).toBe(403);
        expect((await call("POST", "/api/v1/invites/claim", { token: target.token }, { origin })).status, String(origin)).toBe(403);
      }
      for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
        expect((await call("POST", "/api/v1/register", JSON.stringify(body), { headers: { "content-type": contentType } })).status, contentType).toBe(403);
      }
      expect(await userCount()).toBe(before);
      // Con el origen propio y `Sec-Fetch-Site` cuando el navegador no envía `Origin`, sí.
      expect((await preview(target.token, { origin: null, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
    });

    it("RNF-NUC-02 (tokens fuera de los registros): ni el token ni su hash aparecen en nada de lo que el servidor registra durante todo el recorrido", async () => {
      const lines: string[] = [];
      const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
      const spies = levels.map((level) =>
        vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
          lines.push(`${level} ${JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value))}`);
        }),
      );
      const home = await newHousehold(ana, "Registros");
      let created: Created;
      try {
        created = await invite(ana, home, { maxUses: 2 });
        const { token } = created;
        // La página pública (el token va en su URL) y todo lo que hace la API con él.
        await call("GET", `/i/${token}`, undefined);
        await preview(token);
        await preview(token, { cookie: berta.cookie });
        await register({ name: "Registrada", email: "registrada@registro.test", password: PASSWORD, inviteToken: token });
        await register({ name: "Registrada", email: "ana@fogarr.test", password: PASSWORD, inviteToken: token });
        await claim(berta, token);
        await claim(berta, token);
        await claim(carlos, token);
        // Errores: canje agotado, origen ajeno (lo registra la protección CSRF) y el token en la cadena de consulta.
        await claim(dani, token);
        await claim(eva, token, { origin: "https://otra.web" });
        await preview(token, { origin: "https://otra.web" });
        await call("POST", `/api/v1/invites/preview?token=${token}`, { token });
        await ana.get(H(home, "/invites"));
        await ana.send("DELETE", H(home, `/invites/${created.id}`));
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      // La captura funciona: están las peticiones y el rechazo por CSRF…
      expect(lines.some((line) => line.includes("/api/v1/invites/claim"))).toBe(true);
      expect(lines.some((line) => line.includes("/api/v1/register"))).toBe(true);
      expect(lines.some((line) => line.startsWith("warn") && line.includes("CSRF"))).toBe(true);
      // …y ni el token ni su hash están en ninguna línea.
      expect(lines.filter((line) => line.includes(created.token) || line.includes(sha256(created.token)))).toEqual([]);
      expect(lines.some((line) => line.includes(PASSWORD))).toBe(false);
    });
  });
});
