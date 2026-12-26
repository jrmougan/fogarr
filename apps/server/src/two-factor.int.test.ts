import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword, settleTwoFactorFailures, TWO_FACTOR_FAILURE_ALERT, TWO_FACTOR_FAILURE_RETENTION_MS } from "@/core/auth";
import { reportTwoFactorFailure } from "@/core/auth/two-factor/failure-alert";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { runCleanup } from "@/core/maintenance";
import * as notifications from "@/core/notifications";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createPasswordReset, disableTwoFactorByEmail, TWO_FACTOR_PENDING_MS } from "@/core/users";
import { registry } from "@/modules/registry";
import { userCommand } from "../scripts/user";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { withoutGenerated } from "@/core/testing/generated";

// Segundo factor (RF-NUC-15) de extremo a extremo contra PostgreSQL REAL: la API propia para
// gestionarlo y `/api/auth/*` para el segundo paso. Los códigos se calculan aquí a partir del
// base32 que recibe el usuario, como los calcularía su aplicación de autenticación.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";
const SECRET = "int-0123456789abcdef0123456789abcdef0123456789";
const STEP_MS = 30_000;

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
  bearer?: string;
}
interface User {
  id: string;
  email: string;
  cookie: string;
}
interface Protected extends User {
  /** Base32, como se teclea en la aplicación de autenticación. */
  secret: string;
  recoveryCodes: string[];
  /** Código con el que se confirmó la activación: ya gastado. */
  usedCode: string;
}

function keyOf(base32: string): Buffer {
  let bits = "";
  for (const symbol of base32) bits += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(symbol).toString(2).padStart(5, "0");
  return Buffer.from((bits.match(/[01]{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}
/** HOTP calculado desde el base32, sin usar el código del servidor. */
function codeFor(base32: string, offset = 0): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / STEP_MS) + offset));
  const digest = createHmac("sha1", keyOf(base32)).update(counter).digest();
  const start = digest.readUInt8(19) & 15;
  return String((digest.readUInt32BE(start) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** Un código que no vale ahora ni en los intervalos vecinos. */
function wrongCode(base32: string): string {
  const near = [-2, -1, 0, 1, 2].map((offset) => codeFor(base32, offset));
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find((code) => !near.includes(code)) as string;
}

describe.skipIf(!integrationDatabaseAvailable())("segundo factor (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let passwordHash = "";
  let counter = 0;
  const freshIp = () => {
    counter += 1;
    return `10.1.${Math.floor(counter / 250)}.${counter % 250}`;
  };
  const db = () => integrationDb();

  async function start(): Promise<void> {
    deps = await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true" }));
    app = createApp(deps);
  }
  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_two_factor");
    await start();
    passwordHash = await hashPassword(PASSWORD);
  });
  afterAll(async () => {
    await settleTwoFactorFailures();
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    if (options.bearer) headers["authorization"] = `Bearer ${options.bearer}`;
    const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers, setCookies: response.headers.getSetCookie() };
  }
  /** Cookies VIVAS de la respuesta (las que se borran no cuentan), como las mandaría el navegador. */
  const cookiesOf = (reply: Reply) =>
    reply.setCookies
      .filter((cookie) => !/Max-Age=0(?:;|$)/i.test(cookie))
      .map((cookie) => cookie.split(";")[0] as string)
      .join("; ");
  const hasSession = (reply: Reply) => cookiesOf(reply).includes(`${SESSION}=`);
  const signIn = (email: string, password = PASSWORD, options: CallOptions = {}) => call("POST", "/api/auth/sign-in/email", { email, password }, options);
  const verifyTotp = (cookie: string, code: string, options: CallOptions = {}) => call("POST", "/api/auth/two-factor/verify-totp", { code }, { cookie, ...options });
  const verifyRecovery = (cookie: string, code: string) => call("POST", "/api/auth/two-factor/verify-backup-code", { code }, { cookie });
  const security = (options: CallOptions) => call("GET", "/api/v1/me/security", undefined, options);
  const startFactor = (options: CallOptions, password = PASSWORD) => call("POST", "/api/v1/me/two-factor", { password }, options);
  const confirm = (options: CallOptions, code: string) => call("POST", "/api/v1/me/two-factor/confirm", { code }, options);
  const disable = (options: CallOptions, code: string, password = PASSWORD) => call("POST", "/api/v1/me/two-factor/disable", { password, code }, options);
  const regenerate = (options: CallOptions, code: string, password = PASSWORD) => call("POST", "/api/v1/me/two-factor/recovery-codes", { password, code }, options);
  const isAlive = async (cookie: string) => (await call("GET", "/api/v1/me", undefined, { cookie })).status === 200;

  const factorOf = (userId: string) => db().selectFrom("core_two_factor").selectAll().where("userId", "=", userId).executeTakeFirst();
  const patchFactor = (userId: string, values: Record<string, unknown>) => db().updateTable("core_two_factor").set(values).where("userId", "=", userId).execute();
  /** Como si hubiera pasado el tiempo: el código de ahora vuelve a ser nuevo. */
  const forgetUsedCode = (userId: string) => patchFactor(userId, { lastUsedStep: null });
  const sessionCount = async (userId: string) => (await db().selectFrom("core_session").select("id").where("userId", "=", userId).execute()).length;
  const challengeCount = async (userId: string) =>
    (await db().selectFrom("core_verification").select("id").where("value", "=", userId).where("identifier", "like", "2fa-%").execute()).length;
  const eventsOf = async (userId: string) =>
    (await db().selectFrom("core_security_event").select(["kind", "detail"]).where("userId", "=", userId).where("kind", "like", "twoFactor.%").where("kind", "not in", ["twoFactor.codeFailed", "twoFactor.failuresAlerted"]).orderBy("createdAt").execute());
  const kindsOf = async (userId: string) => (await eventsOf(userId)).map((event) => event.kind);
  const expectCode = (reply: Reply, status: number, code: string) => {
    expect(reply.status, reply.text).toBe(status);
    expect(reply.json).toMatchObject({ code });
  };

  async function createUser(): Promise<User> {
    const id = createId();
    const email = `ana-${(counter += 1)}@factor.test`;
    await db().insertInto("core_user").values({ id, name: "Ana", email, locale: "es" }).execute();
    await db().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    const reply = await signIn(email);
    expect(hasSession(reply), reply.text).toBe(true);
    return { id, email, cookie: cookiesOf(reply) };
  }
  async function createProtected(): Promise<Protected> {
    const user = await createUser();
    const started = await startFactor(user);
    expect(started.status, started.text).toBe(201);
    const secret = String(started.json?.["secret"]);
    const usedCode = codeFor(secret);
    const confirmed = await confirm(user, usedCode);
    expect(confirmed.status, confirmed.text).toBe(200);
    return { ...user, secret, usedCode, recoveryCodes: confirmed.json?.["recoveryCodes"] as string[] };
  }
  /** Primer paso: contraseña correcta. Devuelve la cookie del reto. */
  async function challengeFor(user: User, password = PASSWORD): Promise<string> {
    const reply = await signIn(user.email, password);
    expect(reply.json, reply.text).toMatchObject({ twoFactorRedirect: true });
    return cookiesOf(reply);
  }

  // ------------------------------------------------------------------ Activar y entrar

  describe("activar y entrar en dos pasos", () => {
    it("RF-NUC-15 (activar): hasta confirmar un código no protege nada; al confirmarlo entrega 10 códigos una vez, cierra las demás sesiones y lo anota", async () => {
      const ana = await createUser();
      const other = cookiesOf(await signIn(ana.email));
      expect((await security(ana)).json).toEqual({ email: { address: ana.email, verified: false, pendingAddress: null }, hasPassword: true, twoFactor: { enabled: false, recoveryCodesLeft: 0 }, sso: { available: false, linked: false } });

      const started = await startFactor(ana);
      expect(started.status, started.text).toBe(201);
      const secret = String(started.json?.["secret"]);
      expect(String(started.json?.["otpauthUri"])).toContain(`secret=${secret}&issuer=fogarr`);
      // Pendiente: se sigue entrando solo con la contraseña.
      expect(hasSession(await signIn(ana.email))).toBe(true);
      expect((await security(ana)).json).toMatchObject({ twoFactor: { enabled: false } });

      expectCode(await confirm(ana, wrongCode(secret)), 403, "TWO_FACTOR_CODE_INVALID");
      const confirmed = await confirm(ana, codeFor(secret));
      expect(confirmed.status, confirmed.text).toBe(200);
      expect(confirmed.json).toMatchObject({ revokedSessions: 2 });
      expect(new Set(confirmed.json?.["recoveryCodes"] as string[]).size).toBe(10);
      expect(await isAlive(ana.cookie)).toBe(true);
      expect(await isAlive(other)).toBe(false);
      expect((await security(ana)).json).toMatchObject({ twoFactor: { enabled: true, recoveryCodesLeft: 10 } });
      expect(await kindsOf(ana.id)).toEqual(["twoFactor.enabled"]);

      expectCode(await startFactor(ana), 409, "TWO_FACTOR_ALREADY_ENABLED");
      expectCode(await confirm(ana, codeFor(secret, 1)), 409, "TWO_FACTOR_NOT_STARTED");
      expect((await factorOf(ana.id))?.verified).toBe(true);
    });

    it("RF-NUC-15 (segundo paso), RF-NUC-83: con el reto pendiente no se leen ni se completan recordatorios; con el código, sí", async () => {
      const ana = await createProtected();
      const home = await call("POST", "/api/v1/households", { name: "Casa", type: "HOME", timezone: "Europe/Madrid", currency: "EUR", locale: "es" }, ana);
      expect(home.status, home.text).toBe(201);
      const path = `/api/v1/households/${String(home.json?.["id"])}/reminders`;
      const created = await call("POST", path, { title: "Revisar la caldera", dueDate: "2027-01-10" }, ana);
      expect(created.status, created.text).toBe(201);
      const complete = `${path}/${String(created.json?.["id"])}/complete`;

      const challenge = await challengeFor(ana);
      expect((await call("GET", path, undefined, { cookie: challenge })).status).toBe(401);
      expect((await call("POST", complete, {}, { cookie: challenge })).status).toBe(401);
      const entered = await verifyTotp(challenge, codeFor(ana.secret, 1));
      expect((await call("POST", complete, {}, { cookie: cookiesOf(entered) })).status).toBe(200);
    });

    it("RF-NUC-15 (entrar): la contraseña sola no abre sesión ni da una cookie que sirva; con el código, sí", async () => {
      const ana = await createProtected();
      const first = await signIn(ana.email);
      expect(first.status).toBe(200);
      expect(first.json).toMatchObject({ twoFactorRedirect: true });
      expect(hasSession(first)).toBe(false);
      expect(first.text).not.toContain("token");
      expect(await sessionCount(ana.id)).toBe(1);
      expect(await isAlive(cookiesOf(first))).toBe(false);

      // Con espacio en medio, como lo enseñan las aplicaciones.
      const code = codeFor(ana.secret, 1);
      const second = await verifyTotp(cookiesOf(first), `${code.slice(0, 3)} ${code.slice(3)}`);
      expect(second.status, second.text).toBe(200);
      expect(await isAlive(cookiesOf(second))).toBe(true);
      // El reto se gasta con la sesión.
      await forgetUsedCode(ana.id);
      expect((await verifyTotp(cookiesOf(first), codeFor(ana.secret))).status).toBe(401);
    });

    it("RF-NUC-15 (activar): sustituir un secreto pendiente invalida el anterior y uno de más de 15 minutos no se puede confirmar", async () => {
      const ana = await createUser();
      const old = String((await startFactor(ana)).json?.["secret"]);
      const current = String((await startFactor(ana)).json?.["secret"]);
      expect(current).not.toBe(old);
      expectCode(await confirm(ana, codeFor(old)), 403, "TWO_FACTOR_CODE_INVALID");
      await patchFactor(ana.id, { updatedAt: new Date(Date.now() - TWO_FACTOR_PENDING_MS) });
      expectCode(await confirm(ana, codeFor(current)), 409, "TWO_FACTOR_NOT_STARTED");
      expect(hasSession(await signIn(ana.email))).toBe(true);
    });

    it("RF-NUC-15 (activar): exige la contraseña, y una cuenta sin contraseña no puede", async () => {
      const ana = await createUser();
      expectCode(await startFactor(ana, "no-es-esta"), 403, "PASSWORD_INCORRECT");
      expect(await factorOf(ana.id)).toBeUndefined();
      await db().updateTable("core_account").set({ password: null }).where("userId", "=", ana.id).execute();
      expectCode(await startFactor(ana), 409, "PASSWORD_NOT_SET");
      expect((await security(ana)).json).toMatchObject({ hasPassword: false });
    });

    it("RF-NUC-15 (activar): un inicio y una confirmación simultáneos nunca dejan pisado un factor activo", async () => {
      const ana = await createUser();
      const secret = String((await startFactor(ana)).json?.["secret"]);
      const [confirmed, restarted] = await Promise.all([confirm(ana, codeFor(secret)), startFactor(ana)]);
      // O gana la confirmación (y el inicio recibe 409) o gana el inicio (y el código ya no vale).
      expect([confirmed.status, restarted.status]).toSatisfy((pair: number[]) => ["200,409", "403,201"].includes(pair.join()));
      const user = await db().selectFrom("core_user").select("twoFactorEnabled").where("id", "=", ana.id).executeTakeFirstOrThrow();
      expect((await factorOf(ana.id))?.verified).toBe(user.twoFactorEnabled);
    });
  });

  // ------------------------------------------------------------------ Un solo uso y límites

  describe("códigos de un solo uso, intentos y bloqueo", () => {
    it("RF-NUC-15 (un solo uso): un código ya usado no vale otra vez, ni el de la activación ni el de un inicio de sesión, ni uno anterior", async () => {
      const ana = await createProtected();
      expect((await verifyTotp(await challengeFor(ana), ana.usedCode)).status).toBe(401);
      const code = codeFor(ana.secret, 1);
      expect((await verifyTotp(await challengeFor(ana), code)).status).toBe(200);
      expect((await verifyTotp(await challengeFor(ana), code)).status).toBe(401);
      expect((await verifyTotp(await challengeFor(ana), codeFor(ana.secret))).status).toBe(401);
      // Tampoco para quitar el factor.
      expectCode(await disable(ana, code), 403, "TWO_FACTOR_CODE_INVALID");
    });

    it("RF-NUC-15 (un solo uso): dos peticiones simultáneas con el mismo código abren una sola sesión", async () => {
      const ana = await createProtected();
      const challenges = [await challengeFor(ana), await challengeFor(ana), await challengeFor(ana)];
      const before = await sessionCount(ana.id);
      const code = codeFor(ana.secret, 1);
      const replies = await Promise.all(challenges.map((cookie) => verifyTotp(cookie, code)));
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 401, 401]);
      expect(await sessionCount(ana.id)).toBe(before + 1);
    });

    it("RF-NUC-15 (intentos): tras 5 fallos el reto muere, también para el código correcto", async () => {
      const ana = await createProtected();
      const challenge = await challengeFor(ana);
      for (let attempt = 1; attempt <= 5; attempt += 1) expect((await verifyTotp(challenge, wrongCode(ana.secret))).status, `intento ${attempt}`).toBe(401);
      const sixth = await verifyTotp(challenge, codeFor(ana.secret, 1));
      expect(sixth.status).toBe(400);
      expect(hasSession(sixth)).toBe(false);
      expect((await verifyTotp(challenge, codeFor(ana.secret, 1))).status).toBe(401);
    });

    it("RF-NUC-15 (bloqueo): 10 fallos seguidos, entre varios retos y repitiendo códigos usados, bloquean la cuenta 15 minutos sin gastar el código correcto", async () => {
      const ana = await createProtected();
      for (let round = 0; round < 2; round += 1) {
        const challenge = await challengeFor(ana);
        for (let attempt = 0; attempt < 4; attempt += 1) await verifyTotp(challenge, wrongCode(ana.secret));
        // Un código ya usado cuenta como fallo, y uno de recuperación inventado también.
        await (round === 0 ? verifyTotp(challenge, ana.usedCode) : verifyRecovery(challenge, "AAAA-AAAA-AAAA-AAAA"));
      }
      const locked = await factorOf(ana.id);
      expect(locked?.failedVerificationCount).toBe(10);
      expect(Math.round(((locked?.lockedUntil?.getTime() ?? 0) - Date.now()) / 60_000)).toBe(15);

      const challenge = await challengeFor(ana);
      const code = codeFor(ana.secret, 1);
      const rejected = await verifyTotp(challenge, code);
      expect(rejected.status).toBe(429);
      expect(hasSession(rejected)).toBe(false);
      expect((await verifyRecovery(challenge, ana.recoveryCodes[0] as string)).status).toBe(429);
      expect((await factorOf(ana.id))?.lastUsedStep).toBe(locked?.lastUsedStep);
      // Pasado el bloqueo, el mismo código entra.
      await patchFactor(ana.id, { lockedUntil: new Date(Date.now() - 1000) });
      expect((await verifyTotp(challenge, code)).status).toBe(200);
      expect(await factorOf(ana.id)).toMatchObject({ failedVerificationCount: 0, lockedUntil: null });
    });

    it("RF-NUC-15 (bloqueo, en paralelo): 40 códigos a la vez, cada uno con su reto y su IP, no pasan de 15 evaluados, y el correcto ya no entra", async () => {
      const ana = await createProtected();
      const challenges = await Promise.all(Array.from({ length: 40 }, () => challengeFor(ana)));
      const last = await challengeFor(ana);
      const before = await sessionCount(ana.id);
      const replies = await Promise.all(challenges.map((cookie, index) => (index % 2 ? verifyTotp(cookie, wrongCode(ana.secret)) : verifyRecovery(cookie, "AAAA-AAAA-AAAA-AAAA"))));
      const evaluated = replies.filter((reply) => reply.status !== 429);
      expect(evaluated.length).toBeLessThanOrEqual(15);
      expect(replies.length - evaluated.length).toBeGreaterThanOrEqual(25);
      // Aunque se levante el bloqueo del plugin, el cupo de la cuenta sigue gastado.
      await patchFactor(ana.id, { lockedUntil: null, failedVerificationCount: 0 });
      const locked = await verifyTotp(last, codeFor(ana.secret, 1));
      expect(locked.status).toBe(429);
      expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(cookiesOf(locked)).toBe("");
      // Insistir no alarga la espera: los rechazos no suman más allá del cupo.
      const counters = await db().selectFrom("core_rate_limit").select("count").where("key", "=", `two-factor-user:${ana.id}`).execute();
      expect(Math.max(...counters.map(({ count }) => count))).toBeLessThanOrEqual(16);
      expect(await sessionCount(ana.id)).toBe(before);
    });

    it("RF-NUC-15 (límite por IP): el undécimo código desde una IP en 5 minutos recibe 429 aunque sea correcto", async () => {
      const ana = await createProtected();
      const ip = freshIp();
      for (let attempt = 1; attempt <= 10; attempt += 1) expect((await verifyTotp("", "000000", { ip })).status, `intento ${attempt}`).toBe(401);
      const blocked = await verifyTotp(await challengeFor(ana), codeFor(ana.secret, 1), { ip });
      expectCode(blocked, 429, "RATE_LIMITED");
      expect(blocked.headers.get("retry-after")).not.toBeNull();
    });

    it("RF-NUC-15 (límite por usuario): activar, confirmar, quitar y regenerar comparten 10 intentos, acierten o no", async () => {
      const ana = await createUser();
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const reply = await [() => startFactor(ana), () => confirm(ana, "abcdef"), () => disable(ana, "abcdef"), () => regenerate(ana, "abcdef")][attempt % 4]?.();
        expect(reply?.status, `intento ${attempt + 1}`).not.toBe(429);
      }
      for (const reply of [await startFactor(ana), await confirm(ana, "abcdef"), await disable(ana, "abcdef"), await regenerate(ana, "abcdef")]) {
        expectCode(reply, 429, "RATE_LIMITED");
      }
    });
  });

  // ------------------------------------------------------------------ Códigos de recuperación y reposo

  describe("códigos de recuperación y datos guardados", () => {
    it("RF-NUC-15 (códigos de recuperación): cada uno abre una sesión UNA vez, aunque se usen dos a la vez, y queda anotado", async () => {
      const ana = await createProtected();
      const [first, second] = ana.recoveryCodes as [string, string];
      const entered = await verifyRecovery(await challengeFor(ana), first.replaceAll("-", "").toLowerCase());
      expect(entered.status, entered.text).toBe(200);
      const cookie = cookiesOf(entered);
      expect((await security({ cookie })).json).toMatchObject({ twoFactor: { recoveryCodesLeft: 9 } });
      expect((await verifyRecovery(await challengeFor(ana), first)).status).toBe(401);

      const challenges = [await challengeFor(ana), await challengeFor(ana)];
      const replies = await Promise.all(challenges.map((challenge) => verifyRecovery(challenge, second)));
      expect(replies.filter(hasSession)).toHaveLength(1);
      expect(await kindsOf(ana.id)).toEqual(["twoFactor.enabled", "twoFactor.recoveryCodeUsed", "twoFactor.recoveryCodeUsed"]);
    });

    it("RF-NUC-15 (en reposo): el secreto se guarda cifrado y de los códigos solo hay hashes, que no sirven para entrar; tampoco salen en los registros", async () => {
      const lines: string[] = [];
      const spies = (["error", "warn", "info", "debug"] as const).map((level) =>
        vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => void lines.push(JSON.stringify(args))) as never),
      );
      try {
        const ana = await createProtected();
        const row = await factorOf(ana.id);
        const raw = keyOf(ana.secret);
        for (const secret of [ana.secret, raw.toString("utf8"), raw.toString("hex"), ...ana.recoveryCodes, ...ana.recoveryCodes.map((code) => code.replaceAll("-", ""))]) expect(JSON.stringify(row)).not.toContain(secret);
        expect(row?.secret).toMatch(/^[0-9a-f]{100,}$/);
        const hashes = JSON.parse(row?.backupCodes ?? "") as string[];
        expect(hashes).toHaveLength(10);
        for (const hash of hashes) expect(hash).toMatch(/^rc1_[A-Za-z0-9_-]{43}$/);

        expect((await verifyRecovery(await challengeFor(ana), hashes[0] as string)).status).toBe(401);
        expect((await verifyRecovery(await challengeFor(ana), ana.recoveryCodes[0] as string)).status).toBe(200);
        // La lista que reescribe el plugin sigue siendo solo de hashes.
        expect(JSON.parse((await factorOf(ana.id))?.backupCodes ?? "")).toEqual(hashes.slice(1));
        const logged = lines.join("\n");
        for (const secret of [ana.secret, raw.toString("utf8"), ...ana.recoveryCodes]) expect(logged).not.toContain(secret);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });

    it("RF-NUC-15 (regenerar): con contraseña y código sustituye todos los códigos; los anteriores dejan de valer", async () => {
      const ana = await createProtected();
      expectCode(await regenerate(ana, codeFor(ana.secret, 1), "no-es-esta"), 403, "PASSWORD_INCORRECT");
      expectCode(await regenerate(ana, wrongCode(ana.secret)), 403, "TWO_FACTOR_CODE_INVALID");
      const reply = await regenerate(ana, codeFor(ana.secret, 1));
      expect(reply.status, reply.text).toBe(200);
      const fresh = reply.json?.["recoveryCodes"] as string[];
      expect(fresh).toHaveLength(10);
      expect((await verifyRecovery(await challengeFor(ana), ana.recoveryCodes[0] as string)).status).toBe(401);
      expect((await verifyRecovery(await challengeFor(ana), fresh[0] as string)).status).toBe(200);
      // También con uno de recuperación, que se va con la lista.
      expect((await regenerate(ana, fresh[1] as string)).status).toBe(200);
      expectCode(await regenerate(ana, fresh[2] as string), 403, "TWO_FACTOR_CODE_INVALID");
      expect((await kindsOf(ana.id)).filter((kind) => kind === "twoFactor.recoveryCodesRegenerated")).toHaveLength(2);
    });
  });

  // ------------------------------------------------------------------ Quitarlo y quién puede

  describe("quitar el segundo factor y quién puede gestionarlo", () => {
    it("RF-NUC-15 (quitar): la contraseña sola o el código solo no bastan; con los dos se quita y se vuelve a entrar con la contraseña", async () => {
      const ana = await createProtected();
      const noCode = await call("POST", "/api/v1/me/two-factor/disable", { password: PASSWORD }, ana);
      expect(noCode.status).toBe(400);
      expectCode(await disable(ana, wrongCode(ana.secret)), 403, "TWO_FACTOR_CODE_INVALID");
      expectCode(await disable(ana, codeFor(ana.secret, 1), "no-es-esta"), 403, "PASSWORD_INCORRECT");
      expect((await factorOf(ana.id))?.verified).toBe(true);

      await challengeFor(ana);
      const done = await disable(ana, codeFor(ana.secret, 1));
      expect(done.status, done.text).toBe(200);
      expect(await factorOf(ana.id)).toBeUndefined();
      expect(await challengeCount(ana.id)).toBe(0);
      expect(hasSession(await signIn(ana.email))).toBe(true);
      expect(await eventsOf(ana.id)).toMatchObject([{ kind: "twoFactor.enabled" }, { kind: "twoFactor.disabled", detail: { method: "totp" } }]);
      expectCode(await disable(ana, "123456"), 409, "TWO_FACTOR_NOT_ENABLED");
    });

    it("RF-NUC-15 (quitar): también con un código de recuperación", async () => {
      const ana = await createProtected();
      expect((await disable(ana, ana.recoveryCodes[3] as string)).status).toBe(200);
      expect((await security(ana)).json).toMatchObject({ twoFactor: { enabled: false, recoveryCodesLeft: 0 } });
    });

    it("RF-NUC-15 (rutas cerradas): las rutas de gestión de Better Auth responden 404, también con sesión", async () => {
      const ana = await createProtected();
      for (const route of ["enable", "disable", "get-totp-uri", "generate-backup-codes", "send-otp", "verify-otp", "view-backup-codes"]) {
        expect((await call("POST", `/api/auth/two-factor/${route}`, { password: PASSWORD, userId: ana.id }, ana)).status, route).toBe(404);
      }
      expect((await factorOf(ana.id))?.verified).toBe(true);
    });

    it("RF-NUC-15 (solo sesión web): un dispositivo y una clave de API reciben 403 en todo, y activarlo no los revoca", async () => {
      const ana = await createUser();
      const pairing = await call("POST", "/api/v1/devices/pairings", {}, ana);
      const device = await call("POST", "/api/v1/devices/token", { grant: "pairing_code", code: pairing.json?.["code"], device: { name: "Móvil", platform: "ANDROID" } });
      const key = await call("POST", "/api/v1/me/api-keys", { name: "Copias" }, ana);
      const bearers = [String(device.json?.["accessToken"]), String(key.json?.["key"])];
      const secret = String((await startFactor(ana)).json?.["secret"]);
      for (const bearer of bearers) {
        for (const reply of [
          await security({ bearer }),
          await startFactor({ bearer }),
          await confirm({ bearer }, codeFor(secret)),
          await disable({ bearer }, codeFor(secret)),
          await regenerate({ bearer }, codeFor(secret)),
        ]) {
          expectCode(reply, 403, "FORBIDDEN");
        }
      }
      expect((await confirm(ana, codeFor(secret))).status).toBe(200);
      for (const bearer of bearers) expect((await call("GET", "/api/v1/me", undefined, { bearer })).status).toBe(200);
    });

    it("RF-NUC-15, RF-NUC-143: la clave de API de una cuenta con segundo factor sigue valiendo en MCP, también la creada después de activarlo; con el reto pendiente no se crea ninguna", async () => {
      const ana = await createUser();
      const createKey = (options: CallOptions) => call("POST", "/api/v1/me/api-keys", { name: "Asistente" }, options);
      const ping = async (bearer: string) => {
        const reply = await app.request("/api/mcp", {
          method: "POST",
          headers: { "x-forwarded-for": freshIp(), authorization: `Bearer ${bearer}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "core_ping", arguments: {} } }),
        });
        const body = (await reply.json()) as { result?: { content: Array<{ text: string }> } };
        return { status: reply.status, userId: body.result ? (JSON.parse(body.result.content[0]?.text ?? "{}") as { user?: { id: string } }).user?.id : undefined };
      };
      const before = String((await createKey(ana)).json?.["key"]);
      const secret = String((await startFactor(ana)).json?.["secret"]);
      expect((await confirm(ana, codeFor(secret))).status).toBe(200);
      expect(await ping(before)).toEqual({ status: 200, userId: ana.id });

      // La contraseña sola no basta para hacerse con una clave.
      const challenge = cookiesOf(await signIn(ana.email));
      expect((await createKey({ cookie: challenge })).status).toBe(401);
      await forgetUsedCode(ana.id);
      const session = cookiesOf(await verifyTotp(challenge, codeFor(secret)));
      const after = await createKey({ cookie: session });
      expect(after.status, after.text).toBe(201);
      expect(await ping(String(after.json?.["key"]))).toEqual({ status: 200, userId: ana.id });
    });
  });

  // ------------------------------------------------------------------ Contraseña y CLI

  // ------------------------------------------------------------------ Aviso al titular

  describe("aviso al titular por códigos fallidos", () => {
    const DAY_MS = 24 * 60 * 60_000;
    const { failures, windowDays, cooldownDays } = TWO_FACTOR_FAILURE_ALERT;
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

    async function addHousehold(user: User, type: "PERSONAL" | "HOME"): Promise<string> {
      const id = createId();
      await db().insertInto("core_household").values({ id, name: "Hogar", type, timezone: "Europe/Madrid", createdByUserId: user.id }).execute();
      await db().insertInto("core_member").values({ id: createId(), householdId: id, userId: user.id, displayName: "Ana", role: "OWNER" }).execute();
      return id;
    }
    async function createOwner(): Promise<Protected & { personal: string }> {
      const user = await createProtected();
      return { ...user, personal: await addHousehold(user, "PERSONAL") };
    }
    /** Fallos anotados en otro momento, como los deja el servidor. */
    const pastFailures = (userId: string, count: number, at: (index: number) => Date) =>
      db()
        .insertInto("core_security_event")
        .values(Array.from({ length: count }, (_, index) => ({ id: createId(), userId, kind: "twoFactor.codeFailed", createdAt: at(index) })))
        .execute();
    const recorded = async (userId: string, kind = "twoFactor.codeFailed") => {
      await settleTwoFactorFailures();
      return db().selectFrom("core_security_event").selectAll().where("userId", "=", userId).where("kind", "=", kind).orderBy("createdAt").execute();
    };
    const noticesOf = async (userId: string) => {
      await settleTwoFactorFailures();
      return db()
        .selectFrom("core_notification as n")
        .innerJoin("core_member as m", "m.id", "n.recipientMemberId")
        .selectAll("n")
        .where("m.userId", "=", userId)
        .where("n.type", "=", "core.account.twoFactorFailures")
        .execute();
    };
    const fail = async (user: Protected) => verifyTotp(await challengeFor(user), wrongCode(user.secret));

    it("RF-NUC-15 (aviso): un fallo por debajo del umbral no avisa, y el que llega a él deja UN aviso en el hogar personal que lleva a Seguridad, sin IP ni códigos", async () => {
      const ana = await createOwner();
      const home = await addHousehold(ana, "HOME");
      await pastFailures(ana.id, failures - 2, () => daysAgo(1));
      const before = await fail(ana);
      expect(before.status).toBe(401);
      expect(await recorded(ana.id)).toHaveLength(failures - 1);
      expect(await noticesOf(ana.id)).toHaveLength(0);

      const ip = freshIp();
      const code = wrongCode(ana.secret);
      const at = await verifyTotp(await challengeFor(ana), code, { ip });
      const [notice, ...rest] = await noticesOf(ana.id);
      expect(rest).toHaveLength(0);
      expect(notice).toMatchObject({ householdId: ana.personal, readAt: null, params: { count: failures, days: windowDays } });
      // Quien prueba no nota nada: la respuesta es la misma que sin aviso.
      expect([at.status, at.text, at.setCookies]).toEqual([before.status, before.text, before.setCookies]);
      expect([...at.headers.keys()].sort()).toEqual([...before.headers.keys()].sort());

      const inbox = await call("GET", `/api/v1/households/${ana.personal}/notifications`, undefined, ana);
      expect(inbox.status, inbox.text).toBe(200);
      const [item] = (inbox.json?.["items"] ?? []) as Record<string, unknown>[];
      expect(item).toMatchObject({ title: "Códigos de verificación incorrectos", path: "/account/security" });
      expect(item?.["body"]).toContain(`al menos ${failures} códigos`);
      expect(item?.["body"]).toContain("contraseña");
      for (const secret of [ip, code, ana.secret, ana.email]) expect(withoutGenerated(inbox.text)).not.toContain(secret);
      const history = JSON.stringify([await recorded(ana.id), await recorded(ana.id, "twoFactor.failuresAlerted"), notice]);
      for (const secret of [ip, `"${code}"`, ana.secret]) expect(history).not.toContain(secret);
      expect((await call("GET", `/api/v1/households/${home}/notifications`, undefined, ana)).json).toMatchObject({ items: [] });
    });

    it("RF-NUC-15 (aviso, goteo lento): un intento cada tres días, sin bloquear nunca y con inicios de sesión correctos por medio, acaba avisando", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, failures - 1, (index) => daysAgo(index * 3 + 2));
      expect((await verifyTotp(await challengeFor(ana), codeFor(ana.secret, 1))).status).toBe(200);
      expect(await noticesOf(ana.id)).toHaveLength(0);
      const reply = await verifyRecovery(await challengeFor(ana), "AAAA-AAAA-AAAA-AAAA");
      expect(reply.status).toBe(401);
      expect(await noticesOf(ana.id)).toHaveLength(1);
      expect((await recorded(ana.id)).at(-1)?.detail).toEqual({ method: "recoveryCode" });
      expect((await factorOf(ana.id))?.lockedUntil).toBeNull();
    });

    it("RF-NUC-15 (aviso, despiste): los fallos de hace más de un mes no cuentan", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, 50, () => daysAgo(windowDays + 1));
      await fail(ana);
      expect(await noticesOf(ana.id)).toHaveLength(0);
    });

    it("RF-NUC-15 (aviso, cadencia): como mucho uno por periodo; después hacen falta otros tantos fallos nuevos", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, failures - 1, () => daysAgo(0.5));
      await fail(ana);
      expect(await noticesOf(ana.id)).toHaveLength(1);
      /** Como si hubieran pasado los días: retrasa todo lo anotado, fallos y aviso. */
      const passDays = async (days: number) => {
        for (const event of [...(await recorded(ana.id)), ...(await recorded(ana.id, "twoFactor.failuresAlerted"))]) {
          await db().updateTable("core_security_event").set({ createdAt: new Date(event.createdAt.getTime() - days * DAY_MS) }).where("id", "=", event.id).execute();
        }
      };

      // Dentro del periodo no se repite (la prueba en paralelo pasa varias veces del umbral).
      await passDays(cooldownDays - 1);
      await pastFailures(ana.id, failures - 3, () => daysAgo(0.5));
      await fail(ana);
      expect(await noticesOf(ana.id)).toHaveLength(1);
      // Pasado el periodo: 9 nuevos no bastan (los 10 ya avisados no suman); el décimo, sí.
      await passDays(2);
      await fail(ana);
      expect(await recorded(ana.id)).toHaveLength(2 * failures - 1);
      expect(await noticesOf(ana.id)).toHaveLength(1);
      await fail(ana);
      expect(await noticesOf(ana.id)).toHaveLength(2);
    });

    it("RF-NUC-15 (aviso, cadencia): pasado el periodo, los fallos que ya se avisaron no vuelven a sumar", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, failures, () => daysAgo(cooldownDays + 2));
      await db().insertInto("core_security_event").values({ id: createId(), userId: ana.id, kind: "twoFactor.failuresAlerted", createdAt: daysAgo(cooldownDays + 1) }).execute();
      await fail(ana);
      expect(await noticesOf(ana.id)).toHaveLength(0);
    });

    it("RF-NUC-15 (aviso, en paralelo): 15 fallos simultáneos por encima del umbral dejan un solo aviso, y un 429 no se anota", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, failures - 1, () => daysAgo(1));
      const challenges = await Promise.all(Array.from({ length: 25 }, () => challengeFor(ana)));
      const replies = await Promise.all(challenges.map((cookie) => verifyTotp(cookie, wrongCode(ana.secret))));
      const evaluated = replies.filter((reply) => reply.status === 401).length;
      expect(evaluated).toBeGreaterThan(1);
      expect(evaluated).toBeLessThanOrEqual(15);
      expect(await recorded(ana.id)).toHaveLength(failures - 1 + evaluated);
      expect(await noticesOf(ana.id)).toHaveLength(1);
      expect(await recorded(ana.id, "twoFactor.failuresAlerted")).toHaveLength(1);
    });

    it("RF-NUC-15 (aviso, en paralelo): más avisos a la vez que conexiones tiene el pool no bloquean el servidor", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, failures - 1, () => daysAgo(1));
      for (let index = 0; index < 40; index += 1) reportTwoFactorFailure(ana.id, "totp");
      expect((await call("GET", "/api/v1/me", undefined, ana)).status).toBe(200);
      expect(await recorded(ana.id)).toHaveLength(failures - 1 + 40);
      expect(await noticesOf(ana.id)).toHaveLength(1);
    });

    it("RF-NUC-15 (aviso): un texto que no es un código también cuenta como fallo", async () => {
      const ana = await createOwner();
      expectCode(await verifyTotp(await challengeFor(ana), "no-val"), 401, "INVALID_CODE");
      expect((await recorded(ana.id)).map((event) => event.detail)).toEqual([{ method: "totp" }]);
    });

    it("RF-NUC-15 (aviso): acertar, no tener reto o fallar en OTRA cuenta no suma", async () => {
      const [ana, berta] = [await createOwner(), await createOwner()];
      await pastFailures(ana.id, failures - 1, () => daysAgo(1));
      await fail(berta);
      expect((await verifyTotp("", wrongCode(ana.secret))).status).toBe(401);
      expect((await verifyTotp(await challengeFor(ana), codeFor(ana.secret, 1))).status).toBe(200);
      expect(await recorded(ana.id)).toHaveLength(failures - 1);
      expect(await recorded(berta.id)).toHaveLength(1);
      expect(await noticesOf(ana.id)).toHaveLength(0);
      expect(await noticesOf(berta.id)).toHaveLength(0);
    });

    it("RF-NUC-15 (aviso, sin hogar personal): se anota en el historial y no falla ni avisa en un hogar compartido", async () => {
      const ana = await createProtected();
      await addHousehold(ana, "HOME");
      await pastFailures(ana.id, failures - 1, () => daysAgo(1));
      expect((await fail(ana)).status).toBe(401);
      expect(await noticesOf(ana.id)).toHaveLength(0);
      expect((await recorded(ana.id, "twoFactor.failuresAlerted")).map((event) => event.detail)).toEqual([{ notified: false }]);
      expect((await verifyTotp(await challengeFor(ana), codeFor(ana.secret, 1))).status).toBe(200);
    });

    it("RF-NUC-15 (aviso que falla): el código malo se rechaza igual, el bueno entra, y el aviso sale con el fallo siguiente", async () => {
      const ana = await createOwner();
      await pastFailures(ana.id, failures - 1, () => daysAgo(1));
      const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
      const notifyFrom = vi.spyOn(notifications, "notifyFrom").mockRejectedValue(new Error("sin bandeja"));
      try {
        const reply = await fail(ana);
        expectCode(reply, 401, "INVALID_CODE");
        expect(hasSession(reply)).toBe(false);
        await settleTwoFactorFailures();
        expect(notifyFrom).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledTimes(1);
        expect(hasSession(await verifyTotp(await challengeFor(ana), codeFor(ana.secret, 1)))).toBe(true);
      } finally {
        notifyFrom.mockRestore();
        error.mockRestore();
      }
      expect(await recorded(ana.id, "twoFactor.failuresAlerted")).toHaveLength(0);
      await fail(ana);
      expect(await noticesOf(ana.id)).toHaveLength(1);
    });

    it("RF-NUC-15 (aviso, retención): la limpieza borra los fallos de más de 90 días y conserva el resto del historial", async () => {
      const ana = await createProtected();
      const old = new Date(Date.now() - TWO_FACTOR_FAILURE_RETENTION_MS - DAY_MS);
      await pastFailures(ana.id, 2, () => old);
      await pastFailures(ana.id, 1, () => daysAgo(89));
      await db().updateTable("core_security_event").set({ createdAt: old }).where("userId", "=", ana.id).where("kind", "=", "twoFactor.enabled").execute();
      expect((await runCleanup(new Date())).twoFactorFailures).toBe(2);
      expect(await recorded(ana.id)).toHaveLength(1);
      expect(await kindsOf(ana.id)).toEqual(["twoFactor.enabled"]);
    });
  });

  describe("contraseña y línea de órdenes", () => {
    it("RF-NUC-15 (cambio de contraseña): anula los inicios de sesión a medias y no quita el segundo factor", async () => {
      const ana = await createProtected();
      const pending = await challengeFor(ana);
      const changed = await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, ana);
      expect(changed.status, changed.text).toBe(200);
      expect(await challengeCount(ana.id)).toBe(0);
      const code = codeFor(ana.secret, 1);
      expect((await verifyTotp(pending, code)).status).toBe(401);
      expect((await verifyTotp(await challengeFor(ana, NEW_PASSWORD), code)).status).toBe(200);
    });

    it("RF-NUC-15 (restablecer la contraseña): anula los inicios de sesión a medias y el código se sigue pidiendo", async () => {
      const ana = await createProtected();
      const pending = await challengeFor(ana);
      const link = await createPasswordReset(ana.email, { now: new Date() });
      expect(link?.twoFactorEnabled).toBe(true);
      expect((await call("POST", "/api/v1/password-reset", { token: link?.token, password: NEW_PASSWORD })).status).toBe(200);
      const code = codeFor(ana.secret, 1);
      expect((await verifyTotp(pending, code)).status).toBe(401);
      expect((await verifyTotp(await challengeFor(ana, NEW_PASSWORD), code)).status).toBe(200);
    });

    it("RF-NUC-15 (servidor): quitarlo por correo borra la fila, los retos y todas las sesiones, y repetirlo no hace nada", async () => {
      const ana = await createProtected();
      await challengeFor(ana);
      const now = new Date();
      expect(await disableTwoFactorByEmail(` ${ana.email.toUpperCase()} `, { now })).toEqual({ wasEnabled: true, closedSessions: 1 });
      expect(await factorOf(ana.id)).toBeUndefined();
      expect(await challengeCount(ana.id)).toBe(0);
      expect(await isAlive(ana.cookie)).toBe(false);
      expect((await eventsOf(ana.id)).at(-1)).toEqual({ kind: "twoFactor.disabled", detail: { by: "cli" } });
      const again = cookiesOf(await signIn(ana.email));
      expect(await disableTwoFactorByEmail(ana.email, { now })).toEqual({ wasEnabled: false, closedSessions: 0 });
      expect(await isAlive(again)).toBe(true);
      expect(await kindsOf(ana.id)).toHaveLength(2);
      expect(await disableTwoFactorByEmail("nadie@factor.test", { now })).toBeNull();
    });

    it("RF-NUC-15 (CLI): `user reset-password` avisa de que el segundo factor sigue, y `user disable-2fa` lo quita", async () => {
      const ana = await createProtected();
      const run = async (...argv: string[]) => {
        const out: string[] = [];
        const spies = (["log", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void out.push(args.join(" "))));
        try {
          return { code: await userCommand(argv), text: out.join("\n") };
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      };
      const saved = { ...process.env };
      Object.assign(process.env, { FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET });
      try {
        const reset = await run("reset-password", ana.email);
        expect(reset.code).toBe(0);
        expect(reset.text).toContain(`fogarr user disable-2fa ${ana.email}`);
        expect(await run("disable-2fa", ana.email)).toMatchObject({ code: 0, text: expect.stringContaining("desactivado") as string });
        expect(await run("disable-2fa", ana.email)).toMatchObject({ code: 0, text: expect.stringContaining("no tenía") as string });
        expect((await run("reset-password", ana.email)).text).not.toContain("disable-2fa");
        expect((await run("disable-2fa", "nadie@factor.test")).code).toBe(1);
        expect((await run("disable-2fa")).code).toBe(3);
      } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        // La orden cierra el pool del proceso: el servidor de la prueba arranca sobre uno nuevo.
        await deps.jobs.stop();
        await start();
      }
      expect(hasSession(await signIn(ana.email))).toBe(true);
    });
  });
});
