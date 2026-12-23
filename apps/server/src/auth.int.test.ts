import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv, setupCodeOf } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Autenticación web de extremo a extremo contra PostgreSQL REAL: el arranque de verdad
// (`bootstrap` + `createApp`, con Better Auth) en memoria y sobre una base de datos recién
// creada, porque el asistente solo existe en una instalación sin usuarios.
//
// El orden importa: primero la instalación vacía, después el asistente y, con el
// administrador ya creado, el inicio y el cierre de sesión.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const ADMIN = { name: "Ana", email: "ana@fogarr.test" };
const SESSION = "__Secure-fogarr_session";

describe.skipIf(!integrationDatabaseAvailable())("autenticación web (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  /** El mismo servidor sin `FOGARR_TRUST_PROXY`: ignora `X-Forwarded-For`. */
  let untrusted: ReturnType<typeof createApp>;
  let ipCounter = 0;
  /** Una IP distinta por llamada, para que una prueba no gaste el cupo de otra. */
  const freshIp = () => `198.51.100.${(ipCounter += 1)}`;

  const env = (extra: Record<string, string> = {}) =>
    loadEnv({
      DATABASE_URL: database.url,
      FOGARR_URL: ORIGIN,
      FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
      FOGARR_WORKER: "off",
      FOGARR_TRUST_PROXY: "true",
      ...extra,
    });

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_auth");
    deps = await bootstrap(registry, env());
    app = createApp(deps);
    untrusted = createApp(await bootstrap(registry, env({ FOGARR_TRUST_PROXY: "false" })));
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  interface CallOptions {
    ip?: string;
    cookie?: string;
    origin?: string | null;
    headers?: Record<string, string>;
    server?: ReturnType<typeof createApp>;
  }
  async function call(method: string, path: string, body?: unknown, options: CallOptions = {}) {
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
  const sessionCookieOf = (setCookies: readonly string[]) => setCookies.find((cookie) => cookie.startsWith(`${SESSION}=`));
  const cookieHeader = (setCookie: string) => setCookie.split(";")[0] as string;
  const signIn = (email: string, password: string, options: CallOptions = {}) =>
    call("POST", "/api/auth/sign-in/email", { email, password }, options);
  async function openSession(email = ADMIN.email): Promise<string> {
    const response = await signIn(email, PASSWORD);
    expect(response.status).toBe(200);
    const cookie = sessionCookieOf(response.setCookies);
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookieHeader(cookie);
  }
  const me = (cookie: string, options: CallOptions = {}) => call("GET", "/api/v1/me", undefined, { cookie, ...options });
  const setupBody = (overrides: Record<string, unknown> = {}) => ({
    ...ADMIN,
    password: PASSWORD,
    household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    ...overrides,
  });
  const users = () => integrationDb().selectFrom("core_user").select(["id", "email", "isInstanceAdmin"]).execute();
  const sessionsOf = async (email: string) =>
    integrationDb()
      .selectFrom("core_session as s")
      .innerJoin("core_user as u", "u.id", "s.userId")
      .where("u.email", "=", email)
      .select(["s.id", "s.token", "s.expiresAt"])
      .execute();

  /** Usuario con cuenta de acceso creado a mano (como los que dejará la migración de killbill). */
  async function insertUser(email: string, passwordHash: string | null, extra: { disabledAt?: Date } = {}): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_user").values({ id, name: "Otra", email, ...extra }).execute();
    await integrationDb()
      .insertInto("core_account")
      .values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash })
      .execute();
    return id;
  }

  // ------------------------------------------------------------------ Asistente

  describe("asistente de instalación", () => {
    it("RF-NUC-02 (e): en una instalación vacía, GET /api/v1/setup solo dice que hace falta y que no pide código", async () => {
      const status = await call("GET", "/api/v1/setup");
      expect(status.status).toBe(200);
      expect(status.json).toEqual({ required: true, tokenRequired: false });
    });

    it("sin usuarios, ninguna ruta con datos responde y nadie puede iniciar sesión", async () => {
      expect((await call("GET", "/api/v1/me")).status).toBe(401);
      expect((await signIn(ADMIN.email, PASSWORD)).status).toBe(401);
    });

    it("RF-NUC-02 (a): una contraseña de menos de 10 caracteres, un correo mal formado o un módulo desconocido no crean nada", async () => {
      for (const body of [setupBody({ password: "corta-123" }), setupBody({ email: "no-es-un-correo" }), setupBody({ modules: ["inventado"] })]) {
        const response = await call("POST", "/api/v1/setup", body);
        expect(response.status).toBe(400);
      }
      const badZone = await call("POST", "/api/v1/setup", setupBody({ household: { name: "Casa", timezone: "Marte/Olimpo", currency: "EUR", locale: "es" } }));
      expect(badZone.status).toBe(422);
      expect(await users()).toEqual([]);
    });

    it("el asistente tiene límite de intentos por IP: el undécimo en 5 minutos recibe 429", async () => {
      const ip = freshIp();
      const invalid = setupBody({ household: { name: "Casa", timezone: "Marte/Olimpo", currency: "EUR", locale: "es" } });
      for (let attempt = 1; attempt <= 10; attempt += 1) {
        expect((await call("POST", "/api/v1/setup", invalid, { ip })).status, `intento ${attempt}`).toBe(422);
      }
      const blocked = await call("POST", "/api/v1/setup", setupBody(), { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      expect(await users()).toEqual([]);
    });

    it("una mutación del asistente con cookie desde otro origen se rechaza (CSRF)", async () => {
      const forged = await call("POST", "/api/v1/setup", setupBody(), { cookie: "fogarr_session=x", origin: "https://otra.web" });
      expect(forged.status).toBe(403);
      expect(await users()).toEqual([]);
    });

    // Con `FOGARR_SETUP_TOKEN`: el mismo servidor y la misma base de datos, todavía sin usuarios.
    describe("código de instalación", () => {
      const CODE = "codigo-de-instalacion-1234";
      let guarded: ReturnType<typeof createApp>;
      beforeAll(async () => {
        guarded = createApp(await bootstrap(registry, env({ FOGARR_SETUP_TOKEN: ` ${CODE} ` })));
      });
      const badZone = { household: { name: "Casa", timezone: "Marte/Olimpo", currency: "EUR", locale: "es" } };

      it("RF-NUC-03: con la variable, el estado dice que hace falta el código, sin decir cuál; meta no lo menciona", async () => {
        const status = await call("GET", "/api/v1/setup", undefined, { server: guarded });
        expect(status.json).toEqual({ required: true, tokenRequired: true });
        const meta = await call("GET", "/api/v1/meta", undefined, { server: guarded });
        expect(meta.status).toBe(200);
        expect(meta.text).not.toMatch(new RegExp(`${CODE}|setup`, "i"));
      });

      it("RF-NUC-03: sin código, vacío o con uno malo, el mismo 403 SETUP_TOKEN_REQUIRED, antes de mirar el resto y sin crear nada", async () => {
        const attempts = [{}, { setupToken: "" }, { setupToken: "otro-codigo-cualquiera" }, { setupToken: `${CODE}x` }, { setupToken: CODE.toUpperCase() }, badZone];
        const replies = [];
        for (const extra of attempts) replies.push(await call("POST", "/api/v1/setup", setupBody(extra), { server: guarded }));
        for (const reply of replies) {
          expect(reply.status).toBe(403);
          expect(reply.json).toMatchObject({ code: "SETUP_TOKEN_REQUIRED", status: 403 });
          expect(reply.text).toBe(replies[0]?.text);
          expect(reply.text).not.toContain(CODE);
          expect(reply.setCookies).toEqual([]);
        }
        expect(await users()).toEqual([]);
      });

      it("RF-NUC-03: cada código fallido cuenta para el límite: el undécimo intento recibe 429 aunque sea el bueno", async () => {
        const ip = freshIp();
        for (let attempt = 1; attempt <= 10; attempt += 1) {
          expect((await call("POST", "/api/v1/setup", setupBody({ setupToken: `malo-${attempt}` }), { ip, server: guarded })).status, `intento ${attempt}`).toBe(403);
        }
        const blocked = await call("POST", "/api/v1/setup", setupBody({ setupToken: CODE }), { ip, server: guarded });
        expect(blocked.status).toBe(429);
        expect(await users()).toEqual([]);
      });

      it("RF-NUC-03: con el código bueno, también con espacios alrededor, el asistente sigue adelante; sin la variable, un código de más se ignora", async () => {
        // La zona inválida se comprueba después del código: 422 demuestra que lo ha pasado sin gastar la instalación.
        expect((await call("POST", "/api/v1/setup", setupBody({ ...badZone, setupToken: ` ${CODE} ` }), { server: guarded })).status).toBe(422);
        expect((await call("POST", "/api/v1/setup", setupBody({ ...badZone, setupToken: "lo-que-sea" }))).status).toBe(422);
      });

      const check = (setupToken: string, options: CallOptions = {}) => call("POST", "/api/v1/setup/code", { setupToken }, { server: guarded, ...options });

      it("RF-NUC-03: el código se comprueba en el primer paso, sin crear nada y sin repetirlo en la respuesta", async () => {
        const good = await check(` ${CODE} `);
        expect([good.status, good.json]).toEqual([200, { valid: true }]);
        const bad = await check("otro-codigo-cualquiera");
        expect([bad.status, bad.json?.["code"]]).toEqual([403, "SETUP_TOKEN_REQUIRED"]);
        expect((await check("lo-que-sea", { server: app })).json).toEqual({ valid: true });
        expect(await users()).toEqual([]);
      });

      it("RF-NUC-03: comprobar códigos y completar el asistente gastan el mismo límite", async () => {
        const ip = freshIp();
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          expect((await check(`malo-${attempt}`, { ip })).status).toBe(403);
          expect((await call("POST", "/api/v1/setup", setupBody({ setupToken: `malo-${attempt}` }), { ip, server: guarded })).status).toBe(403);
        }
        expect((await check(CODE, { ip })).status).toBe(429);
      });

      it("RF-NUC-03: con una dirección pública y sin la variable, vale el código que genera el servidor, igual tras reiniciar; no sale en ninguna respuesta", async () => {
        const url = "http://203.0.113.7:3000";
        const publicEnv = env({ FOGARR_URL: url });
        const code = setupCodeOf(publicEnv)?.secret.reveal() ?? "";
        const boot = async () => createApp(await bootstrap(registry, env({ FOGARR_URL: url })));
        for (const server of [await boot(), await boot()]) {
          const options = { server, origin: url };
          const status = await call("GET", "/api/v1/setup", undefined, options);
          expect(status.json).toEqual({ required: true, tokenRequired: true });
          const refused = await call("POST", "/api/v1/setup", setupBody(), options);
          expect(refused.status).toBe(403);
          const meta = await call("GET", "/api/v1/meta", undefined, options);
          const accepted = await check(code, options);
          expect(accepted.json).toEqual({ valid: true });
          for (const reply of [status, refused, meta, accepted]) expect(reply.text).not.toContain(code);
        }
        expect(await users()).toEqual([]);
      });
    });

    let adminCookie = "";
    let householdId = "";

    it("RF-NUC-02 (c): dos envíos simultáneos crean un solo administrador; el otro recibe 409 SETUP_ALREADY_DONE", async () => {
      const [first, second] = await Promise.all([
        call("POST", "/api/v1/setup", setupBody()),
        call("POST", "/api/v1/setup", setupBody({ name: "Intruso", email: "intruso@fogarr.test" })),
      ]);
      const responses = [first, second];
      expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
      const loser = responses.find((response) => response.status === 409);
      expect(loser?.json).toMatchObject({ code: "SETUP_ALREADY_DONE", status: 409 });
      expect(sessionCookieOf(loser?.setCookies ?? [])).toBeUndefined();

      const created = await users();
      expect(created).toHaveLength(1);
      expect(created[0]?.isInstanceAdmin).toBe(true);
      // Para el resto de la batería, el administrador es quien haya ganado la carrera.
      const winner = responses.find((response) => response.status === 201);
      ADMIN.email = created[0]?.email ?? "";
      ADMIN.name = ADMIN.email.startsWith("intruso") ? "Intruso" : "Ana";
      adminCookie = cookieHeader(sessionCookieOf(winner?.setCookies ?? []) ?? "");
      householdId = String(winner?.json?.["householdId"]);
      expect(winner?.json).toMatchObject({ userId: created[0]?.id });
    });

    it("RF-NUC-02: crea el administrador, su hogar PERSONAL y su primer hogar HOME, con su miembro OWNER y sus módulos", async () => {
      const root = integrationDb();
      const households = await root
        .selectFrom("core_household as h")
        .innerJoin("core_member as m", "m.householdId", "h.id")
        .select(["h.id", "h.name", "h.type", "h.status", "h.timezone", "h.currency", "h.locale", "m.role", "m.status as memberStatus", "m.displayName"])
        .orderBy("h.type")
        .execute();
      expect(households.map((row) => row.type).sort()).toEqual(["HOME", "PERSONAL"]);
      for (const row of households) {
        expect(row).toMatchObject({ status: "ACTIVE", role: "OWNER", memberStatus: "ACTIVE", displayName: ADMIN.name, timezone: "Europe/Madrid", currency: "EUR", locale: "es" });
      }
      const personal = households.find((row) => row.type === "PERSONAL");
      const home = households.find((row) => row.type === "HOME");
      expect(personal?.name).toBe("Personal");
      expect(home).toMatchObject({ id: householdId, name: "Casa" });
      const modules = async (id: string) =>
        (await root.selectFrom("core_household_module").select("moduleId").where("householdId", "=", id).where("enabled", "=", true).execute())
          .map((row) => row.moduleId)
          .sort();
      expect(await modules(personal?.id ?? "")).toEqual(["expenses", "lists"]);
      expect(await modules(householdId)).toEqual(
        registry.descriptors.filter((descriptor) => descriptor.defaultEnabled.HOME).map((descriptor) => descriptor.id).sort(),
      );
      // La contraseña se guarda como hash scrypt, nunca en claro ni como bcrypt.
      const account = await root.selectFrom("core_account").select(["providerId", "password"]).executeTakeFirstOrThrow();
      expect(account.providerId).toBe("credential");
      expect(account.password).not.toContain(PASSWORD);
      expect(account.password?.startsWith("$2")).toBe(false);
    });

    it("RF-LIS-06 CA3, RF-NUC-57: los dos hogares del asistente nacen con su lista «Compra», una cada uno, vacía y de todo el hogar", async () => {
      const lists = await integrationDb()
        .selectFrom("lists_list as l")
        .innerJoin("core_household as h", "h.id", "l.householdId")
        .select(["h.type as household", "l.name", "l.type", "l.visibility"])
        .orderBy("h.type")
        .execute();
      const list = { name: "Compra", type: "SHOPPING", visibility: "HOUSEHOLD" };
      expect(lists).toHaveLength(2);
      expect(lists).toEqual(expect.arrayContaining([{ household: "PERSONAL", ...list }, { household: "HOME", ...list }]));
      expect(await integrationDb().selectFrom("lists_item").select("id").execute()).toEqual([]);
    });

    it("RF-NUC-02 (b): al terminar hay una sesión abierta que da acceso al usuario y a su hogar", async () => {
      expect(adminCookie).toContain(`${SESSION}=`);
      const profile = await me(adminCookie);
      expect(profile.status).toBe(200);
      expect(profile.json).toMatchObject({ name: ADMIN.name, email: ADMIN.email, isInstanceAdmin: true });
      const households = profile.json?.["households"] as Array<{ id: string; type: string; role: string }>;
      expect(households.map((household) => household.type).sort()).toEqual(["HOME", "PERSONAL"]);
      expect(households.every((household) => household.role === "OWNER")).toBe(true);
      const household = await call("GET", `/api/v1/households/${householdId}`, undefined, { cookie: adminCookie });
      expect(household.status).toBe(200);
      expect(household.json).toMatchObject({ id: householdId, type: "HOME", member: { role: "OWNER" } });
    });

    it("RF-NUC-02 (d): con un usuario ya creado, POST /api/v1/setup responde 404 y no crea nada", async () => {
      for (const options of [{}, { cookie: adminCookie }]) {
        const again = await call("POST", "/api/v1/setup", setupBody({ email: "otro@fogarr.test" }), options);
        expect(again.status).toBe(404);
        expect(again.json).toMatchObject({ code: "NOT_FOUND" });
      }
      expect(await users()).toHaveLength(1);
    });

    it("RF-NUC-02 (e): después, GET /api/v1/setup sigue devolviendo solo { required }", async () => {
      expect((await call("GET", "/api/v1/setup")).json).toEqual({ required: false });
    });

    it("RF-NUC-03: completado el asistente, la variable no cambia nada: el estado sigue siendo { required: false } y el envío, 404 con código o sin él", async () => {
      const server = createApp(await bootstrap(registry, env({ FOGARR_SETUP_TOKEN: "codigo-de-instalacion-1234" })));
      expect((await call("GET", "/api/v1/setup", undefined, { server })).json).toEqual({ required: false });
      for (const setupToken of [undefined, "malo", "codigo-de-instalacion-1234"]) {
        expect((await call("POST", "/api/v1/setup", setupBody({ setupToken }), { server })).status).toBe(404);
        expect((await call("POST", "/api/v1/setup/code", { setupToken: setupToken ?? "" }, { server })).status).toBe(404);
      }
    });
  });

  // ------------------------------------------------------------------ Inicio y cierre de sesión

  describe("inicio y cierre de sesión", () => {
    it("RF-NUC-11: correo y contraseña correctos abren una sesión guardada en core_session, de 30 días", async () => {
      const before = (await sessionsOf(ADMIN.email)).length;
      const response = await signIn(ADMIN.email, PASSWORD);
      expect(response.status).toBe(200);
      const rows = await sessionsOf(ADMIN.email);
      expect(rows).toHaveLength(before + 1);
      const days = ((rows.at(-1)?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
      expect(Math.max(...rows.map((row) => (row.expiresAt.getTime() - Date.now()) / 86_400_000))).toBeGreaterThan(29.9);
      expect(days).toBeLessThanOrEqual(30);
    });

    it("la cookie de sesión es HttpOnly, SameSite=Lax, Secure con una FOGARR_URL https, sin Domain y con el prefijo __Secure-", async () => {
      const response = await signIn(ADMIN.email, PASSWORD);
      const cookie = sessionCookieOf(response.setCookies) ?? "";
      const attributes = cookie.split(";").slice(1).map((part) => part.trim().toLowerCase());
      expect(attributes).toContain("httponly");
      expect(attributes).toContain("secure");
      expect(attributes).toContain("samesite=lax");
      expect(attributes).toContain("path=/");
      expect(attributes.some((attribute) => attribute.startsWith("domain"))).toBe(false);
      expect(attributes).toContain(`max-age=${30 * 24 * 60 * 60}`);
      // Ninguna otra cookie se escapa sin esos atributos.
      for (const other of response.setCookies) expect(other.toLowerCase()).toContain("httponly");
      expect(response.headers.get("cache-control")).toBe("no-store");
    });

    it("solo con FOGARR_INSECURE_COOKIES=true (http en red local) la cookie va sin Secure", async () => {
      const lan = createApp(await bootstrap(registry, env({ FOGARR_URL: "http://192.168.1.20:3000", FOGARR_INSECURE_COOKIES: "true" })));
      const response = await signIn(ADMIN.email, PASSWORD, { server: lan, origin: "http://192.168.1.20:3000" });
      expect(response.status).toBe(200);
      const cookie = response.setCookies.find((value) => value.startsWith("fogarr_session=")) ?? "";
      const attributes = cookie.split(";").slice(1).map((part) => part.trim().toLowerCase());
      expect(attributes).toContain("httponly");
      expect(attributes).toContain("samesite=lax");
      expect(attributes).not.toContain("secure");
      // Sin la variable, una URL http sigue llevando Secure: no se degrada en silencio.
      const strict = createApp(await bootstrap(registry, env({ FOGARR_URL: "http://192.168.1.20:3000" })));
      const secure = await signIn(ADMIN.email, PASSWORD, { server: strict, origin: "http://192.168.1.20:3000" });
      expect(sessionCookieOf(secure.setCookies)?.toLowerCase()).toContain("secure");
    });

    it("RF-NUC-11: contraseña incorrecta, usuario inexistente y usuario sin contraseña devuelven el mismo error genérico", async () => {
      await insertUser("sin-clave@fogarr.test", null);
      const wrong = await signIn(ADMIN.email, "no-es-la-contraseña");
      const unknown = await signIn("nadie@fogarr.test", "no-es-la-contraseña");
      const passwordless = await signIn("sin-clave@fogarr.test", "no-es-la-contraseña");
      for (const response of [wrong, unknown, passwordless]) {
        expect(response.status).toBe(401);
        expect(response.setCookies).toEqual([]);
      }
      expect(unknown.text).toBe(wrong.text);
      expect(passwordless.text).toBe(wrong.text);
      expect(wrong.text).not.toMatch(/not found|no existe|exist/i);
      const headerNames = (response: { headers: Headers }) => [...response.headers.keys()].filter((name) => name !== "x-request-id").sort();
      expect(headerNames(unknown)).toEqual(headerNames(wrong));
    });

    it("RF-NUC-11: el tiempo de respuesta no delata si el correo existe (se calcula un hash en los dos casos)", async () => {
      const time = async (email: string) => {
        const samples: number[] = [];
        for (let round = 0; round < 5; round += 1) {
          const startedAt = performance.now();
          await signIn(email, "no-es-la-contraseña");
          samples.push(performance.now() - startedAt);
        }
        return samples.sort((a, b) => a - b)[2] as number;
      };
      await time(ADMIN.email); // calentamiento
      const existing = await time(ADMIN.email);
      const missing = await time("nadie@fogarr.test");
      // Un usuario inexistente no responde «al instante»: cuesta lo mismo que verificar un hash.
      expect(missing / existing, `existente ${existing.toFixed(1)} ms, inexistente ${missing.toFixed(1)} ms`).toBeGreaterThan(0.5);
      expect(missing / existing).toBeLessThan(2);
    });

    it("el correo no distingue mayúsculas: es la misma cuenta", async () => {
      const response = await signIn(ADMIN.email.toUpperCase(), PASSWORD);
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({ user: { email: ADMIN.email } });
    });

    it("RF-NUC-11: el undécimo intento desde una IP en 5 minutos recibe 429, también con la contraseña correcta y aunque cambien el correo o sus mayúsculas", async () => {
      const ip = freshIp();
      const variants = [ADMIN.email, ADMIN.email.toUpperCase(), "Ana@Fogarr.Test", "otra@fogarr.test", "ANA@fogarr.test"];
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const response = await signIn(variants[attempt % variants.length] as string, "no-es-la-contraseña", { ip });
        expect(response.status, `intento ${attempt + 1}`).toBe(401);
      }
      const blocked = await signIn(ADMIN.email, PASSWORD, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED", status: 429 });
      expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(blocked.setCookies).toEqual([]);
      // El contador vive en PostgreSQL (vale con varias réplicas y tras un reinicio)…
      const counters = await integrationDb().selectFrom("core_rate_limit").select(["key", "count"]).where("key", "=", `sign-in:${ip}`).execute();
      expect(counters.reduce((total, row) => total + row.count, 0)).toBe(11);
      // …y es por IP: desde otra, la misma cuenta entra.
      expect((await signIn(ADMIN.email, PASSWORD)).status).toBe(200);
    });

    it("el límite no se esquiva falsificando X-Forwarded-For: sin FOGARR_TRUST_PROXY la cabecera se ignora", async () => {
      // El resto de la batería llega por `app` (con proxy de confianza) y no gasta este cupo.
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 11; attempt += 1) {
        statuses.push((await signIn(ADMIN.email, "no-es-la-contraseña", { server: untrusted, ip: freshIp() })).status);
      }
      expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
      expect(statuses[10]).toBe(429);
    });

    it("RF-NUC-11: cerrar sesión borra la fila de core_session y la cookie copiada recibe 401", async () => {
      const cookie = await openSession();
      expect((await me(cookie)).status).toBe(200);
      const before = (await sessionsOf(ADMIN.email)).length;

      const out = await call("POST", "/api/auth/sign-out", {}, { cookie });
      expect(out.status).toBe(200);
      // La respuesta borra la cookie del navegador…
      expect(sessionCookieOf(out.setCookies)?.toLowerCase()).toContain("max-age=0");
      // …y, sobre todo, la sesión deja de existir en el servidor.
      expect(await sessionsOf(ADMIN.email)).toHaveLength(before - 1);
      const copied = await me(cookie);
      expect(copied.status).toBe(401);
      expect(copied.json).toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("una sesión caducada, borrada o con la cookie manipulada recibe 401", async () => {
      const expired = await openSession();
      const deleted = await openSession();
      const [tokenOfExpired] = decodeURIComponent(expired.split("=")[1] ?? "").split(".");
      const [tokenOfDeleted] = decodeURIComponent(deleted.split("=")[1] ?? "").split(".");
      const root = integrationDb();
      await root.updateTable("core_session").set({ expiresAt: new Date(Date.now() - 1000) }).where("token", "=", tokenOfExpired ?? "").execute();
      expect((await root.deleteFrom("core_session").where("token", "=", tokenOfDeleted ?? "").executeTakeFirst()).numDeletedRows).toBe(1n);
      expect((await me(expired)).status).toBe(401);
      expect((await me(deleted)).status).toBe(401);

      // El token solo, sin la firma del servidor, no vale; con otra firma, tampoco.
      const valid = await openSession();
      const [name, value = ""] = valid.split("=");
      const [token] = decodeURIComponent(value).split(".");
      expect((await me(`${name}=${token}`)).status).toBe(401);
      expect((await me(`${name}=${encodeURIComponent(`${token}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`)}`)).status).toBe(401);
      expect((await me(valid)).status).toBe(200);
    });

    it("RF-NUC-11: la sesión es deslizante: al usarla pasado un día se alarga a 30 días y se renueva la cookie", async () => {
      const cookie = await openSession();
      const [token] = decodeURIComponent(cookie.split("=")[1] ?? "").split(".");
      const root = integrationDb();
      const inTenDays = new Date(Date.now() + 10 * 86_400_000);
      await root.updateTable("core_session").set({ expiresAt: inTenDays }).where("token", "=", token ?? "").execute();
      const used = await me(cookie);
      expect(used.status).toBe(200);
      expect(sessionCookieOf(used.setCookies)?.toLowerCase()).toContain(`max-age=${30 * 24 * 60 * 60}`);
      const row = await root.selectFrom("core_session").select("expiresAt").where("token", "=", token ?? "").executeTakeFirstOrThrow();
      expect((row.expiresAt.getTime() - Date.now()) / 86_400_000).toBeGreaterThan(29.9);
      // Recién renovada, no se vuelve a escribir en cada petición.
      expect(sessionCookieOf((await me(cookie)).setCookies)).toBeUndefined();
    });

    it("RF-NUC-18 (inicio de sesión): una cuenta desactivada recibe lo mismo que una contraseña incorrecta, sin cookie", async () => {
      const account = await integrationDb().selectFrom("core_account").select("password").where("password", "is not", null).executeTakeFirstOrThrow();
      const hash = account.password;
      await insertUser("desactivada@fogarr.test", hash, { disabledAt: new Date() });
      const response = await signIn("desactivada@fogarr.test", PASSWORD);
      const wrong = await signIn("desactivada@fogarr.test", "no-es-la-contraseña");
      expect([response.status, response.json, response.setCookies]).toEqual([wrong.status, wrong.json, wrong.setCookies]);
      expect(response.status).toBe(401);
      expect(response.setCookies).toEqual([]);
    });

    it("una contraseña heredada de killbill (bcrypt) sigue valiendo y se re-hashea a scrypt al entrar", async () => {
      const legacy = await bcrypt.hash(PASSWORD, 10);
      const id = await insertUser("heredada@fogarr.test", legacy);
      expect((await signIn("heredada@fogarr.test", "no-es-la-contraseña")).status).toBe(401);
      const stored = () => integrationDb().selectFrom("core_account").select(["password", "updatedAt"]).where("userId", "=", id).executeTakeFirstOrThrow();
      const { password: imported, updatedAt } = await stored();
      expect(imported).toBe(legacy);
      expect((await signIn("heredada@fogarr.test", PASSWORD)).status).toBe(200);
      const upgraded = (await stored()).password ?? "";
      expect(upgraded.startsWith("$2")).toBe(false);
      expect(upgraded).not.toBe(legacy);
      // `updatedAt` dice «alguien cambió la contraseña», y aquí nadie la ha cambiado: el importador de
      // killbill distingue así las dos cosas (07-migracion-desde-killbill.md, apartado 7).
      expect((await stored()).updatedAt).toEqual(updatedAt);
      expect((await signIn("heredada@fogarr.test", PASSWORD)).status).toBe(200);
    });

    it("con cabecera Authorization la cookie se ignora: una sesión válida más un Bearer cualquiera es 401", async () => {
      const cookie = await openSession();
      for (const authorization of ["Bearer fgd_a_inventado", "Bearer fgr_inventada", "Bearer otro"]) {
        expect((await me(cookie, { headers: { authorization } })).status).toBe(401);
      }
    });
  });

  // ------------------------------------------------------------------ CSRF y superficie expuesta

  describe("protección CSRF y rutas de /api/auth", () => {
    it("el inicio de sesión exige el origen propio aunque no haya cookie (no se puede iniciar una sesión desde otra web)", async () => {
      const credentials = { email: ADMIN.email, password: PASSWORD };
      const foreign = await call("POST", "/api/auth/sign-in/email", credentials, { origin: "https://otra.web" });
      const missing = await call("POST", "/api/auth/sign-in/email", credentials, { origin: null });
      const subdomain = await call("POST", "/api/auth/sign-in/email", credentials, { origin: "https://fogarr.test.otra.web" });
      for (const response of [foreign, missing, subdomain]) {
        expect(response.status).toBe(403);
        expect(response.json).toMatchObject({ code: response === missing ? "FORBIDDEN" : "WRONG_ADDRESS" });
        expect(response.setCookies).toEqual([]);
      }
      // Sin `Origin` (navegadores antiguos) vale `Sec-Fetch-Site: same-origin`; `cross-site`, no.
      const sameOrigin = await call("POST", "/api/auth/sign-in/email", credentials, { origin: null, headers: { "sec-fetch-site": "same-origin" } });
      expect(sameOrigin.status).toBe(200);
      const crossSite = await call("POST", "/api/auth/sign-in/email", credentials, { origin: null, headers: { "sec-fetch-site": "cross-site" } });
      expect(crossSite.status).toBe(403);
    });

    it("un formulario de otra web no puede iniciar ni cerrar sesión: solo se acepta JSON", async () => {
      const form = "email=ana%40fogarr.test&password=x";
      for (const contentType of ["application/x-www-form-urlencoded", "text/plain", "multipart/form-data; boundary=x"]) {
        const sameOriginForm = await call("POST", "/api/auth/sign-in/email", form, { headers: { "content-type": contentType } });
        expect([400, 403, 415], contentType).toContain(sameOriginForm.status);
        expect(sameOriginForm.setCookies).toEqual([]);
      }
      const urlencoded = await call("POST", "/api/auth/sign-in/email", form, { headers: { "content-type": "application/x-www-form-urlencoded" } });
      expect(urlencoded.status).toBe(403);
    });

    it("cerrar sesión desde otro origen se rechaza y la sesión sigue viva", async () => {
      const cookie = await openSession();
      expect((await call("POST", "/api/auth/sign-out", {}, { cookie, origin: "https://otra.web" })).status).toBe(403);
      expect((await call("POST", "/api/auth/sign-out", {}, { cookie, origin: null })).status).toBe(403);
      expect((await call("GET", "/api/auth/sign-out", undefined, { cookie })).status).toBe(404);
      expect((await me(cookie)).status).toBe(200);
    });

    it("una mutación de /api/v1 con la cookie de sesión desde otro origen recibe 403", async () => {
      const cookie = await openSession();
      const forged = await call("POST", "/api/v1/setup", setupBody(), { cookie, origin: "https://otra.web" });
      expect(forged.status).toBe(403);
      expect(forged.json).toMatchObject({ code: "WRONG_ADDRESS" });
    });

    it("de Better Auth solo existen el inicio y el cierre de sesión: registro, restablecimiento, OAuth y el resto responden 404", async () => {
      const cookie = await openSession();
      const before = await users();
      const hidden: Array<[string, string, unknown?]> = [
        ["POST", "/sign-up/email", { name: "Colado", email: "colado@fogarr.test", password: PASSWORD }],
        ["POST", "/request-password-reset", { email: ADMIN.email }],
        ["POST", "/forget-password", { email: ADMIN.email }],
        ["POST", "/reset-password", { newPassword: PASSWORD, token: "x" }],
        ["GET", "/reset-password/x"],
        ["POST", "/change-password", { currentPassword: PASSWORD, newPassword: `${PASSWORD}-2` }],
        ["POST", "/change-email", { newEmail: "otra@fogarr.test" }],
        ["POST", "/update-user", { name: "Otro nombre" }],
        ["POST", "/delete-user", { password: PASSWORD }],
        ["GET", "/delete-user/callback"],
        ["POST", "/verify-password", { password: PASSWORD }],
        ["POST", "/send-verification-email", { email: ADMIN.email }],
        ["GET", "/verify-email?token=x"],
        ["POST", "/sign-in/social", { provider: "github" }],
        ["GET", "/callback/github"],
        ["POST", "/callback/github", {}],
        ["POST", "/link-social", { provider: "github" }],
        ["POST", "/unlink-account", { providerId: "credential" }],
        ["GET", "/list-accounts"],
        ["POST", "/get-access-token", { providerId: "github" }],
        ["POST", "/refresh-token", { providerId: "github" }],
        ["GET", "/account-info"],
        ["GET", "/get-session"],
        ["POST", "/get-session", {}],
        ["GET", "/list-sessions"],
        ["POST", "/revoke-session", { token: "x" }],
        ["POST", "/revoke-sessions", {}],
        ["POST", "/revoke-other-sessions", {}],
        ["POST", "/update-session", {}],
        ["GET", "/ok"],
        ["GET", "/error"],
        ["GET", "/sign-in/email"],
        ["POST", "/sign-in/email/", { email: ADMIN.email, password: PASSWORD }],
        ["POST", "/SIGN-IN/EMAIL", { email: ADMIN.email, password: PASSWORD }],
        ["POST", "/sign-in/username", { username: "ana", password: PASSWORD }],
        ["POST", "/sign-in/anonymous", {}],
        ["POST", "/sign-in/magic-link", { email: ADMIN.email }],
        ["GET", "/open-api/generate-schema"],
        ["GET", "/reference"],
        ["GET", ""],
        ["GET", "/"],
      ];
      for (const [method, path, body] of hidden) {
        const response = await call(method, `/api/auth${path}`, body, { cookie });
        expect(response.status, `${method} ${path}`).toBe(404);
        expect(response.json, `${method} ${path}`).toMatchObject({ code: "NOT_FOUND" });
        expect(response.setCookies, `${method} ${path}`).toEqual([]);
      }
      expect(await users()).toEqual(before);
      expect((await signIn(ADMIN.email, PASSWORD)).status).toBe(200);
    });

    it("un cuerpo desproporcionado para un inicio de sesión se corta con 413", async () => {
      const response = await signIn(ADMIN.email, "x".repeat(20_000), { headers: { "content-length": "20100" } });
      expect(response.status).toBe(413);
    });

    it("una contraseña fuera de los límites de longitud no llega a verificarse", async () => {
      const response = await signIn(ADMIN.email, "x".repeat(200));
      expect([400, 401]).toContain(response.status);
      expect(response.setCookies).toEqual([]);
    });
  });
});
