import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword, isLegacyBcryptHash } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { changePassword, createPasswordReset, PASSWORD_RESET_TTL_MS, passwordResetLink } from "@/core/users";
import { registry } from "@/modules/registry";
import { userCommand } from "../scripts/user";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Cuenta del usuario de extremo a extremo contra PostgreSQL REAL: el arranque de verdad
// (`bootstrap` + `createApp`, con Better Auth) en memoria, sobre una base de datos recién
// creada. Esta batería demuestra, una por una, las propiedades de seguridad del cambio
// `docs/cambios/2026-12-09-cuenta-y-contrasena.md`: perfil, cambio de contraseña y enlace de
// restablecimiento.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";
const SECRET = "int-0123456789abcdef0123456789abcdef0123456789";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
  setCookies: string[];
}

interface CallOptions {
  cookie?: string;
  ip?: string;
  origin?: string | null;
  headers?: Record<string, string>;
}

describe.skipIf(!integrationDatabaseAvailable())("cuenta: perfil y contraseña (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let passwordHash = "";
  let ipCounter = 0;
  /** Una IP distinta por llamada, para que una prueba no gaste el cupo de otra. */
  const freshIp = () => {
    ipCounter += 1;
    return `10.${Math.floor(ipCounter / 62500) % 250}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
  };

  /** Arranca el servidor sobre el pool actual del proceso (Better Auth se queda con ese pool). */
  async function start(): Promise<void> {
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true" }),
    );
    app = createApp(deps);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_account");
    await start();
    passwordHash = await hashPassword(PASSWORD);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), ...options.headers };
    if (options.origin !== null) headers["origin"] = options.origin ?? ORIGIN;
    if (body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await app.request(path, {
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

  const signIn = (email: string, password: string) => call("POST", "/api/auth/sign-in/email", { email, password });
  async function openSession(email: string, password = PASSWORD): Promise<string> {
    const response = await signIn(email, password);
    expect(response.status, `inicio de sesión de ${email}`).toBe(200);
    const cookie = response.setCookies.find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }

  interface User {
    id: string;
    email: string;
    cookie: string;
  }
  let userCounter = 0;
  /** Usuario con cuenta de acceso y sesión abierta. `hash`: otro hash de contraseña (p. ej. bcrypt). */
  async function createUser(name: string, extra: { hash?: string; isInstanceAdmin?: boolean } = {}): Promise<User> {
    const id = createId();
    userCounter += 1;
    const email = `${name.toLowerCase()}-${userCounter}@cuenta.test`;
    await integrationDb()
      .insertInto("core_user")
      .values({ id, name, email, locale: "es", isInstanceAdmin: extra.isInstanceAdmin ?? false })
      .execute();
    await integrationDb()
      .insertInto("core_account")
      .values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: extra.hash ?? passwordHash })
      .execute();
    return { id, email, cookie: await openSession(email) };
  }

  const me = (cookie: string) => call("GET", "/api/v1/me", undefined, { cookie });
  const patchMe = (user: User, body: unknown, options: CallOptions = {}) => call("PATCH", "/api/v1/me", body, { cookie: user.cookie, ...options });
  const change = (user: User, body: unknown, options: CallOptions = {}) => call("POST", "/api/v1/me/password", body, { cookie: user.cookie, ...options });
  const complete = (body: unknown, options: CallOptions = {}) => call("POST", "/api/v1/password-reset", body, options);
  const userRow = (id: string) => integrationDb().selectFrom("core_user").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const hashOf = async (id: string) =>
    (await integrationDb().selectFrom("core_account").select("password").where("userId", "=", id).where("providerId", "=", "credential").executeTakeFirstOrThrow()).password;
  /** ¿Dice la fila que alguien ha cambiado la contraseña? De ello depende `fogarr import-killbill` (07, apartado 7). */
  const passwordMarkedChanged = async (id: string) => {
    const row = await integrationDb().selectFrom("core_account").select(["createdAt", "updatedAt"]).where("userId", "=", id).where("providerId", "=", "credential").executeTakeFirstOrThrow();
    return row.updatedAt.getTime() !== row.createdAt.getTime();
  };
  const sessionCount = async (id: string) => (await integrationDb().selectFrom("core_session").select("id").where("userId", "=", id).execute()).length;
  const verifications = () => integrationDb().selectFrom("core_verification").selectAll().execute();
  const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
  /** Enlace de restablecimiento creado como lo crea la CLI. */
  async function resetLink(email: string, now = new Date()): Promise<string> {
    const created = await createPasswordReset(email, { now });
    if (!created) throw new Error(`no hay cuenta para ${email}`);
    return created.token;
  }

  /** Hogar con el usuario dentro, creado directamente en la base de datos. */
  async function householdWith(user: User, options: { status?: "ACTIVE" | "ARCHIVED"; memberStatus?: "ACTIVE" | "LEFT"; displayName?: string } = {}) {
    const householdId = createId();
    const memberId = createId();
    await integrationDb()
      .insertInto("core_household")
      .values({ id: householdId, name: "Casa", type: "HOME", timezone: "Europe/Madrid", createdByUserId: user.id, status: options.status ?? "ACTIVE", ...(options.status === "ARCHIVED" ? { archivedAt: new Date() } : {}) })
      .execute();
    await integrationDb()
      .insertInto("core_member")
      .values({ id: memberId, householdId, userId: user.id, displayName: options.displayName ?? "Nombre antiguo", role: "OWNER", status: options.memberStatus ?? "ACTIVE", ...(options.memberStatus === "LEFT" ? { leftAt: new Date() } : {}) })
      .execute();
    return { householdId, memberId };
  }
  const displayNameOf = async (memberId: string) =>
    (await integrationDb().selectFrom("core_member").select("displayName").where("id", "=", memberId).executeTakeFirstOrThrow()).displayName;

  // ------------------------------------------------------------------ Perfil

  describe("perfil", () => {
    it("RF-NUC-12 (nombre, emoji e idioma; sin imagen ni notificaciones): PATCH /api/v1/me cambia solo lo que se envía y devuelve la cuenta al día", async () => {
      const ana = await createUser("Ana");
      const otra = await createUser("Otra");
      const before = await userRow(otra.id);

      const reply = await patchMe(ana, { name: "  Ana María  ", image: "🦊", locale: "gl" });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toMatchObject({ id: ana.id, name: "Ana María", image: "🦊", locale: "gl", email: ana.email, isInstanceAdmin: false });
      expect(await userRow(ana.id)).toMatchObject({ name: "Ana María", image: "🦊", locale: "gl", email: ana.email });
      expect((await me(ana.cookie)).json).toMatchObject({ name: "Ana María", image: "🦊", locale: "gl" });

      // Solo el idioma: el resto se conserva. `image: null` quita el avatar.
      expect((await patchMe(ana, { locale: "en" })).json).toMatchObject({ name: "Ana María", image: "🦊", locale: "en" });
      expect((await patchMe(ana, { image: null })).json).toMatchObject({ name: "Ana María", image: null, locale: "en" });
      // Un emoji compuesto (tono de piel y unión) también es UN emoji.
      expect((await patchMe(ana, { image: "👩🏽‍🚀" })).json).toMatchObject({ image: "👩🏽‍🚀" });
      // La cuenta de otra persona no se ha tocado.
      expect(await userRow(otra.id)).toEqual(before);
    });

    it("RF-NUC-12 (nombre en los hogares): cambiar el nombre no renombra a los miembros salvo con «aplicar a mis hogares», y entonces solo los activos de hogares no archivados y solo los propios", async () => {
      const ana = await createUser("Ana");
      const otra = await createUser("Otra");
      const active = await householdWith(ana);
      const second = await householdWith(ana);
      const archived = await householdWith(ana, { status: "ARCHIVED" });
      const left = await householdWith(ana, { memberStatus: "LEFT" });
      const foreign = await householdWith(otra);

      expect((await patchMe(ana, { name: "Ana Nueva" })).status).toBe(200);
      for (const item of [active, second, archived, left, foreign]) expect(await displayNameOf(item.memberId)).toBe("Nombre antiguo");

      // La casilla sin nombre no hace nada.
      expect((await patchMe(ana, { applyNameToHouseholds: true })).status).toBe(200);
      expect(await displayNameOf(active.memberId)).toBe("Nombre antiguo");

      expect((await patchMe(ana, { name: "Ana Nueva", applyNameToHouseholds: true })).status).toBe(200);
      expect(await displayNameOf(active.memberId)).toBe("Ana Nueva");
      expect(await displayNameOf(second.memberId)).toBe("Ana Nueva");
      expect(await displayNameOf(archived.memberId)).toBe("Nombre antiguo");
      expect(await displayNameOf(left.memberId)).toBe("Nombre antiguo");
      expect(await displayNameOf(foreign.memberId)).toBe("Nombre antiguo");
      // El hogar lo ve con el nombre nuevo.
      expect((await call("GET", `/api/v1/households/${active.householdId}`, undefined, { cookie: ana.cookie })).json).toMatchObject({ member: { displayName: "Ana Nueva" } });
    });

    it("RF-NUC-12 (valores admitidos): un idioma que no es de fogarr, un avatar que no es un único emoji o un nombre vacío o demasiado largo se rechazan sin cambiar nada", async () => {
      const ana = await createUser("Ana");
      await patchMe(ana, { image: "🦊" });
      const before = await userRow(ana.id);
      const invalid: Array<Record<string, unknown>> = [
        { locale: "fr" },
        { locale: "" },
        { locale: "es-ES" },
        { locale: null },
        { locale: ["es"] },
        { image: "https://otra.web/avatar.png" },
        { image: "/api/v1/attachments/att_1/content" },
        { image: "att_0123456789" },
        { image: "javascript:alert(1)" },
        { image: "<img src=x onerror=alert(1)>" },
        { image: "data:image/png;base64,AAAA" },
        { image: "A" },
        { image: "" },
        { image: "😀😀" },
        { image: "🦊 zorro" },
        { image: 7 },
        { image: "😀".repeat(40) },
        { name: "" },
        { name: "   " },
        { name: "x".repeat(61) },
        { name: null },
        { name: { toString: "Ana" } },
        { applyNameToHouseholds: "sí" },
      ];
      for (const body of invalid) {
        // Con un campo válido al lado: o entra todo o no entra nada.
        const reply = await patchMe(ana, { name: "No debe guardarse", ...body });
        expect(reply.status, JSON.stringify(body)).toBe(400);
      }
      expect(await userRow(ana.id)).toEqual(before);
    });

    it("RF-NUC-12 (campos reservados): el correo, la administración de la instancia, la desactivación y el resto de columnas no se pueden tocar desde el perfil", async () => {
      const ana = await createUser("Ana");
      const before = await userRow(ana.id);
      const reserved = {
        email: "robada@cuenta.test",
        emailVerified: true,
        isInstanceAdmin: true,
        disabledAt: null,
        isGuest: true,
        upgradedAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        createdAt: "2000-01-01T00:00:00.000Z",
        id: "otro-id",
        password: NEW_PASSWORD,
        role: "admin",
      };
      // Solos, y junto a un cambio válido: se descartan sin leerlos.
      expect((await patchMe(ana, reserved)).status).toBe(200);
      const mixed = await patchMe(ana, { ...reserved, name: "Ana Dos" });
      expect(mixed.status).toBe(200);
      expect(mixed.json).toMatchObject({ id: ana.id, name: "Ana Dos", email: ana.email, isInstanceAdmin: false });
      const after = await userRow(ana.id);
      // `lastSeenAt` lo anota el servidor al usar la cuenta (RF-NUC-18), no la petición.
      expect(after.lastSeenAt?.getTime() ?? 0).toBeLessThanOrEqual(Date.now());
      expect({ ...after, name: before.name, updatedAt: before.updatedAt, lastSeenAt: before.lastSeenAt }).toEqual(before);
      expect(await hashOf(ana.id)).toBe(passwordHash);

      // Una cuenta desactivada no se reactiva a sí misma: ni siquiera llega al perfil.
      const off = await createUser("Desactivada");
      const disabledAt = new Date("2026-01-01T00:00:00.000Z");
      await integrationDb().updateTable("core_user").set({ disabledAt }).where("id", "=", off.id).execute();
      expect((await patchMe(off, { disabledAt: null, name: "Vuelvo" })).status).toBe(401);
      expect(await userRow(off.id)).toMatchObject({ disabledAt, name: "Desactivada" });
      // Y una administradora sigue siéndolo: el perfil tampoco quita el privilegio.
      const admin = await createUser("Admin", { isInstanceAdmin: true });
      expect((await patchMe(admin, { isInstanceAdmin: false, name: "Admin Dos" })).json).toMatchObject({ isInstanceAdmin: true });
      expect((await userRow(admin.id)).isInstanceAdmin).toBe(true);
    });

    it("RF-NUC-12 (solo la cuenta propia): no hay ruta ni campo con el que cambiar el perfil de otra persona, y sin sesión no se cambia nada", async () => {
      const ana = await createUser("Ana");
      const victima = await createUser("Victima");
      const before = await userRow(victima.id);

      // Nombrar a la víctima en el cuerpo, en la consulta o en una cabecera cambia la cuenta PROPIA.
      const body = { id: victima.id, userId: victima.id, email: victima.email, name: "Suplantada" };
      expect((await patchMe(ana, body)).json).toMatchObject({ id: ana.id, name: "Suplantada" });
      expect((await call("PATCH", `/api/v1/me?userId=${victima.id}&id=${victima.id}`, { name: "Otra vez" }, { cookie: ana.cookie, headers: { "x-user-id": victima.id } })).json).toMatchObject({ id: ana.id });
      // No existen rutas con el identificador de otro usuario.
      for (const path of [`/api/v1/me/${victima.id}`, `/api/v1/users/${victima.id}`, `/api/v1/users/${victima.id}/profile`, `/api/v1/admin/users/${victima.id}`]) {
        for (const method of ["PATCH", "PUT", "POST"]) {
          expect((await call(method, path, { name: "Suplantada" }, { cookie: ana.cookie })).status, `${method} ${path}`).toBe(404);
        }
      }
      // Las rutas de cuenta de Better Auth siguen cerradas.
      for (const path of ["/update-user", "/change-email", "/change-password", "/set-password", "/delete-user", "/revoke-sessions", "/revoke-other-sessions", "/list-sessions"]) {
        expect((await call("POST", `/api/auth${path}`, { name: "Suplantada", newPassword: NEW_PASSWORD, currentPassword: PASSWORD }, { cookie: ana.cookie })).status, path).toBe(404);
      }
      // Sin sesión, con una cookie inventada o con una cabecera `Authorization` (la cookie se ignora): 401.
      expect((await call("PATCH", "/api/v1/me", { name: "Anónima" })).status).toBe(401);
      expect((await call("PATCH", "/api/v1/me", { name: "Anónima" }, { cookie: `${SESSION}=inventada.firma` })).status).toBe(401);
      expect((await patchMe(victima, { name: "Con Bearer" }, { headers: { authorization: "Bearer fgr_inventada" } })).status).toBe(401);
      expect(await userRow(victima.id)).toEqual(before);
    });
  });

  // ------------------------------------------------------------------ Cambiar la contraseña

  describe("cambiar la contraseña", () => {
    it("RF-NUC-13 (cambiar; sin dispositivos): exige la contraseña actual; con una incorrecta responde 403 PASSWORD_INCORRECT y no cambia la contraseña ni cierra sesiones", async () => {
      const ana = await createUser("Ana");
      const second = await openSession(ana.email);

      const wrong = await change(ana, { currentPassword: "no-es-la-contraseña", newPassword: NEW_PASSWORD });
      expect(wrong.status).toBe(403);
      expect(wrong.json).toMatchObject({ code: "PASSWORD_INCORRECT" });
      expect(wrong.setCookies).toEqual([]);
      // Sin la contraseña actual, o vacía, la petición no es válida.
      expect((await change(ana, { newPassword: NEW_PASSWORD })).status).toBe(400);
      expect((await change(ana, { currentPassword: "", newPassword: NEW_PASSWORD })).status).toBe(400);
      // La contraseña nueva en el lugar de la actual tampoco sirve.
      expect((await change(ana, { currentPassword: NEW_PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(403);

      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect(await sessionCount(ana.id)).toBe(2);
      expect((await me(second)).status).toBe(200);
      expect((await signIn(ana.email, NEW_PASSWORD)).status).toBe(401);
    });

    it("RF-NUC-13 (cambiar, carrera): de dos cambios a la vez desde dos sesiones vale uno; el otro no lo pisa", async () => {
      for (let round = 0; round < 4; round += 1) {
        const ana = await createUser("Ana");
        const second = await openSession(ana.email);
        const wanted = [`primera-contraseña-${round}`, `segunda-contraseña-${round}`] as const;
        const replies = await Promise.all([
          change(ana, { currentPassword: PASSWORD, newPassword: wanted[0] }),
          call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: wanted[1] }, { cookie: second }),
        ]);
        expect(replies.map((reply) => reply.status).sort()).toEqual([200, 401]);
        const winner = replies[0].status === 200 ? 0 : 1;
        expect((await me(winner === 0 ? ana.cookie : second)).status).toBe(200);
        expect(await sessionCount(ana.id)).toBe(1);
        expect((await signIn(ana.email, wanted[winner])).status).toBe(200);
      }
    });

    it("RF-NUC-13 (cambiar; sin dispositivos): la contraseña actual no se puede buscar por fuerza bruta: el sexto intento de un usuario en 15 minutos recibe 429, también con la contraseña correcta y desde otra IP", async () => {
      const ana = await createUser("Ana");
      const otra = await createUser("Otra");
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const reply = await change(ana, { currentPassword: `intento-número-${attempt}`, newPassword: NEW_PASSWORD });
        expect(reply.status, `intento ${attempt}`).toBe(403);
      }
      // Cada intento ha salido de una IP distinta (`freshIp`): el contador es del usuario.
      const blocked = await change(ana, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      // Tampoco desde otra sesión del mismo usuario.
      const second = await openSession(ana.email);
      expect((await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { cookie: second })).status).toBe(429);
      expect(await hashOf(ana.id)).toBe(passwordHash);
      // El cupo de una persona no afecta a otra.
      expect((await change(otra, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(200);
    });

    it("RF-NUC-13 (cambiar; sin dispositivos): tras el cambio, las DEMÁS sesiones reciben 401 de inmediato, la que lo hace sigue viva y las de otras personas no se tocan", async () => {
      const ana = await createUser("Ana");
      const others = [await openSession(ana.email), await openSession(ana.email), await openSession(ana.email)];
      const berta = await createUser("Berta");
      // Enlaces de restablecimiento pendientes: el de Ana se anula con el cambio; el de Berta, no.
      const pending = await resetLink(ana.email);
      const foreign = await resetLink(berta.email);
      for (const cookie of others) expect((await me(cookie)).status).toBe(200);

      const reply = await change(ana, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
      expect(reply.status, reply.text).toBe(200);

      // En la SIGUIENTE petición, sin esperar a nada.
      for (const cookie of others) expect((await me(cookie)).status).toBe(401);
      expect(reply.json).toEqual({ revokedSessions: 3, revokedDevices: 0, revokedApiKeys: 0 });
      for (const cookie of others) expect((await call("PATCH", "/api/v1/me", { name: "Intrusa" }, { cookie })).status).toBe(401);
      expect((await me(ana.cookie)).status).toBe(200);
      expect((await me(ana.cookie)).json).toMatchObject({ id: ana.id, name: "Ana" });
      expect(await sessionCount(ana.id)).toBe(1);
      expect((await me(berta.cookie)).status).toBe(200);
      expect(await sessionCount(berta.id)).toBe(1);

      // La antigua ya no abre sesión; la nueva, sí. El hash es scrypt y no contiene la contraseña.
      expect((await signIn(ana.email, PASSWORD)).status).toBe(401);
      await openSession(ana.email, NEW_PASSWORD);
      const hash = await hashOf(ana.id);
      expect(hash).not.toBe(passwordHash);
      expect(isLegacyBcryptHash(String(hash))).toBe(false);
      expect(hash).not.toContain(NEW_PASSWORD);
      expect(await hashOf(berta.id)).toBe(passwordHash);

      expect((await complete({ token: pending, password: "pisada-con-un-enlace-viejo" })).status).toBe(403);
      expect(await hashOf(ana.id)).toBe(hash);
      expect((await verifications()).filter((row) => row.value === berta.id)).toHaveLength(1);
      expect(foreign).toMatch(TOKEN);
    });

    it("RF-NUC-13 (cambiar; sin dispositivos): la contraseña nueva sigue las reglas del asistente: de 10 a 128 caracteres", async () => {
      const ana = await createUser("Ana");
      for (const newPassword of ["corta-123", "", "x".repeat(129), null, 1234567890, ["0123456789"]]) {
        const reply = await change(ana, { currentPassword: PASSWORD, newPassword });
        expect(reply.status, JSON.stringify(newPassword)).toBe(400);
      }
      expect(await hashOf(ana.id)).toBe(passwordHash);
      // Los rechazos por validación no han gastado el cupo. Justo 10 y justo 128 valen.
      expect((await change(ana, { currentPassword: PASSWORD, newPassword: "0123456789" })).status).toBe(200);
      await openSession(ana.email, "0123456789");
      const longest = "y".repeat(128);
      expect((await change(ana, { currentPassword: "0123456789", newPassword: longest })).status).toBe(200);
      await openSession(ana.email, longest);
    });

    it("RF-NUC-13 (cambiar; sin dispositivos): nadie cambia la contraseña de otra persona: la cuenta es siempre la de la sesión, y hace falta una sesión web", async () => {
      const ana = await createUser("Ana");
      const victima = await createUser("Victima");

      // Nombrar a la víctima no cambia de quién es la contraseña: se cambia la de Ana.
      const reply = await call(
        "POST",
        `/api/v1/me/password?userId=${victima.id}`,
        { userId: victima.id, id: victima.id, email: victima.email, currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
        { cookie: ana.cookie },
      );
      expect(reply.status).toBe(200);
      expect(await hashOf(victima.id)).toBe(passwordHash);
      expect((await me(victima.cookie)).status).toBe(200);
      await openSession(victima.email, PASSWORD);
      await openSession(ana.email, NEW_PASSWORD);

      // Sin sesión, con una cookie inventada o con `Authorization` (la cookie se ignora): 401.
      const body = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD };
      expect((await call("POST", "/api/v1/me/password", body)).status).toBe(401);
      expect((await call("POST", "/api/v1/me/password", body, { cookie: `${SESSION}=inventada.firma` })).status).toBe(401);
      expect((await change(victima, body, { headers: { authorization: "Bearer fgd_a_inventado" } })).status).toBe(401);
      expect(await hashOf(victima.id)).toBe(passwordHash);

      // El servicio lo rechaza también si el actor no llega por una sesión web (dispositivo, clave de API).
      const options = { hashPassword, verifyPassword: async () => true, clientIp: null, now: new Date() };
      await expect(changePassword({ kind: "user", userId: victima.id, deviceId: "dispositivo" }, body, { ...options, sessionId: "sesion" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(changePassword({ kind: "api", userId: victima.id, deviceId: null }, body, { ...options, sessionId: "sesion" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(changePassword({ kind: "user", userId: victima.id, deviceId: null }, body, { ...options, sessionId: null })).rejects.toBeInstanceOf(ForbiddenError);
      expect(await hashOf(victima.id)).toBe(passwordHash);
    });

    it("RF-NUC-13 (cambiar; sin dispositivos): una contraseña heredada de killbill (bcrypt) se puede cambiar, y la nueva queda en scrypt", async () => {
      const legacy = await bcrypt.hash(PASSWORD, 4);
      const ana = await createUser("Heredada", { hash: legacy });
      // Entrar la re-hashea: se devuelve el hash bcrypt para cambiarla tal como llegó de killbill.
      await integrationDb().updateTable("core_account").set({ password: legacy }).where("userId", "=", ana.id).execute();
      expect(isLegacyBcryptHash(String(await hashOf(ana.id)))).toBe(true);

      expect((await change(ana, { currentPassword: "no-es-la-contraseña", newPassword: NEW_PASSWORD })).status).toBe(403);
      expect(await hashOf(ana.id)).toBe(legacy);
      expect(await passwordMarkedChanged(ana.id)).toBe(false);
      const reply = await change(ana, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
      expect(reply.status, reply.text).toBe(200);
      expect(await passwordMarkedChanged(ana.id)).toBe(true);
      const hash = String(await hashOf(ana.id));
      expect(isLegacyBcryptHash(hash)).toBe(false);
      expect((await signIn(ana.email, PASSWORD)).status).toBe(401);
      await openSession(ana.email, NEW_PASSWORD);
    });

    it("RF-NUC-13 (cambiar; sin dispositivos): una cuenta sin contraseña no la fija por aquí: responde lo mismo que una contraseña incorrecta", async () => {
      const ana = await createUser("Ana");
      await integrationDb().updateTable("core_account").set({ password: null }).where("userId", "=", ana.id).execute();
      const reply = await change(ana, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
      expect(reply.status).toBe(403);
      expect(reply.json).toMatchObject({ code: "PASSWORD_INCORRECT" });
      expect(await hashOf(ana.id)).toBeNull();
    });
  });

  // ------------------------------------------------------------------ Restablecer la contraseña

  describe("restablecer la contraseña", () => {
    it("RF-NUC-13 (restablecer por CLI; sin correo), RNF-NUC-02 (tokens solo como sha256): el enlace caduca en 1 hora y en la base de datos solo queda su sha256", async () => {
      const ana = await createUser("Ana");
      const now = new Date();
      const created = await createPasswordReset(`  ${ana.email.toUpperCase()} `, { now });
      expect(created?.token).toMatch(TOKEN);
      expect(created?.expiresAt.getTime()).toBe(now.getTime() + 60 * 60_000);
      expect(PASSWORD_RESET_TTL_MS).toBe(60 * 60_000);
      const token = String(created?.token);

      const rows = (await verifications()).filter((row) => row.value === ana.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ identifier: `password-reset:${sha256(token)}`, value: ana.id });
      expect(rows[0]?.expiresAt.getTime()).toBe(now.getTime() + 60 * 60_000);
      // El token en claro no está en ninguna columna de ninguna fila.
      expect(JSON.stringify(await verifications())).not.toContain(token);
      // El enlace lo lleva en el fragmento: el navegador no lo envía al servidor.
      expect(passwordResetLink("https://casa.test/", token)).toBe(`https://casa.test/reset-password#token=${token}`);

      // Un correo sin cuenta no crea nada.
      const before = (await verifications()).length;
      expect(await createPasswordReset("nadie@cuenta.test", { now })).toBeNull();
      expect((await verifications()).length).toBe(before);
      // Crear el enlace no cierra sesiones ni cambia la contraseña: hasta que se usa, nada cambia.
      expect((await me(ana.cookie)).status).toBe(200);
      expect(await hashOf(ana.id)).toBe(passwordHash);
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): el enlace fija la contraseña nueva, cierra TODAS las sesiones, no abre ninguna y sirve una sola vez", async () => {
      const ana = await createUser("Ana");
      const sessions = [ana.cookie, await openSession(ana.email), await openSession(ana.email)];
      const berta = await createUser("Berta");
      const token = await resetLink(ana.email);

      const reply = await complete({ token, password: NEW_PASSWORD });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ reset: true });
      expect(reply.setCookies).toEqual([]);

      for (const cookie of sessions) expect((await me(cookie)).status).toBe(401);
      expect(await sessionCount(ana.id)).toBe(0);
      expect((await me(berta.cookie)).status).toBe(200);
      expect(await hashOf(berta.id)).toBe(passwordHash);
      expect((await signIn(ana.email, PASSWORD)).status).toBe(401);
      const fresh = await openSession(ana.email, NEW_PASSWORD);
      expect((await me(fresh)).json).toMatchObject({ id: ana.id });
      expect(await hashOf(ana.id)).not.toContain(NEW_PASSWORD);

      // Segundo uso: ya no existe. La contraseña y la sesión nueva siguen como estaban.
      const hash = await hashOf(ana.id);
      const again = await complete({ token, password: "una-tercera-contraseña" });
      expect(again.status).toBe(403);
      expect(again.json).toMatchObject({ code: "RESET_LINK_INVALID" });
      expect(await hashOf(ana.id)).toBe(hash);
      expect((await me(fresh)).status).toBe(200);
      expect((await verifications()).filter((row) => row.value === ana.id)).toEqual([]);
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): un enlace caducado, desconocido, mal formado o de otra clase responde siempre lo mismo y no cambia nada", async () => {
      const ana = await createUser("Ana");
      const issuedAt = new Date(Date.now() - 60 * 60_000 - 1000);
      const expired = await resetLink(ana.email, issuedAt);
      const replies = [
        await complete({ token: expired, password: NEW_PASSWORD }),
        await complete({ token: "A".repeat(43), password: NEW_PASSWORD }),
        await complete({ token: "no-es-un-token", password: NEW_PASSWORD }),
        await complete({ token: `${expired}%`, password: NEW_PASSWORD }),
        // El sha256 que guarda la base de datos no sirve como token.
        await complete({ token: sha256(expired), password: NEW_PASSWORD }),
        await complete({ token: ana.id, password: NEW_PASSWORD }),
      ];
      for (const reply of replies) {
        expect(reply.status).toBe(403);
        expect(reply.json).toEqual(replies[0]?.json);
        expect(reply.json).toMatchObject({ code: "RESET_LINK_INVALID" });
      }
      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect((await me(ana.cookie)).status).toBe(200);

      // Justo antes de caducar todavía vale; el mismo enlace, un segundo después de la hora, no.
      const edge = await resetLink(ana.email, new Date(Date.now() - 60 * 60_000 + 30_000));
      expect((await complete({ token: edge, password: NEW_PASSWORD })).status).toBe(200);

      // Una fila de `core_verification` de otra clase (de Better Auth) no es un enlace de restablecimiento.
      const foreign = "B".repeat(43);
      await integrationDb()
        .insertInto("core_verification")
        .values({ id: createId(), identifier: `reset-password:${foreign}`, value: ana.id, expiresAt: new Date(Date.now() + 60_000) })
        .execute();
      await integrationDb()
        .insertInto("core_verification")
        .values({ id: createId(), identifier: sha256(foreign), value: ana.id, expiresAt: new Date(Date.now() + 60_000) })
        .execute();
      expect((await complete({ token: foreign, password: "una-tercera-contraseña" })).status).toBe(403);
      await openSession(ana.email, NEW_PASSWORD);
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): dos canjes simultáneos del mismo enlace dejan ganar a uno solo, y vale la contraseña de ese", async () => {
      for (let round = 0; round < 5; round += 1) {
        const ana = await createUser("Carrera");
        const token = await resetLink(ana.email);
        const passwords = ["primera-contraseña-A", "segunda-contraseña-B", "tercera-contraseña-C"];
        const replies = await Promise.all(passwords.map((password) => complete({ token, password })));
        const winners = replies.map((reply, index) => ({ reply, password: passwords[index] as string })).filter((item) => item.reply.status === 200);
        expect(winners, `ronda ${round}`).toHaveLength(1);
        expect(replies.filter((reply) => reply.status === 403)).toHaveLength(2);
        for (const password of passwords) {
          expect((await signIn(ana.email, password)).status).toBe(password === winners[0]?.password ? 200 : 401);
        }
      }
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): un enlace nuevo anula los anteriores de la misma cuenta, y solo los de esa cuenta", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const first = await resetLink(ana.email);
      const other = await resetLink(berta.email);
      const second = await resetLink(ana.email);
      expect((await verifications()).filter((row) => row.value === ana.id)).toHaveLength(1);

      expect((await complete({ token: first, password: NEW_PASSWORD })).status).toBe(403);
      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect((await complete({ token: second, password: NEW_PASSWORD })).status).toBe(200);
      // El de Berta sigue valiendo, y cambia la contraseña de Berta y no la de Ana.
      const anaHash = await hashOf(ana.id);
      expect((await complete({ token: other, password: "la-contraseña-de-berta" })).status).toBe(200);
      expect(await hashOf(ana.id)).toBe(anaHash);
      await openSession(berta.email, "la-contraseña-de-berta");
      await openSession(ana.email, NEW_PASSWORD);
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): la contraseña nueva sigue las reglas del asistente y un envío rechazado no gasta el enlace", async () => {
      const ana = await createUser("Ana");
      const token = await resetLink(ana.email);
      for (const password of ["corta-123", "", "x".repeat(129), null]) {
        expect((await complete({ token, password })).status, JSON.stringify(password)).toBe(400);
      }
      expect((await complete({ password: NEW_PASSWORD })).status).toBe(400);
      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect((await me(ana.cookie)).status).toBe(200);
      expect((await complete({ token, password: "0123456789" })).status).toBe(200);
      await openSession(ana.email, "0123456789");
    });

    it("RNF-NUC-02 (límite por IP en el restablecimiento): el undécimo canje desde una IP en 10 minutos recibe 429, también con un enlace válido, que no se gasta", async () => {
      const ana = await createUser("Ana");
      const token = await resetLink(ana.email);
      const ip = freshIp();
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        expect((await complete({ token: `${"C".repeat(41)}${String(attempt).padStart(2, "0")}`, password: NEW_PASSWORD }, { ip })).status, `intento ${attempt}`).toBe(403);
      }
      const blocked = await complete({ token, password: NEW_PASSWORD }, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect((await me(ana.cookie)).status).toBe(200);
      // Desde otra IP, el enlace sigue entero.
      expect((await complete({ token, password: NEW_PASSWORD })).status).toBe(200);
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): un enlace de una cuenta desactivada no vale ni la reactiva, y una contraseña bcrypt heredada queda en scrypt", async () => {
      const off = await createUser("Desactivada");
      const disabledAt = new Date("2026-01-01T00:00:00.000Z");
      await integrationDb().updateTable("core_user").set({ disabledAt }).where("id", "=", off.id).execute();
      const refused = await complete({ token: await resetLink(off.email), password: NEW_PASSWORD });
      expect(refused.status).toBe(403);
      expect(refused.json).toMatchObject({ code: "RESET_LINK_INVALID" });
      expect(await userRow(off.id)).toMatchObject({ disabledAt, isInstanceAdmin: false });
      expect(await hashOf(off.id)).toBe(passwordHash);

      const legacy = await bcrypt.hash(PASSWORD, 4);
      const old = await createUser("Heredada", { hash: legacy });
      await integrationDb().updateTable("core_account").set({ password: legacy }).where("userId", "=", old.id).execute();
      const link = await resetLink(old.email);
      expect(await passwordMarkedChanged(old.id)).toBe(false);
      expect((await complete({ token: link, password: NEW_PASSWORD })).status).toBe(200);
      expect(await passwordMarkedChanged(old.id)).toBe(true);
      expect(isLegacyBcryptHash(String(await hashOf(old.id)))).toBe(false);
      expect((await signIn(old.email, PASSWORD)).status).toBe(401);
      await openSession(old.email, NEW_PASSWORD);

      // Una cuenta que aún no tenía credencial la estrena con el enlace.
      const bare = await createUser("Sin");
      await integrationDb().deleteFrom("core_account").where("userId", "=", bare.id).execute();
      expect((await complete({ token: await resetLink(bare.email), password: NEW_PASSWORD })).status).toBe(200);
      // Nace aquí: su `id` no es el de una fila importada (`cred_<userId>`).
      expect((await integrationDb().selectFrom("core_account").select("id").where("userId", "=", bare.id).executeTakeFirstOrThrow()).id).not.toBe(`cred_${bare.id}`);
      await openSession(bare.email, NEW_PASSWORD);
    });

    it("RF-NUC-13 (restablecer por CLI; sin correo): `fogarr user reset-password` entrega un enlace que funciona, no pide ni muestra contraseñas y no revela nada de un correo sin cuenta", async () => {
      const ana = await createUser("Ana");
      const out: string[] = [];
      const err: string[] = [];
      const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void out.push(args.join(" ")));
      const error = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => void err.push(args.join(" ")));
      const saved = { ...process.env };
      Object.assign(process.env, { FOGARR_URL: "https://casa.cuenta.test", FOGARR_SECRET: SECRET });
      let codes: number[] = [];
      try {
        codes = [await userCommand(["reset-password", ana.email]), await userCommand(["reset-password", "nadie@cuenta.test"]), await userCommand(["reset-password"]), await userCommand(["borrar-todo"])];
      } finally {
        log.mockRestore();
        error.mockRestore();
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        // La orden cierra el pool del proceso al terminar, como en la terminal: el servidor
        // de la prueba se vuelve a arrancar sobre uno nuevo.
        await deps.jobs.stop();
        await start();
      }
      expect(codes).toEqual([0, 1, 3, 3]);
      const link = /https:\/\/casa\.cuenta\.test\/reset-password#token=([A-Za-z0-9_-]{43})(?:\s|$)/.exec(out.join("\n"));
      expect(link, out.join("\n")).not.toBeNull();
      const token = String(link?.[1]);
      // Ni la salida ni los errores llevan un hash de contraseña, ni el sha256 del enlace.
      const everything = [...out, ...err].join("\n");
      expect(everything).not.toContain(String(await hashOf(ana.id)));
      expect(everything).not.toContain(sha256(token));
      expect(err.join("\n")).toContain("nadie@cuenta.test");
      expect((await complete({ token, password: NEW_PASSWORD })).status).toBe(200);
      await openSession(ana.email, NEW_PASSWORD);
    });
  });

  // ------------------------------------------------------------------ CSRF y registros

  describe("protección CSRF y registros", () => {
    it("RNF-NUC-02 (origen de las mutaciones): el perfil y el cambio de contraseña rechazan la cookie de sesión desde otro origen (403) y no cambian nada", async () => {
      const ana = await createUser("Ana");
      const other = await openSession(ana.email);
      const before = await userRow(ana.id);
      const password = { currentPassword: PASSWORD, newPassword: NEW_PASSWORD };
      for (const origin of ["https://otra.web", "https://fogarr.test.otra.web", "null", null]) {
        for (const reply of [await patchMe(ana, { name: "Desde fuera", locale: "en" }, { origin }), await change(ana, password, { origin })]) {
          expect(reply.status, String(origin)).toBe(403);
          expect(reply.json).toMatchObject({ code: origin === null ? "FORBIDDEN" : "WRONG_ADDRESS" });
        }
      }
      // Un formulario de otra web (`text/plain` o `x-www-form-urlencoded`) con la cookie, tampoco.
      for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
        expect((await call("PATCH", "/api/v1/me", JSON.stringify({ name: "Formulario" }), { cookie: ana.cookie, headers: { "content-type": contentType } })).status, contentType).toBe(403);
        expect((await call("POST", "/api/v1/me/password", JSON.stringify(password), { cookie: ana.cookie, headers: { "content-type": contentType } })).status, contentType).toBe(403);
      }
      // Ninguna mutación de la cuenta va por GET.
      expect((await call("GET", `/api/v1/me/password?currentPassword=${PASSWORD}&newPassword=${NEW_PASSWORD}`, undefined, { cookie: ana.cookie })).status).toBe(404);
      expect(await userRow(ana.id)).toEqual(before);
      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect((await me(other)).status).toBe(200);
      // Con `Sec-Fetch-Site: same-origin` cuando el navegador no envía `Origin`, sí.
      expect((await patchMe(ana, { name: "Mismo origen" }, { origin: null, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
    });

    it("RNF-NUC-02 (origen de las mutaciones): el canje del enlace exige el origen propio aunque no haya cookie, solo acepta JSON y un rechazo no gasta el enlace", async () => {
      const ana = await createUser("Ana");
      const token = await resetLink(ana.email);
      const body = { token, password: NEW_PASSWORD };
      for (const origin of ["https://otra.web", "null", null]) {
        expect((await complete(body, { origin })).status, String(origin)).toBe(403);
      }
      for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
        expect((await complete(JSON.stringify(body), { headers: { "content-type": contentType } })).status, contentType).toBe(403);
      }
      expect(await hashOf(ana.id)).toBe(passwordHash);
      expect((await me(ana.cookie)).status).toBe(200);
      expect((await complete(body, { origin: null, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
    });

    it("RNF-NUC-02 (tokens y contraseñas fuera de los registros): ni el enlace, ni su sha256, ni ninguna contraseña aparecen en nada de lo que el servidor registra durante todo el recorrido", async () => {
      const lines: string[] = [];
      const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
      const spies = levels.map((level) =>
        vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
          lines.push(`${level} ${JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value))}`);
        }),
      );
      const ana = await createUser("Ana");
      const wrong = "contraseña-equivocada-única";
      const third = "tercera-contraseña-única";
      let token = "";
      let used = "";
      try {
        await patchMe(ana, { name: "Ana Registrada", image: "🦊", locale: "gl" });
        await change(ana, { currentPassword: wrong, newPassword: NEW_PASSWORD });
        await change(ana, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
        await change(ana, { currentPassword: PASSWORD, newPassword: "corta" });
        await change(ana, { currentPassword: NEW_PASSWORD, newPassword: third }, { origin: "https://otra.web" });
        used = await resetLink(ana.email);
        // La página pública; el token va en el fragmento y no llega, pero tampoco como consulta.
        await call("GET", "/reset-password", undefined);
        await call("GET", `/reset-password?token=${used}`, undefined);
        await complete({ token: used, password: third });
        await complete({ token: used, password: third });
        token = await resetLink(ana.email);
        await complete({ token, password: "corta" });
        await complete({ token, password: third }, { origin: "https://otra.web" });
        await call("POST", `/api/v1/password-reset?token=${token}`, { token: "no-es-un-token", password: third });
        const ip = freshIp();
        for (let attempt = 0; attempt < 11; attempt += 1) await complete({ token: "D".repeat(43), password: third }, { ip });
        await complete({ token, password: third }, { ip });
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      // La captura funciona: están las peticiones y los rechazos por CSRF…
      expect(lines.some((line) => line.includes("/api/v1/me/password"))).toBe(true);
      expect(lines.some((line) => line.includes("/api/v1/password-reset"))).toBe(true);
      expect(lines.some((line) => line.startsWith("warn") && line.includes("CSRF"))).toBe(true);
      // …y nada secreto está en ninguna línea.
      const secrets = [token, used, sha256(token), sha256(used), PASSWORD, NEW_PASSWORD, wrong, third, String(await hashOf(ana.id)), passwordHash];
      expect(lines.filter((line) => secrets.some((secret) => line.includes(secret)))).toEqual([]);
    });
  });
});
