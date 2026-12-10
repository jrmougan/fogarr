import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { API_REVISION } from "@fogarr/api/revision";
import { PAIRING_SHORT_CODE_PATTERN } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { runCleanup } from "@/core/maintenance";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createPasswordReset } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Dispositivos de extremo a extremo contra PostgreSQL REAL: el arranque de verdad
// (`bootstrap` + `createApp`, con Better Auth) en memoria, sobre una base de datos recién
// creada. ESTA PRUEBA HACE DE APLICACIÓN MÓVIL: genera el verificador PKCE, canjea el código,
// llama a la API con el Bearer y renueva. Demuestra, una por una, las propiedades de
// seguridad del cambio `docs/cambios/2026-12-09-dispositivos-y-emparejamiento.md`.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";
const SECRET = "int-0123456789abcdef0123456789abcdef0123456789";
const ACCESS = /^fgd_a_[A-Za-z0-9_-]{43}$/;
const REFRESH = /^fgd_r_[A-Za-z0-9_-]{43}$/;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

interface CallOptions {
  cookie?: string;
  bearer?: string;
  ip?: string;
  origin?: string | null;
  headers?: Record<string, string>;
  server?: ReturnType<typeof createApp>;
}

interface Credentials {
  deviceId: string;
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  user: { id: string; name: string; email: string | null; locale: string | null };
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
/** Lo que hace la aplicación: un verificador aleatorio y su reto S256. */
function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier, "ascii").digest("base64url") };
}

describe.skipIf(!integrationDatabaseAvailable())("dispositivos: emparejamiento y credenciales (PostgreSQL)", () => {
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
  const env = (extra: Record<string, string> = {}) =>
    loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", ...extra });

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_devices");
    deps = await bootstrap(registry, env());
    app = createApp(deps);
    passwordHash = await hashPassword(PASSWORD);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), ...options.headers };
    // La web envía `Origin`; la aplicación (Bearer) no es un navegador y no lo envía.
    if (options.origin !== null && (options.origin !== undefined || options.bearer === undefined)) headers["origin"] = options.origin ?? ORIGIN;
    if (body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    if (options.bearer !== undefined) headers["authorization"] = `Bearer ${options.bearer}`;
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
    return { status: response.status, json, text, headers: response.headers };
  }

  interface User {
    id: string;
    name: string;
    email: string;
    cookie: string;
  }
  let userCounter = 0;
  async function openSession(email: string, password = PASSWORD): Promise<string> {
    const response = await call("POST", "/api/auth/sign-in/email", { email, password });
    expect(response.status, `inicio de sesión de ${email}`).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }
  async function createUser(name: string): Promise<User> {
    const id = createId();
    userCounter += 1;
    const email = `${name.toLowerCase()}-${userCounter}@dispositivos.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email, locale: "es" }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, name, email, cookie: await openSession(email) };
  }

  const db = () => integrationDb();
  const createPairing = (user: User, body: unknown = {}, options: CallOptions = {}) => call("POST", "/api/v1/devices/pairings", body, { cookie: user.cookie, ...options });
  const token = (body: unknown, options: CallOptions = {}) => call("POST", "/api/v1/devices/token", body, { origin: null, ...options });
  const refresh = (refreshToken: string, options: CallOptions = {}) => token({ grant: "refresh_token", refreshToken }, options);
  const me = (bearer: string, options: CallOptions = {}) => call("GET", "/api/v1/me", undefined, { bearer, ...options });
  const PHONE = { name: "Pixel 9 de pruebas", platform: "ANDROID", appVersion: "1.6.0", apiRevision: API_REVISION };

  async function qrCode(user: User): Promise<string> {
    const reply = await createPairing(user);
    expect(reply.status, reply.text).toBe(201);
    return reply.json?.["code"] as string;
  }
  /** Empareja un dispositivo por el flujo B y devuelve sus credenciales. */
  async function pair(user: User, device: Record<string, unknown> = PHONE): Promise<Credentials> {
    const reply = await token({ grant: "pairing_code", code: await qrCode(user), device });
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as Credentials;
  }
  const deviceRow = (id: string) => db().selectFrom("core_device").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const devicesOf = (userId: string) => db().selectFrom("core_device").selectAll().where("userId", "=", userId).execute();
  const pairingsOf = (userId: string) => db().selectFrom("core_device_pairing").selectAll().where("userId", "=", userId).execute();
  const eventsOf = async (userId: string) => (await db().selectFrom("core_security_event").selectAll().where("userId", "=", userId).orderBy("createdAt", "asc").execute()).map((event) => event.kind);
  const patchDevice = (id: string, values: Record<string, unknown>) => db().updateTable("core_device").set(values).where("id", "=", id).execute();
  const invalidCode = (reply: Reply, label = "") => {
    expect(reply.status, `${label} ${reply.text}`).toBe(403);
    expect(reply.json, label).toMatchObject({ code: "PAIRING_CODE_INVALID" });
  };

  // ------------------------------------------------------------------ Flujo A: PKCE

  describe("flujo A: código de autorización con PKCE", () => {
    it("RF-NUC-153 (servidor), RF-NUC-155 (canje): el código aprobado con sesión se canjea con el verificador y el dispositivo queda con el nombre y la plataforma APROBADOS, a nombre de quien aprobó", async () => {
      const ana = await createUser("Ana");
      const { verifier, challenge } = pkce();
      const created = await createPairing(ana, { codeChallenge: challenge, codeChallengeMethod: "S256", deviceName: "iPhone de Ana", platform: "IOS" });
      expect(created.status, created.text).toBe(201);
      const code = created.json?.["code"] as string;
      // Código largo (256 bits): nadie lo teclea. Caduca a los 5 minutos.
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const ttl = new Date(created.json?.["expiresAt"] as string).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(4 * MINUTE);
      expect(ttl).toBeLessThanOrEqual(5 * MINUTE);
      // El servidor no devuelve ningún destino de redirección: solo el código.
      expect(Object.keys(created.json ?? {}).sort()).toEqual(["code", "expiresAt", "serverUrl"]);
      expect(created.json?.["serverUrl"]).toBe(ORIGIN);

      // Quien canjea intenta ponerse otro nombre y otra plataforma: no cuela.
      const reply = await token({ grant: "pairing_code", code, codeVerifier: verifier, device: { name: "Otro nombre", platform: "ANDROID", appVersion: "2.0.0" } });
      expect(reply.status, reply.text).toBe(200);
      const credentials = reply.json as unknown as Credentials;
      expect(credentials.accessToken).toMatch(ACCESS);
      expect(credentials.refreshToken).toMatch(REFRESH);
      expect(credentials.user).toEqual({ id: ana.id, name: "Ana", email: ana.email, locale: "es" });
      expect(Object.keys(credentials).sort()).toEqual(["accessToken", "accessTokenExpiresAt", "deviceId", "refreshToken", "user"]);
      const row = await deviceRow(credentials.deviceId);
      expect(row).toMatchObject({ userId: ana.id, name: "iPhone de Ana", platform: "IOS", appVersion: "2.0.0", revokedAt: null });

      // Y la credencial funciona: la API reconoce a Ana.
      const profile = await me(credentials.accessToken);
      expect(profile.status, profile.text).toBe(200);
      expect(profile.json).toMatchObject({ id: ana.id, email: ana.email });
      expect(await eventsOf(ana.id)).toEqual(["device.paired"]);
    });

    it("RF-NUC-153 (PKCE se verifica de verdad): un verificador incorrecto, ausente o de otro código no canjea, y el intento quema el código", async () => {
      const ana = await createUser("Ana");
      const start = async () => {
        const proof = pkce();
        const reply = await createPairing(ana, { codeChallenge: proof.challenge, deviceName: "Móvil", platform: "ANDROID" });
        expect(reply.status, reply.text).toBe(201);
        return { ...proof, code: reply.json?.["code"] as string };
      };

      // Incorrecto.
      const first = await start();
      invalidCode(await token({ grant: "pairing_code", code: first.code, codeVerifier: pkce().verifier }), "incorrecto");
      // Quemado: ni con el verificador bueno.
      invalidCode(await token({ grant: "pairing_code", code: first.code, codeVerifier: first.verifier }), "tras quemarlo");

      // Ausente.
      const second = await start();
      invalidCode(await token({ grant: "pairing_code", code: second.code, device: PHONE }), "ausente");
      invalidCode(await token({ grant: "pairing_code", code: second.code, codeVerifier: second.verifier }), "tras quemarlo");

      // De otro código: el verificador de un emparejamiento no sirve para otro.
      const third = await start();
      const fourth = await start();
      invalidCode(await token({ grant: "pairing_code", code: third.code, codeVerifier: fourth.verifier }), "de otro código");
      // El cuarto, intacto, sí se canjea con el suyo.
      expect((await token({ grant: "pairing_code", code: fourth.code, codeVerifier: fourth.verifier })).status).toBe(200);

      // El reto usado como verificador, y un verificador con forma no válida.
      const fifth = await start();
      invalidCode(await token({ grant: "pairing_code", code: fifth.code, codeVerifier: fifth.challenge }), "el reto como verificador");
      const sixth = await start();
      invalidCode(await token({ grant: "pairing_code", code: sixth.code, codeVerifier: "corto" }), "verificador corto");

      // De todo lo anterior solo ha nacido UN dispositivo.
      expect(await devicesOf(ana.id)).toHaveLength(1);
      expect((await pairingsOf(ana.id)).every((pairing) => pairing.consumedAt !== null)).toBe(true);
    });

    it("RF-NUC-153 (solo S256): `plain` no se admite, ni declarado ni de tapadillo, y el reto, el nombre y la plataforma van juntos", async () => {
      const ana = await createUser("Ana");
      const { verifier, challenge } = pkce();
      const base = { codeChallenge: challenge, deviceName: "Móvil", platform: "ANDROID" };
      for (const body of [
        { ...base, codeChallengeMethod: "plain" },
        { ...base, codeChallengeMethod: "none" },
        { codeChallenge: challenge },
        { codeChallenge: challenge, deviceName: "Móvil" },
        { deviceName: "Móvil", platform: "ANDROID" },
        { codeChallengeMethod: "S256" },
        { ...base, codeChallenge: "corto" },
        { ...base, codeChallenge: `${challenge}=` },
        { ...base, platform: "WINDOWS" },
        { ...base, deviceName: "" },
        { ...base, deviceName: "x".repeat(61) },
      ]) {
        const reply = await createPairing(ana, body);
        expect([400, 422], `${JSON.stringify(body)} → ${reply.text}`).toContain(reply.status);
      }
      expect(await pairingsOf(ana.id)).toEqual([]);

      // `plain` de tapadillo: el reto ES el verificador. El servidor siempre aplica S256, así
      // que presentar ese mismo texto como verificador no canjea.
      const plain = await createPairing(ana, { ...base, codeChallenge: verifier });
      expect(plain.status, plain.text).toBe(201);
      invalidCode(await token({ grant: "pairing_code", code: plain.json?.["code"], codeVerifier: verifier }), "plain");
      expect(await devicesOf(ana.id)).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ Códigos

  describe("códigos de emparejamiento", () => {
    it("RF-NUC-154 (servidor), RF-NUC-155 (canje): el código del QR tiene 8 caracteres sin ambigüedades, admite teclearse con guion y en minúsculas, y crea el dispositivo con lo que dice la aplicación", async () => {
      const ana = await createUser("Ana");
      const code = await qrCode(ana);
      expect(code).toMatch(PAIRING_SHORT_CODE_PATTERN);
      const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
      const reply = await token({ grant: "pairing_code", code: typed, device: { ...PHONE, appBuild: "57", osVersion: "16", locale: "gl" } });
      expect(reply.status, reply.text).toBe(200);
      const credentials = reply.json as unknown as Credentials;
      expect(credentials.user.id).toBe(ana.id);
      expect(await deviceRow(credentials.deviceId)).toMatchObject({
        userId: ana.id,
        name: PHONE.name,
        platform: "ANDROID",
        appVersion: "1.6.0",
        appBuild: "57",
        osVersion: "16",
        apiRevision: API_REVISION,
        locale: "gl",
      });
    });

    it("RF-NUC-154 (servidor): sin nombre o sin plataforma el canje del QR se rechaza por validación y NO gasta el código", async () => {
      const ana = await createUser("Ana");
      const code = await qrCode(ana);
      for (const device of [undefined, {}, { name: "Móvil" }, { platform: "IOS" }]) {
        const reply = await token({ grant: "pairing_code", code, ...(device ? { device } : {}) });
        expect(reply.status, reply.text).toBe(422);
      }
      expect(await devicesOf(ana.id)).toEqual([]);
      expect((await token({ grant: "pairing_code", code, device: PHONE })).status).toBe(200);
    });

    it("RF-NUC-153, RF-NUC-154 (un solo uso): un código no se canjea dos veces", async () => {
      const ana = await createUser("Ana");
      const code = await qrCode(ana);
      expect((await token({ grant: "pairing_code", code, device: PHONE })).status).toBe(200);
      invalidCode(await token({ grant: "pairing_code", code, device: PHONE }), "segundo canje");
      invalidCode(await token({ grant: "pairing_code", code, device: { ...PHONE, name: "Otro" } }), "tercer canje");
      expect(await devicesOf(ana.id)).toHaveLength(1);
    });

    it("RF-NUC-153, RF-NUC-154 (un solo uso, en carrera): de varios canjes simultáneos del mismo código gana exactamente uno, con y sin PKCE", async () => {
      const ana = await createUser("Ana");
      const code = await qrCode(ana);
      const replies = await Promise.all(Array.from({ length: 8 }, (_unused, index) => token({ grant: "pairing_code", code, device: { ...PHONE, name: `Carrera ${index}` } })));
      expect(replies.map((reply) => reply.status).sort()).toEqual([200, 403, 403, 403, 403, 403, 403, 403]);
      expect(await devicesOf(ana.id)).toHaveLength(1);

      const { verifier, challenge } = pkce();
      const created = await createPairing(ana, { codeChallenge: challenge, deviceName: "Carrera PKCE", platform: "IOS" });
      const long = created.json?.["code"];
      const second = await Promise.all(Array.from({ length: 8 }, () => token({ grant: "pairing_code", code: long, codeVerifier: verifier })));
      expect(second.filter((reply) => reply.status === 200)).toHaveLength(1);
      expect(second.filter((reply) => reply.status === 403)).toHaveLength(7);
      expect(await devicesOf(ana.id)).toHaveLength(2);
    });

    it("RF-NUC-153, RF-NUC-154 (caducidad): un código vale 5 minutos; caducado no se canjea, tampoco con su verificador", async () => {
      const ana = await createUser("Ana");
      const code = await qrCode(ana);
      const [row] = await pairingsOf(ana.id);
      const lifetime = (row?.expiresAt.getTime() ?? 0) - (row?.createdAt.getTime() ?? 0);
      expect(lifetime).toBe(5 * MINUTE);
      // Justo vencido.
      await db().updateTable("core_device_pairing").set({ expiresAt: new Date(Date.now() - 1000) }).where("userId", "=", ana.id).execute();
      invalidCode(await token({ grant: "pairing_code", code, device: PHONE }), "QR caducado");

      const { verifier, challenge } = pkce();
      const created = await createPairing(ana, { codeChallenge: challenge, deviceName: "Móvil", platform: "IOS" });
      await db().updateTable("core_device_pairing").set({ expiresAt: new Date(Date.now() - 1000) }).where("userId", "=", ana.id).execute();
      invalidCode(await token({ grant: "pairing_code", code: created.json?.["code"], codeVerifier: verifier }), "PKCE caducado");
      expect(await devicesOf(ana.id)).toEqual([]);
    });

    it("RNF-NUC-02 (códigos solo como hash): la base de datos guarda el sha256 del código y en ninguna columna el código", async () => {
      const ana = await createUser("Ana");
      const short = await qrCode(ana);
      const { challenge } = pkce();
      const long = (await createPairing(ana, { codeChallenge: challenge, deviceName: "Móvil", platform: "IOS" })).json?.["code"] as string;
      const rows = await pairingsOf(ana.id);
      expect(rows.map((row) => row.codeHash).sort()).toEqual([sha256(short), sha256(long)].sort());
      const dump = JSON.stringify(rows);
      expect(dump).not.toContain(short);
      expect(dump).not.toContain(long);
    });

    it("RF-NUC-153, RF-NUC-154 (ligado a quien lo aprobó): el dispositivo es de quien creó el código, lo canjee quien lo canjee, y un QR nuevo anula el anterior del mismo usuario y de nadie más", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const anaOld = await qrCode(ana);
      const bertaCode = await qrCode(berta);
      const anaNew = await qrCode(ana);
      // El QR anterior de Ana ya no vale: solo el que está en pantalla.
      invalidCode(await token({ grant: "pairing_code", code: anaOld, device: PHONE }), "QR anterior");
      // El de Berta sigue valiendo y da un dispositivo de Berta, aunque la petición lleve la cookie de Ana.
      const asBerta = await token({ grant: "pairing_code", code: bertaCode, device: PHONE }, { cookie: ana.cookie, origin: ORIGIN });
      expect(asBerta.status, asBerta.text).toBe(200);
      expect((asBerta.json as unknown as Credentials).user.id).toBe(berta.id);
      expect((await me((asBerta.json as unknown as Credentials).accessToken)).json).toMatchObject({ id: berta.id });
      const asAna = await token({ grant: "pairing_code", code: anaNew, device: PHONE });
      expect((asAna.json as unknown as Credentials).user.id).toBe(ana.id);
      expect(await devicesOf(ana.id)).toHaveLength(1);
      expect(await devicesOf(berta.id)).toHaveLength(1);
    });

    it("RNF-NUC-02 (canje): un código desconocido, mal formado, ya usado o caducado responde exactamente lo mismo", async () => {
      const ana = await createUser("Ana");
      const used = await qrCode(ana);
      await token({ grant: "pairing_code", code: used, device: PHONE });
      const replies = await Promise.all(
        ["ZZZZ9999", "no-es-un-código", "a".repeat(43), used, "ABCD234O"].map((code) => token({ grant: "pairing_code", code, device: PHONE, codeVerifier: pkce().verifier })),
      );
      for (const reply of replies) invalidCode(reply);
      expect(new Set(replies.map((reply) => reply.text)).size).toBe(1);
    });

    it("RF-NUC-153 (límite del canje): 10 intentos por IP cada 10 minutos; el undécimo responde 429 aunque el código sea bueno, y no lo gasta", async () => {
      const ana = await createUser("Ana");
      const ip = "203.0.113.77";
      for (let attempt = 0; attempt < 10; attempt += 1) invalidCode(await token({ grant: "pairing_code", code: "ZZZZ9999", device: PHONE }, { ip }), `intento ${attempt}`);
      const code = await qrCode(ana);
      const blocked = await token({ grant: "pairing_code", code, device: PHONE }, { ip });
      expect(blocked.status, blocked.text).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      // Desde otra IP el código sigue intacto.
      expect((await token({ grant: "pairing_code", code, device: PHONE })).status).toBe(200);
    });

    it("RF-NUC-153 (FOGARR_DEVICE_PAIRING=off): crear y canjear responden 403 FEATURE_DISABLED, `meta` lo anuncia y los dispositivos ya emparejados siguen renovando", async () => {
      const ana = await createUser("Ana");
      const paired = await pair(ana);
      const code = await qrCode(ana);
      const off = await bootstrap(registry, env({ FOGARR_DEVICE_PAIRING: "off" }));
      const server = createApp(off);
      try {
        const create = await createPairing(ana, {}, { server });
        expect(create.status, create.text).toBe(403);
        expect(create.json).toMatchObject({ code: "FEATURE_DISABLED" });
        const redeem = await token({ grant: "pairing_code", code, device: PHONE }, { server });
        expect(redeem.status, redeem.text).toBe(403);
        expect(redeem.json).toMatchObject({ code: "FEATURE_DISABLED" });
        expect(((await call("GET", "/api/v1/meta", undefined, { server })).json?.["features"] as Record<string, unknown> | undefined)?.["devicePairing"]).toBe(false);
        expect((await me(paired.accessToken, { server })).status).toBe(200);
        expect((await refresh(paired.refreshToken, { server })).status).toBe(200);
      } finally {
        await off.jobs.stop();
      }
      expect(((await call("GET", "/api/v1/meta")).json?.["features"] as Record<string, unknown> | undefined)?.["devicePairing"]).toBe(true);
      // El código no se gastó con la función apagada.
      expect((await token({ grant: "pairing_code", code, device: PHONE })).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Aprobar: solo con sesión web

  describe("aprobar un emparejamiento", () => {
    it("RF-NUC-153 (exige sesión web): sin sesión, con una sesión inventada o con una credencial de dispositivo no se crea ningún código", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      const before = (await pairingsOf(ana.id)).length;
      const body = { codeChallenge: pkce().challenge, deviceName: "Intruso", platform: "IOS" };

      const anonymous = await call("POST", "/api/v1/devices/pairings", body);
      expect(anonymous.status).toBe(401);
      expect((await call("POST", "/api/v1/devices/pairings", body, { cookie: `${SESSION}=inventada.firma` })).status).toBe(401);
      // Un dispositivo no empareja otros, ni con `Origin` propio ni sin él, ni el flujo A ni el B.
      for (const payload of [body, {}]) {
        const withOrigin = await call("POST", "/api/v1/devices/pairings", payload, { bearer: device.accessToken, origin: ORIGIN });
        expect(withOrigin.status, withOrigin.text).toBe(403);
        expect(withOrigin.json).toMatchObject({ code: "FORBIDDEN" });
        expect((await call("POST", "/api/v1/devices/pairings", payload, { bearer: device.accessToken })).status).toBe(403);
      }
      expect((await pairingsOf(ana.id)).length).toBe(before);
    });

    it("RF-NUC-153 (ni por CSRF ni con un clic inducido): desde otro origen, sin `Origin`, con cuerpo de formulario o por GET no se crea nada, y ninguna respuesta se deja enmarcar", async () => {
      const ana = await createUser("Ana");
      const body = { codeChallenge: pkce().challenge, deviceName: "Móvil del atacante", platform: "ANDROID" };

      for (const origin of ["https://otra.web", "https://fogarr.test.otra.web", "http://fogarr.test", "null"]) {
        const reply = await createPairing(ana, body, { origin });
        expect(reply.status, origin).toBe(403);
      }
      // Sin `Origin` y sin `Sec-Fetch-Site: same-origin` (o diciendo que viene de otro sitio).
      expect((await createPairing(ana, body, { origin: null })).status).toBe(403);
      expect((await createPairing(ana, body, { origin: null, headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
      // Lo que un formulario de otra web puede enviar sin preflight.
      for (const contentType of ["text/plain", "application/x-www-form-urlencoded"]) {
        expect((await createPairing(ana, JSON.stringify(body), { headers: { "content-type": contentType } })).status, contentType).toBe(403);
        expect((await createPairing(ana, "", { headers: { "content-type": contentType } })).status, contentType).toBe(403);
      }
      // Ninguna mutación por GET: un enlace o una imagen no aprueban nada.
      const viaGet = await call("GET", `/api/v1/devices/pairings?codeChallenge=${body.codeChallenge}&deviceName=x&platform=IOS`, undefined, { cookie: ana.cookie });
      expect([404, 405]).toContain(viaGet.status);
      expect(await pairingsOf(ana.id)).toEqual([]);

      // Con el origen propio (o `Sec-Fetch-Site: same-origin` si el navegador no envía `Origin`), sí.
      expect((await createPairing(ana, body, { origin: null, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(201);
      expect(await pairingsOf(ana.id)).toHaveLength(1);

      // Clic inducido: nada de la aplicación se puede meter en un marco.
      const page = await call("GET", "/api/v1/meta");
      expect(page.headers.get("x-frame-options")).toBe("DENY");
      expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    });

    it("RF-NUC-153 (crear códigos tiene tope): 30 por usuario cada 10 minutos", async () => {
      const ana = await createUser("Ana");
      for (let attempt = 0; attempt < 30; attempt += 1) expect((await createPairing(ana)).status, `intento ${attempt}`).toBe(201);
      const blocked = await createPairing(ana);
      expect(blocked.status).toBe(429);
      // Y de todos los QR creados solo queda vivo el último.
      expect((await pairingsOf(ana.id)).filter((row) => row.consumedAt === null)).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ Tokens

  describe("tokens", () => {
    it("RNF-NUC-02 (tokens solo como hash), RF-NUC-155 (formato): 256 bits aleatorios cada uno; la base de datos guarda sus sha256 y ninguna respuesta posterior los repite", async () => {
      const ana = await createUser("Ana");
      const first = await pair(ana);
      const second = await pair(ana);
      for (const credentials of [first, second]) {
        expect(Buffer.from(credentials.accessToken.slice(6), "base64url")).toHaveLength(32);
        expect(Buffer.from(credentials.refreshToken.slice(6), "base64url")).toHaveLength(32);
      }
      expect(new Set([first.accessToken, first.refreshToken, second.accessToken, second.refreshToken].map((value) => value.slice(6))).size).toBe(4);

      const row = await deviceRow(first.deviceId);
      expect(row.accessTokenHash).toBe(sha256(first.accessToken));
      expect(row.refreshTokenHash).toBe(sha256(first.refreshToken));
      const dump = JSON.stringify(await db().selectFrom("core_device").selectAll().execute()) + JSON.stringify(await db().selectFrom("core_security_event").selectAll().execute());
      for (const secret of [first.accessToken, first.refreshToken, first.accessToken.slice(6), first.refreshToken.slice(6)]) expect(dump).not.toContain(secret);

      // La lista de dispositivos (web y aplicación) nunca lleva tokens, hashes ni la IP.
      for (const options of [{ cookie: ana.cookie }, { bearer: first.accessToken }]) {
        const list = await call("GET", "/api/v1/me/devices", undefined, options);
        expect(list.status, list.text).toBe(200);
        expect(list.text).not.toMatch(/fgd_|Hash|lastIp|pushToken/);
        for (const secret of [row.accessTokenHash, row.refreshTokenHash]) expect(list.text).not.toContain(secret);
      }
    });

    it("RNF-NUC-02 (tokens fuera de los registros y de las URL): ni códigos, ni tokens, ni sus hashes aparecen en lo que el servidor registra, y un token en la URL no autentica", async () => {
      const ana = await createUser("Ana");
      const lines: string[] = [];
      const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
      const spies = levels.map((level) =>
        vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
          lines.push(`${level} ${JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value))}`);
        }),
      );
      const secrets: string[] = [];
      try {
        const { verifier, challenge } = pkce();
        const created = await createPairing(ana, { codeChallenge: challenge, deviceName: "Registros", platform: "IOS" });
        const code = created.json?.["code"] as string;
        const first = (await token({ grant: "pairing_code", code, codeVerifier: verifier })).json as unknown as Credentials;
        const short = await qrCode(ana);
        const second = (await token({ grant: "pairing_code", code: short, device: PHONE })).json as unknown as Credentials;
        const rotated = (await refresh(first.refreshToken)).json as unknown as Credentials;
        secrets.push(code, verifier, challenge, short, first.accessToken, first.refreshToken, second.accessToken, second.refreshToken, rotated.accessToken, rotated.refreshToken);
        await me(rotated.accessToken);
        // Un token en la URL no es una credencial (y la cadena de consulta no se registra).
        for (const name of ["access_token", "token", "authorization"]) {
          expect((await call("GET", `/api/v1/me?${name}=${rotated.accessToken}`)).status).toBe(401);
        }
        // Errores: canje repetido, PKCE fallido, origen ajeno, Bearer caducado, revocación y reutilización.
        await token({ grant: "pairing_code", code, codeVerifier: verifier });
        await token({ grant: "pairing_code", code: short, device: PHONE });
        await createPairing(ana, { codeChallenge: challenge, deviceName: "Registros", platform: "IOS" }, { origin: "https://otra.web" });
        await me(first.accessToken);
        await call("DELETE", `/api/v1/me/devices/${second.deviceId}`, undefined, { cookie: ana.cookie });
        await me(second.accessToken);
        await refresh(second.refreshToken);
        await patchDevice(first.deviceId, { prevRefreshValidUntil: new Date(Date.now() - 1000) });
        await refresh(first.refreshToken);
        await me(rotated.accessToken);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      // La captura funciona: están las peticiones y el rechazo por CSRF…
      expect(lines.some((line) => line.includes("/api/v1/devices/token"))).toBe(true);
      expect(lines.some((line) => line.includes("/api/v1/devices/pairings"))).toBe(true);
      expect(lines.some((line) => line.startsWith("warn") && line.includes("CSRF"))).toBe(true);
      // …y ningún secreto, entero, sin prefijo o como hash, está en ninguna línea.
      expect(secrets).toHaveLength(10);
      for (const secret of secrets) {
        const body = secret.replace(/^fgd_[ar]_/, "");
        expect(lines.filter((line) => line.includes(body) || line.includes(sha256(secret)))).toEqual([]);
      }
    });

    it("RF-NUC-155 (el token de acceso caduca): vale 1 hora; caducado responde 401 UNAUTHORIZED (no DEVICE_REVOKED) y renovar devuelve el acceso", async () => {
      const ana = await createUser("Ana");
      const credentials = await pair(ana);
      const ttl = new Date(credentials.accessTokenExpiresAt).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(59 * MINUTE);
      expect(ttl).toBeLessThanOrEqual(60 * MINUTE);
      expect((await deviceRow(credentials.deviceId)).accessTokenExpiresAt.toISOString()).toBe(credentials.accessTokenExpiresAt);

      await patchDevice(credentials.deviceId, { accessTokenExpiresAt: new Date(Date.now() - 1000) });
      const expired = await me(credentials.accessToken);
      expect(expired.status).toBe(401);
      expect(expired.json).toMatchObject({ code: "UNAUTHORIZED" });
      // El dispositivo NO queda revocado por eso: renueva y sigue.
      const renewed = await refresh(credentials.refreshToken);
      expect(renewed.status, renewed.text).toBe(200);
      expect((await me((renewed.json as unknown as Credentials).accessToken)).status).toBe(200);
      expect((await deviceRow(credentials.deviceId)).revokedAt).toBeNull();
    });

    it("RF-NUC-155 (el token de refresco rota): cada renovación da un par nuevo para el mismo dispositivo; el token de acceso anterior deja de valer y el de refresco anterior solo sirve 60 segundos", async () => {
      const ana = await createUser("Ana");
      const first = await pair(ana);
      const reply = await refresh(first.refreshToken);
      expect(reply.status, reply.text).toBe(200);
      const second = reply.json as unknown as Credentials;
      expect(second.deviceId).toBe(first.deviceId);
      expect(second.user.id).toBe(ana.id);
      expect(second.accessToken).toMatch(ACCESS);
      expect(second.refreshToken).toMatch(REFRESH);
      expect(second.accessToken).not.toBe(first.accessToken);
      expect(second.refreshToken).not.toBe(first.refreshToken);
      expect((await me(second.accessToken)).status).toBe(200);
      const stale = await me(first.accessToken);
      expect(stale.status).toBe(401);
      expect(stale.json).toMatchObject({ code: "UNAUTHORIZED" });

      const row = await deviceRow(first.deviceId);
      expect(row.refreshTokenHash).toBe(sha256(second.refreshToken));
      expect(row.prevRefreshTokenHash).toBe(sha256(first.refreshToken));
      const grace = (row.prevRefreshValidUntil?.getTime() ?? 0) - Date.now();
      expect(grace).toBeGreaterThan(55_000);
      expect(grace).toBeLessThanOrEqual(60_000);

      // Respuesta perdida: dentro de los 60 segundos el anterior aún renueva, sin alargar la ventana…
      const retry = await refresh(first.refreshToken);
      expect(retry.status, retry.text).toBe(200);
      const third = retry.json as unknown as Credentials;
      expect(third.refreshToken).not.toBe(second.refreshToken);
      expect((await deviceRow(first.deviceId)).prevRefreshValidUntil?.getTime()).toBe(row.prevRefreshValidUntil?.getTime());
      expect((await me(third.accessToken)).status).toBe(200);
      // …y vale la última respuesta: el par de la respuesta «perdida» ya no sirve.
      expect((await me(second.accessToken)).status).toBe(401);
      expect((await refresh(second.refreshToken)).status).toBe(401);
      expect((await deviceRow(first.deviceId)).revokedAt).toBeNull();
      expect(await devicesOf(ana.id)).toHaveLength(1);
    });

    it("RF-NUC-155 (reutilización del token de refresco): presentar el anterior pasados sus 60 segundos revoca el dispositivo (REUSE_DETECTED) y deja inútiles también los tokens vigentes", async () => {
      const ana = await createUser("Ana");
      const first = await pair(ana);
      const second = (await refresh(first.refreshToken)).json as unknown as Credentials;
      await patchDevice(first.deviceId, { prevRefreshValidUntil: new Date(Date.now() - 1000) });

      const reuse = await refresh(first.refreshToken);
      expect(reuse.status, reuse.text).toBe(401);
      expect(reuse.json).toMatchObject({ code: "DEVICE_REVOKED" });
      const row = await deviceRow(first.deviceId);
      expect(row.revokedReason).toBe("REUSE_DETECTED");
      expect(row.revokedAt).not.toBeNull();
      // Quien tuviera el par vigente (el ladrón o el dueño) también se queda fuera.
      const access = await me(second.accessToken);
      expect(access.status).toBe(401);
      expect(access.json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect((await refresh(second.refreshToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect(await eventsOf(ana.id)).toEqual(["device.paired", "device.reuseDetected"]);
      // No aparece ya en la lista.
      expect((await call("GET", "/api/v1/me/devices", undefined, { cookie: ana.cookie })).json?.["items"]).toEqual([]);
    });

    it("RF-NUC-155 (reutilización del token de refresco): uno MÁS antiguo que el anterior también se reconoce y revoca el dispositivo; solo se guarda su hash", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const other = await pair(berta);
      const first = await pair(ana);
      const second = (await refresh(first.refreshToken)).json as unknown as Credentials;
      const third = (await refresh(second.refreshToken)).json as unknown as Credentials;
      const fourth = (await refresh(third.refreshToken)).json as unknown as Credentials;
      const history = await db().selectFrom("core_device_refresh_history").selectAll().where("deviceId", "=", first.deviceId).execute();
      expect(history.map((entry) => entry.tokenHash).sort()).toEqual([sha256(first.refreshToken), sha256(second.refreshToken)].sort());
      expect(JSON.stringify(history)).not.toContain(first.refreshToken.slice(6));
      expect((await me(fourth.accessToken)).status).toBe(200);

      const reuse = await refresh(first.refreshToken);
      expect(reuse.status).toBe(401);
      expect(reuse.json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect((await deviceRow(first.deviceId)).revokedReason).toBe("REUSE_DETECTED");
      expect((await me(fourth.accessToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
      // El dispositivo de otra persona no se entera.
      expect((await me(other.accessToken)).status).toBe(200);
      expect((await deviceRow(other.deviceId)).revokedAt).toBeNull();
    });

    it("RF-NUC-155 (renovar): un token de refresco desconocido o mal formado, o uno de acceso en su lugar, responde 401 UNAUTHORIZED sin tocar ningún dispositivo; y uno de refresco no sirve como Bearer", async () => {
      const ana = await createUser("Ana");
      const credentials = await pair(ana);
      const before = JSON.stringify(await deviceRow(credentials.deviceId));
      const replies = [];
      for (const bad of [`fgd_r_${randomBytes(32).toString("base64url")}`, "fgd_r_corto", credentials.accessToken, credentials.refreshToken.slice(6), `${credentials.refreshToken}x`, "x"]) {
        const reply = await refresh(bad);
        expect(reply.status, bad.slice(0, 8)).toBe(401);
        expect(reply.json).toMatchObject({ code: "UNAUTHORIZED" });
        replies.push(reply.text);
      }
      expect(new Set(replies).size).toBe(1);
      const asBearer = await me(credentials.refreshToken);
      expect(asBearer.status).toBe(401);
      expect(asBearer.json).toMatchObject({ code: "UNAUTHORIZED" });
      expect(JSON.stringify(await deviceRow(credentials.deviceId))).toBe(before);
    });

    it("RF-NUC-155 (renovar en carrera): dos renovaciones simultáneas con el mismo token no revocan el dispositivo ni lo duplican, y la última respuesta funciona", async () => {
      const ana = await createUser("Ana");
      const credentials = await pair(ana);
      const replies = await Promise.all([refresh(credentials.refreshToken), refresh(credentials.refreshToken), refresh(credentials.refreshToken)]);
      expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
      const row = await deviceRow(credentials.deviceId);
      expect(row.revokedAt).toBeNull();
      expect(await devicesOf(ana.id)).toHaveLength(1);
      const winners = replies.map((reply) => reply.json as unknown as Credentials).filter((candidate) => sha256(candidate.refreshToken) === row.refreshTokenHash);
      expect(winners).toHaveLength(1);
      expect((await me(winners[0]?.accessToken ?? "")).status).toBe(200);
    });

    it("RF-NUC-155, RF-NUC-156 (90 días sin uso): un dispositivo sin uso en 90 días no renueva (DEVICE_REVOKED, EXPIRED), y la limpieza horaria lo revoca y borra los códigos vencidos", async () => {
      const ana = await createUser("Ana");
      const idle = await pair(ana);
      const almost = await pair(ana);
      const swept = await pair(ana);
      await patchDevice(idle.deviceId, { lastSeenAt: new Date(Date.now() - 90 * DAY - MINUTE) });
      await patchDevice(almost.deviceId, { lastSeenAt: new Date(Date.now() - 90 * DAY + 10 * MINUTE) });
      await patchDevice(swept.deviceId, { lastSeenAt: new Date(Date.now() - 91 * DAY), pushToken: "ExponentPushToken[prueba]", pushProvider: "EXPO" });

      const reply = await refresh(idle.refreshToken);
      expect(reply.status).toBe(401);
      expect(reply.json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect((await deviceRow(idle.deviceId)).revokedReason).toBe("EXPIRED");
      // A 10 minutos de cumplirlos todavía renueva, y renovar cuenta como uso.
      expect((await refresh(almost.refreshToken)).status).toBe(200);
      expect(Date.now() - ((await deviceRow(almost.deviceId)).lastSeenAt?.getTime() ?? 0)).toBeLessThan(MINUTE);

      // Limpieza horaria: códigos vencidos fuera, dispositivo dormido revocado (con su token push borrado).
      await qrCode(ana);
      await db().updateTable("core_device_pairing").set({ expiresAt: new Date(Date.now() - 1000) }).where("userId", "=", ana.id).execute();
      const live = await createUser("Viva");
      await qrCode(live);
      const result = await runCleanup(new Date());
      expect(result.pairings).toBeGreaterThanOrEqual(1);
      expect(result.idleDevices).toBe(1);
      expect(await pairingsOf(ana.id)).toEqual([]);
      expect(await pairingsOf(live.id)).toHaveLength(1);
      expect(await deviceRow(swept.deviceId)).toMatchObject({ revokedReason: "EXPIRED", pushToken: null, pushProvider: null });
      expect((await deviceRow(almost.deviceId)).revokedAt).toBeNull();
      expect((await me(swept.accessToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
      // Repetirla no cambia nada.
      expect((await runCleanup(new Date())).idleDevices).toBe(0);
    });

    it("RNF-NUC-02 (límite de la renovación): 30 por IP cada 10 minutos; después, 429 aunque el token sea bueno, y sin gastarlo", async () => {
      const ana = await createUser("Ana");
      const credentials = await pair(ana);
      const ip = "203.0.113.88";
      for (let attempt = 0; attempt < 30; attempt += 1) expect((await refresh("fgd_r_inventado", { ip })).status).toBe(401);
      const blocked = await refresh(credentials.refreshToken, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      expect((await refresh(credentials.refreshToken)).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Lista y revocación

  describe("lista y revocación", () => {
    it("RF-NUC-156 (lista): cada usuario ve solo sus dispositivos vivos, el más reciente primero, con nombre, plataforma, versión, último uso y avisos; el que pregunta va marcado", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const phone = await pair(ana, { name: "Móvil de Ana", platform: "ANDROID", appVersion: "1.6.0" });
      await patchDevice(phone.deviceId, { createdAt: new Date(Date.now() - MINUTE) });
      const tablet = await pair(ana, { name: "Tableta de Ana", platform: "IOS", appVersion: "1.5.2" });
      await pair(berta, { name: "Móvil de Berta", platform: "IOS", appVersion: "1.0.0" });

      const web = await call("GET", "/api/v1/me/devices", undefined, { cookie: ana.cookie });
      expect(web.status, web.text).toBe(200);
      const items = web.json?.["items"] as Record<string, unknown>[];
      expect(items.map((item) => item["name"])).toEqual(["Tableta de Ana", "Móvil de Ana"]);
      expect(items[0]).toMatchObject({ id: tablet.deviceId, platform: "IOS", appVersion: "1.5.2", pushEnabled: false, current: false });
      expect(Object.keys(items[0] ?? {}).sort()).toEqual(["appVersion", "createdAt", "current", "id", "lastSeenAt", "name", "platform", "pushEnabled"]);
      expect(typeof items[0]?.["lastSeenAt"]).toBe("string");
      expect(web.text).not.toContain("Berta");

      const fromPhone = await call("GET", "/api/v1/me/devices", undefined, { bearer: phone.accessToken });
      expect(((fromPhone.json?.["items"] ?? []) as Record<string, unknown>[]).map((item) => [item["name"], item["current"]])).toEqual([
        ["Tableta de Ana", false],
        ["Móvil de Ana", true],
      ]);
      expect((await call("GET", "/api/v1/me/devices")).status).toBe(401);
    });

    it("RF-NUC-156 (revocar), RF-NUC-157 (servidor): revocado desde la web, la siguiente petición del dispositivo recibe 401 DEVICE_REVOKED aunque su token de acceso no haya caducado; no renueva, pierde su token push y deja de listarse", async () => {
      const ana = await createUser("Ana");
      const phone = await pair(ana);
      const other = await pair(ana, { ...PHONE, name: "El otro" });
      await patchDevice(phone.deviceId, { pushToken: "ExponentPushToken[prueba]", pushProvider: "EXPO", pushTokenUpdatedAt: new Date() });
      expect((await me(phone.accessToken)).status).toBe(200);

      const revoke = await call("DELETE", `/api/v1/me/devices/${phone.deviceId}`, undefined, { cookie: ana.cookie });
      expect(revoke.status, revoke.text).toBe(200);
      expect(revoke.json).toEqual({ id: phone.deviceId, revoked: true });

      // Inmediato: el token de acceso tenía casi una hora por delante.
      expect((await deviceRow(phone.deviceId)).accessTokenExpiresAt.getTime()).toBeGreaterThan(Date.now() + 50 * MINUTE);
      for (const reply of [await me(phone.accessToken), await call("GET", "/api/v1/households", undefined, { bearer: phone.accessToken }), await refresh(phone.refreshToken)]) {
        expect(reply.status).toBe(401);
        expect(reply.json).toMatchObject({ code: "DEVICE_REVOKED" });
      }
      expect(await deviceRow(phone.deviceId)).toMatchObject({ revokedReason: "USER", pushToken: null, pushProvider: null, pushTokenUpdatedAt: null });
      const list = (await call("GET", "/api/v1/me/devices", undefined, { cookie: ana.cookie })).json?.["items"] as Record<string, unknown>[];
      expect(list.map((item) => item["id"])).toEqual([other.deviceId]);
      expect((await me(other.accessToken)).status).toBe(200);
      expect(await eventsOf(ana.id)).toEqual(["device.paired", "device.paired", "device.revoked"]);

      // Repetirlo no cambia nada (ni el motivo ni el historial); un código nuevo no lo resucita.
      expect((await call("DELETE", `/api/v1/me/devices/${phone.deviceId}`, undefined, { cookie: ana.cookie })).status).toBe(200);
      expect(await eventsOf(ana.id)).toHaveLength(3);
      // `meta`, pública, sigue respondiendo a un dispositivo revocado: la aplicación la necesita.
      expect((await call("GET", "/api/v1/meta", undefined, { bearer: phone.accessToken })).status).toBe(200);
    });

    it("RF-NUC-156 («Desvincular este dispositivo»): DELETE /me/devices/current revoca el dispositivo que lo pide y solo ese; con sesión web responde 403", async () => {
      const ana = await createUser("Ana");
      const phone = await pair(ana);
      const other = await pair(ana, { ...PHONE, name: "El otro" });
      const fromWeb = await call("DELETE", "/api/v1/me/devices/current", undefined, { cookie: ana.cookie });
      expect(fromWeb.status, fromWeb.text).toBe(403);
      expect((await devicesOf(ana.id)).every((row) => row.revokedAt === null)).toBe(true);

      const reply = await call("DELETE", "/api/v1/me/devices/current", undefined, { bearer: phone.accessToken });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ id: phone.deviceId, revoked: true });
      expect((await me(phone.accessToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect((await me(other.accessToken)).status).toBe(200);
    });

    it("RF-NUC-156 (solo los propios): un usuario no ve ni revoca los dispositivos de otro, ni con sesión ni con su propio dispositivo: 404, igual que uno inexistente", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const victim = await pair(ana, { ...PHONE, name: "Móvil de Ana" });
      const attacker = await pair(berta);
      const missing = createId();
      for (const options of [{ cookie: berta.cookie }, { bearer: attacker.accessToken }]) {
        const foreign = await call("DELETE", `/api/v1/me/devices/${victim.deviceId}`, undefined, options);
        const inexistent = await call("DELETE", `/api/v1/me/devices/${missing}`, undefined, options);
        expect(foreign.status).toBe(404);
        expect(foreign.text).toBe(inexistent.text);
        const list = await call("GET", "/api/v1/me/devices", undefined, options);
        expect(list.text).not.toContain(victim.deviceId);
        expect(list.text).not.toContain("Móvil de Ana");
      }
      expect((await deviceRow(victim.deviceId)).revokedAt).toBeNull();
      expect((await me(victim.accessToken)).status).toBe(200);
      // Con credencial de dispositivo, uno propio sí.
      const second = await pair(berta, { ...PHONE, name: "Segundo" });
      expect((await call("DELETE", `/api/v1/me/devices/${second.deviceId}`, undefined, { bearer: attacker.accessToken })).status).toBe(200);
      expect((await deviceRow(second.deviceId)).revokedReason).toBe("USER");
    });
  });

  // ------------------------------------------------------------------ Actor de dispositivo

  describe("qué puede y qué no puede un actor de dispositivo", () => {
    it("RF-NUC-155 (mismos permisos que la sesión, sin CSRF): con el Bearer se leen y se escriben la cuenta y los hogares sin cabecera `Origin`, mientras la misma escritura con cookie y sin `Origin` sigue siendo 403", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      // Escrituras con Bearer y sin `Origin`.
      const renamed = await call("PATCH", "/api/v1/me", { name: "Ana desde el móvil" }, { bearer: device.accessToken });
      expect(renamed.status, renamed.text).toBe(200);
      const created = await call("POST", "/api/v1/households", { name: "Casa del móvil", type: "HOME" }, { bearer: device.accessToken });
      expect(created.status, created.text).toBe(201);
      const householdId = created.json?.["id"] as string;
      const detail = await call("GET", `/api/v1/households/${householdId}`, undefined, { bearer: device.accessToken });
      expect(detail.status).toBe(200);
      expect(detail.json).toMatchObject({ member: { role: "OWNER" } });
      // La web ve lo mismo: es el mismo usuario.
      expect((await call("GET", `/api/v1/households/${householdId}`, undefined, { cookie: ana.cookie })).status).toBe(200);
      // La protección de la cookie no se ha debilitado: sin `Origin`, 403; con otro, 403.
      expect((await call("PATCH", "/api/v1/me", { name: "CSRF" }, { cookie: ana.cookie, origin: null })).status).toBe(403);
      expect((await call("PATCH", "/api/v1/me", { name: "CSRF" }, { cookie: ana.cookie, origin: "https://otra.web" })).status).toBe(403);
      expect((await call("GET", "/api/v1/me", undefined, { cookie: ana.cookie })).json).toMatchObject({ name: "Ana desde el móvil" });
    });

    it("RF-NUC-155 (reservado a la sesión web): con una credencial de dispositivo no se cambia la contraseña ni se empareja otro dispositivo, tampoco conociendo la contraseña", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      const hashBefore = (await db().selectFrom("core_account").select("password").where("userId", "=", ana.id).executeTakeFirstOrThrow()).password;
      const pairingsBefore = (await pairingsOf(ana.id)).length;

      const change = await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { bearer: device.accessToken, origin: ORIGIN });
      expect(change.status, change.text).toBe(403);
      expect(change.json).toMatchObject({ code: "FORBIDDEN" });
      expect((await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { bearer: device.accessToken })).status).toBe(403);
      const pairing = await call("POST", "/api/v1/devices/pairings", {}, { bearer: device.accessToken, origin: ORIGIN });
      expect(pairing.status).toBe(403);

      expect((await db().selectFrom("core_account").select("password").where("userId", "=", ana.id).executeTakeFirstOrThrow()).password).toBe(hashBefore);
      expect((await pairingsOf(ana.id)).length).toBe(pairingsBefore);
      expect(await openSession(ana.email)).toContain(SESSION);
    });

    it("RF-NUC-155 (Bearer y cookie a la vez): manda la cabecera `Authorization` y la cookie se ignora, sea de quien sea; un Bearer que no vale nunca cae a la sesión", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const device = await pair(ana);

      // Bearer de Ana + cookie de Berta: es Ana.
      const mixed = await call("GET", "/api/v1/me", undefined, { bearer: device.accessToken, cookie: berta.cookie });
      expect(mixed.status).toBe(200);
      expect(mixed.json).toMatchObject({ id: ana.id });
      // …y lo reservado a la sesión web sigue vedado: la cookie de Berta no «presta» su sesión.
      const pairingsBefore = (await pairingsOf(berta.id)).length;
      expect((await call("POST", "/api/v1/devices/pairings", {}, { bearer: device.accessToken, cookie: berta.cookie, origin: ORIGIN })).status).toBe(403);
      const change = await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { bearer: device.accessToken, cookie: berta.cookie, origin: ORIGIN });
      expect(change.status).toBe(403);
      expect((await pairingsOf(berta.id)).length).toBe(pairingsBefore);
      expect((await pairingsOf(ana.id)).filter((row) => row.consumedAt === null)).toEqual([]);
      expect(await openSession(berta.email)).toContain(SESSION);
      expect(await openSession(ana.email)).toContain(SESSION);

      // Bearer que no vale + cookie válida: 401, nunca la sesión.
      for (const bearer of ["fgd_a_inventado", `fgd_a_${randomBytes(32).toString("base64url")}`, "fgr_clave", "cualquiera"]) {
        const reply = await call("GET", "/api/v1/me", undefined, { bearer, cookie: berta.cookie });
        expect(reply.status, bearer.slice(0, 6)).toBe(401);
      }
      const basic = await call("GET", "/api/v1/me", undefined, { cookie: berta.cookie, headers: { authorization: "Basic YTpi" } });
      expect(basic.status).toBe(401);
      // Revocado + cookie válida: DEVICE_REVOKED, no la sesión.
      await call("DELETE", `/api/v1/me/devices/${device.deviceId}`, undefined, { cookie: ana.cookie });
      expect((await call("GET", "/api/v1/me", undefined, { bearer: device.accessToken, cookie: ana.cookie })).json).toMatchObject({ code: "DEVICE_REVOKED" });
    });

    it("RF-NUC-155, RNF-NUC-02 (Bearer inválido): mal formado, desconocido, caducado o de otro tipo responden el MISMO 401, y tras 20 fallos por IP en 5 minutos, 429; un token válido no se bloquea", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      const expired = await pair(ana, { ...PHONE, name: "Caducado" });
      await patchDevice(expired.deviceId, { accessTokenExpiresAt: new Date(Date.now() - 1000) });
      const ip = "203.0.113.99";
      const bodies = new Set<string>();
      const bad = ["fgd_a_", "fgd_a_corto", `fgd_a_${randomBytes(32).toString("base64url")}`, expired.accessToken, device.refreshToken, "fgr_clave_de_api", "otro", `${device.accessToken}x`, device.accessToken.slice(0, -1), device.accessToken.toLowerCase()];
      for (const bearer of bad) {
        const reply = await call("GET", "/api/v1/me", undefined, { bearer, ip });
        expect(reply.status, bearer.slice(0, 8)).toBe(401);
        expect(reply.json).toMatchObject({ code: "UNAUTHORIZED" });
        bodies.add(reply.text);
      }
      for (const authorization of ["Bearer", "Bearer  ", "Basic YTpi", `Token ${device.accessToken}`, `Bearer ${device.accessToken} extra`]) {
        const reply = await call("GET", "/api/v1/me", undefined, { ip, headers: { authorization } });
        expect(reply.status, authorization.slice(0, 8)).toBe(401);
        bodies.add(reply.text);
      }
      // Nada distingue un motivo de otro.
      expect(bodies.size).toBe(1);

      // 15 fallos hasta aquí; con 5 más se agota el cupo y el siguiente es 429.
      for (let attempt = 0; attempt < 5; attempt += 1) expect((await call("GET", "/api/v1/me", undefined, { bearer: "fgd_a_inventado", ip })).status).toBe(401);
      const blocked = await call("GET", "/api/v1/me", undefined, { bearer: "fgd_a_inventado", ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      // Solo cuentan los fallos: el dispositivo bueno de esa misma red sigue entrando…
      expect((await me(device.accessToken, { ip })).status).toBe(200);
      // …y otra IP no se ve afectada.
      expect((await call("GET", "/api/v1/me", undefined, { bearer: "fgd_a_inventado" })).status).toBe(401);
      // En una ruta pública el Bearer malo no impide responder.
      expect((await call("GET", "/api/v1/meta", undefined, { bearer: "fgd_a_inventado", ip })).status).toBe(200);
    });

    it("RF-NUC-156 (usuario desactivado): sus dispositivos dejan de servir en la siguiente petición (401 DEVICE_REVOKED, USER_DISABLED), no renuevan, y un código suyo pendiente no se canjea; reactivarlo no los resucita", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const kept = await pair(berta);
      const first = await pair(ana);
      const second = await pair(ana, { ...PHONE, name: "Segundo" });
      const pending = await qrCode(ana);
      await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", ana.id).execute();

      const access = await me(first.accessToken);
      expect(access.status).toBe(401);
      expect(access.json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect(await deviceRow(first.deviceId)).toMatchObject({ revokedReason: "USER_DISABLED" });
      const renewal = await refresh(second.refreshToken);
      expect(renewal.status).toBe(401);
      expect(renewal.json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect(await deviceRow(second.deviceId)).toMatchObject({ revokedReason: "USER_DISABLED" });
      invalidCode(await token({ grant: "pairing_code", code: pending, device: PHONE }), "código de una cuenta desactivada");
      // Su sesión web tampoco crea códigos.
      expect((await createPairing(ana)).status).toBe(401);
      expect((await devicesOf(ana.id)).filter((row) => row.revokedAt === null)).toEqual([]);

      await db().updateTable("core_user").set({ disabledAt: null }).where("id", "=", ana.id).execute();
      expect((await me(first.accessToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
      expect((await me(kept.accessToken)).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Contraseña

  describe("contraseña y dispositivos", () => {
    const change = (user: User, body: Record<string, unknown>) => call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, ...body }, { cookie: user.cookie });

    it("RF-NUC-13 (desvincular dispositivos al cambiar): con la casilla marcada —o sin decir nada— todos los dispositivos quedan revocados (PASSWORD_CHANGED) en el mismo cambio; los de otra persona, no", async () => {
      const berta = await createUser("Berta");
      const untouched = await pair(berta);
      for (const body of [{ revokeDevices: true }, {}]) {
        const ana = await createUser("Ana");
        const first = await pair(ana);
        const second = await pair(ana, { ...PHONE, name: "Segundo" });
        const reply = await change(ana, body);
        expect(reply.status, reply.text).toBe(200);
        expect(reply.json).toMatchObject({ revokedDevices: 2 });
        for (const device of [first, second]) {
          expect(await deviceRow(device.deviceId)).toMatchObject({ revokedReason: "PASSWORD_CHANGED" });
          expect((await me(device.accessToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
          expect((await refresh(device.refreshToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
        }
        expect((await eventsOf(ana.id)).filter((kind) => kind === "device.revoked")).toHaveLength(2);
      }
      expect((await me(untouched.accessToken)).status).toBe(200);
    });

    it("RF-NUC-13 (desvincular dispositivos al cambiar): con la casilla desmarcada los dispositivos siguen funcionando, y con la contraseña actual equivocada no se revoca nada", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      const wrong = await call("POST", "/api/v1/me/password", { currentPassword: "no-es-la-contraseña", newPassword: NEW_PASSWORD, revokeDevices: true }, { cookie: ana.cookie });
      expect(wrong.status).toBe(403);
      expect((await me(device.accessToken)).status).toBe(200);

      const reply = await change(ana, { revokeDevices: false });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toMatchObject({ revokedDevices: 0 });
      expect((await me(device.accessToken)).status).toBe(200);
      expect((await refresh(device.refreshToken)).status).toBe(200);
      expect((await deviceRow(device.deviceId)).revokedAt).toBeNull();
    });

    it("RF-NUC-13 (restablecer): canjear el enlace de restablecimiento desvincula TODOS los dispositivos de la cuenta (PASSWORD_RESET) y ninguno ajeno", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const untouched = await pair(berta);
      const first = await pair(ana);
      const second = await pair(ana, { ...PHONE, name: "Segundo" });
      const link = await createPasswordReset(ana.email, { now: new Date() });
      const reply = await call("POST", "/api/v1/password-reset", { token: link?.token, password: NEW_PASSWORD });
      expect(reply.status, reply.text).toBe(200);
      for (const device of [first, second]) {
        expect(await deviceRow(device.deviceId)).toMatchObject({ revokedReason: "PASSWORD_RESET" });
        expect((await me(device.accessToken)).json).toMatchObject({ code: "DEVICE_REVOKED" });
      }
      expect((await me(untouched.accessToken)).status).toBe(200);
      // Un enlace que no sirve no revoca nada.
      const third = await createUser("Carla");
      const kept = await pair(third);
      expect((await call("POST", "/api/v1/password-reset", { token: "a".repeat(43), password: NEW_PASSWORD })).status).toBe(403);
      expect((await me(kept.accessToken)).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Metadatos y versiones

  describe("metadatos y compatibilidad de versiones", () => {
    it("RF-NUC-151: GET /api/v1/meta es pública, identifica el servidor y sus versiones, y no lleva nada sensible", async () => {
      const ana = await createUser("Ana");
      await pair(ana);
      const reply = await call("GET", "/api/v1/meta", undefined, { origin: null });
      expect(reply.status).toBe(200);
      expect(reply.json).toMatchObject({
        app: "fogarr",
        serverVersion: expect.stringMatching(/^\d+\.\d+\.\d+/) as unknown,
        api: { version: 1, revision: API_REVISION, minClientRevision: 1 },
        instanceName: "fogarr",
        features: { push: "expo", ocr: false, ephemeral: false, oidc: false, devicePairing: true },
      });
      expect(Object.keys(reply.json ?? {}).sort()).toEqual(["api", "app", "features", "instanceName", "serverVersion"]);
      // Ni recuentos, ni usuarios, ni la dirección de la base de datos, ni el secreto.
      expect(reply.text).not.toMatch(/users|households|devices"|count|postgres|secret/i);
      expect(reply.text).not.toContain(ana.email);
    });

    it("RF-NUC-151 (cabecera de revisión): toda respuesta de /api/v1 lleva X-Fogarr-Api-Revision, también los errores", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      const replies = [
        await call("GET", "/api/v1/meta"),
        await call("GET", "/api/v1/me"),
        await me(device.accessToken),
        await me("fgd_a_inventado"),
        await call("GET", "/api/v1/no-existe"),
        await call("GET", `/api/v1/households/${createId()}`, undefined, { bearer: device.accessToken }),
        await token({ grant: "pairing_code", code: "ZZZZ9999", device: PHONE }),
        await createPairing(ana, {}, { origin: "https://otra.web" }),
        await call("GET", "/api/v1/meta", undefined, { headers: { "x-fogarr-client": "mobile/0.0.1 (ios; build 1; api 0)" } }),
      ];
      expect(replies.map((reply) => reply.status)).toEqual([200, 401, 200, 401, 404, 404, 403, 403, 426]);
      for (const reply of replies) expect(reply.headers.get("x-fogarr-api-revision"), String(reply.status)).toBe(String(API_REVISION));
    });

    it("RF-NUC-158 (servidor): un cliente con revisión menor que minClientRevision recibe 426 CLIENT_TOO_OLD en cualquier ruta; uno al día o más nuevo, o sin cabecera, entra", async () => {
      const ana = await createUser("Ana");
      const device = await pair(ana);
      const old = { "x-fogarr-client": "mobile/0.0.1 (android; build 1; api 0)" };
      for (const reply of [
        await me(device.accessToken, { headers: old }),
        await call("GET", "/api/v1/meta", undefined, { headers: old }),
        await refresh(device.refreshToken, { headers: old }),
        await call("GET", "/api/v1/me", undefined, { cookie: ana.cookie, headers: old }),
      ]) {
        expect(reply.status).toBe(426);
        expect(reply.json).toMatchObject({ code: "CLIENT_TOO_OLD" });
      }
      // El token de refresco no se ha gastado en el intento rechazado.
      for (const client of [`mobile/1.6.0 (ios; build 57; api 1)`, `mobile/9.0.0 (ios; build 900; api ${API_REVISION + 50})`, "web/0.1.0"]) {
        expect((await me(device.accessToken, { headers: { "x-fogarr-client": client } })).status, client).toBe(200);
      }
      expect((await me(device.accessToken)).status).toBe(200);
      expect((await refresh(device.refreshToken)).status).toBe(200);
    });

    it("RF-NUC-158 (servidor): el dispositivo queda con la versión, la compilación y la revisión que la aplicación declara en X-Fogarr-Client, y se actualizan al renovar", async () => {
      const ana = await createUser("Ana");
      const code = await qrCode(ana);
      const paired = await token({ grant: "pairing_code", code, device: { name: "Móvil", platform: "IOS" } }, { headers: { "x-fogarr-client": "mobile/1.6.0 (ios; build 57; api 7)" } });
      expect(paired.status, paired.text).toBe(200);
      const credentials = paired.json as unknown as Credentials;
      expect(await deviceRow(credentials.deviceId)).toMatchObject({ appVersion: "1.6.0", appBuild: "57", apiRevision: 7 });
      expect((await refresh(credentials.refreshToken, { headers: { "x-fogarr-client": "mobile/1.7.2 (ios; build 61; api 9)" } })).status).toBe(200);
      expect(await deviceRow(credentials.deviceId)).toMatchObject({ appVersion: "1.7.2", appBuild: "61", apiRevision: 9 });
    });
  });
});
