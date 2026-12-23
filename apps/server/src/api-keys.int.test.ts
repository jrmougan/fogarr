import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AnyContractProcedure } from "@orpc/contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { contract } from "@fogarr/api/contract";
import { API_KEY_MAX_ACTIVE, API_KEY_PATTERN, type MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { runCleanup } from "@/core/maintenance";
import { forEachConcurrently } from "@/core/testing/concurrency";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, seedReplicated, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { createPasswordReset } from "@/core/users";
import { registry } from "@/modules/registry";
import { createApp, WEB_ONLY_API_ROUTES } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Claves de API de extremo a extremo contra PostgreSQL REAL: el arranque de verdad
// (`bootstrap` + `createApp`, con Better Auth) en memoria, sobre una base de datos recién
// creada. ESTA PRUEBA HACE DE SCRIPT: crea la clave con la sesión web y llama a la API solo
// con `Authorization: Bearer fgr_…`, sin cookie ni `Origin`. Demuestra, una por una, las
// propiedades de seguridad del cambio `docs/cambios/2026-12-09-claves-de-api.md`.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const NEW_PASSWORD = "otra-contraseña-distinta";
const SESSION = "__Secure-fogarr_session";
const SECRET = "int-0123456789abcdef0123456789abcdef0123456789";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Un PNG válido de 1 × 1. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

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
}

interface CreatedKey {
  id: string;
  key: string;
  name: string;
  prefix: string;
  household: { id: string; name: string } | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  expired: boolean;
}

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const randomKey = () => `fgr_${randomBytes(32).toString("base64url")}`;

function isProcedure(value: unknown): value is AnyContractProcedure {
  return typeof value === "object" && value !== null && "~orpc" in value;
}
/** Todos los procedimientos del contrato con su método y su ruta. */
function procedures(node: unknown, trail: string[] = []): Array<{ name: string; method: string; path: string }> {
  if (isProcedure(node)) return [{ name: trail.join("."), method: node["~orpc"].route.method ?? "POST", path: node["~orpc"].route.path ?? "" }];
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, child]) => procedures(child, [...trail, key]));
}
const householdRoutes = procedures(contract).filter((procedure) => procedure.path.includes("{householdId}"));

describe.skipIf(!integrationDatabaseAvailable())("claves de API personales (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let passwordHash = "";
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-api-keys-"));
  /** Una IP distinta por llamada, para que una prueba no gaste el cupo de otra. */
  const freshIp = () => {
    ipCounter += 1;
    return `10.${Math.floor(ipCounter / 62500) % 250}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
  };

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_api_keys");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    passwordHash = await hashPassword(PASSWORD);
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function send(method: string, url: string, init: { headers: Record<string, string>; body?: BodyInit }): Promise<Reply> {
    const response = await app.request(url, { method, headers: init.headers, ...(init.body === undefined ? {} : { body: init.body }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  function headersOf(options: CallOptions): Record<string, string> {
    const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? freshIp(), ...options.headers };
    // La web envía `Origin`; un script (Bearer) no es un navegador y no lo envía.
    if (options.origin !== null && (options.origin !== undefined || options.bearer === undefined)) headers["origin"] = options.origin ?? ORIGIN;
    if (options.cookie) headers["cookie"] = options.cookie;
    if (options.bearer !== undefined) headers["authorization"] = `Bearer ${options.bearer}`;
    return headers;
  }

  function call(method: string, url: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers = headersOf(options);
    if (body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
    return send(method, url, { headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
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
    const email = `${name.toLowerCase()}-${userCounter}@claves.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email, locale: "es" }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, name, email, cookie: await openSession(email) };
  }

  const db = () => integrationDb();
  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const KEYS = "/api/v1/me/api-keys";

  /** Crea un hogar `HOME` con la sesión de ese usuario (queda como `OWNER`). */
  async function createHousehold(owner: User, name: string): Promise<string> {
    const reply = await call("POST", "/api/v1/households", { name, type: "HOME" }, { cookie: owner.cookie });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json?.["id"]);
  }
  /** Mete a un usuario en un hogar directamente en la base de datos (lo que hace una invitación). */
  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await db().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  const memberOf = async (householdId: string, user: User) =>
    (await db().selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", user.id).executeTakeFirstOrThrow()).id;

  const createKeyRaw = (user: User, body: Record<string, unknown> = {}, options: CallOptions = {}) => call("POST", KEYS, { name: "Script", ...body }, { cookie: user.cookie, ...options });
  async function createKey(user: User, body: Record<string, unknown> = {}): Promise<CreatedKey> {
    const reply = await createKeyRaw(user, body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as CreatedKey;
  }
  const listKeys = async (user: User) => ((await call("GET", KEYS, undefined, { cookie: user.cookie })).json?.["items"] ?? []) as Array<Record<string, unknown>>;
  const revokeKey = (user: User, id: string, options: CallOptions = {}) => call("DELETE", `${KEYS}/${id}`, undefined, { cookie: user.cookie, ...options });
  const me = (bearer: string, options: CallOptions = {}) => call("GET", "/api/v1/me", undefined, { bearer, ...options });
  const keyRow = (id: string) => db().selectFrom("core_api_key").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const keysOf = (userId: string) => db().selectFrom("core_api_key").selectAll().where("userId", "=", userId).execute();
  const patchKey = (id: string, values: Record<string, unknown>) => db().updateTable("core_api_key").set(values).where("id", "=", id).execute();
  const eventsOf = async (userId: string) => (await db().selectFrom("core_security_event").selectAll().where("userId", "=", userId).orderBy("createdAt", "asc").execute()).map((event) => event.kind);
  /** Identificadores de una lista de la respuesta (`items`, `households`…). */
  const idsOf = (reply: Reply, field: string) => ((reply.json?.[field] ?? []) as Array<{ id: string }>).map((item) => item.id);
  const unauthorized = (reply: Reply, label = "") => {
    expect(reply.status, `${label} ${reply.text}`).toBe(401);
    expect(reply.json, label).toMatchObject({ code: "UNAUTHORIZED" });
  };
  const forbidden = (reply: Reply, label = "") => {
    expect(reply.status, `${label} ${reply.text}`).toBe(403);
    expect(reply.json, label).toMatchObject({ code: "FORBIDDEN" });
  };
  /** Empareja un dispositivo de ese usuario (código QR) y devuelve su token de acceso. */
  async function pairDevice(user: User): Promise<{ deviceId: string; accessToken: string }> {
    const pairing = await call("POST", "/api/v1/devices/pairings", {}, { cookie: user.cookie });
    expect(pairing.status, pairing.text).toBe(201);
    const credentials = await call("POST", "/api/v1/devices/token", { grant: "pairing_code", code: pairing.json?.["code"], device: { name: `Móvil de ${user.name}`, platform: "ANDROID" } }, { origin: null });
    expect(credentials.status, credentials.text).toBe(200);
    return credentials.json as unknown as { deviceId: string; accessToken: string };
  }

  // ------------------------------------------------------------------ Crear y listar

  describe("crear, listar y guardar solo el hash", () => {
    it("RF-NUC-140 (crear): con sesión web se crea una clave `fgr_…` de 256 bits, con nombre, 90 días por defecto y sin hogar; la respuesta de creación es la única que lleva la clave y no se guarda en caché", async () => {
      const ana = await createUser("Ana");
      const before = Date.now();
      const reply = await createKeyRaw(ana, { name: "  Copias nocturnas  " });
      expect(reply.status, reply.text).toBe(201);
      expect(reply.headers.get("cache-control")).toBe("private, no-store");
      const created = reply.json as unknown as CreatedKey;
      expect(created.key).toMatch(API_KEY_PATTERN);
      expect(created).toMatchObject({ name: "Copias nocturnas", prefix: created.key.slice(0, 8), household: null, lastUsedAt: null, expired: false });
      const lifetime = new Date(created.expiresAt).getTime() - before;
      expect(lifetime).toBeGreaterThanOrEqual(90 * DAY - MINUTE);
      expect(lifetime).toBeLessThanOrEqual(90 * DAY + MINUTE);
      // Dos claves nunca coinciden.
      expect((await createKey(ana)).key).not.toBe(created.key);
      // Funciona como credencial, sin cookie y sin `Origin`.
      const who = await me(created.key);
      expect(who.status, who.text).toBe(200);
      expect(who.json).toMatchObject({ id: ana.id, email: ana.email });
      expect(await eventsOf(ana.id)).toEqual(["apiKey.created", "apiKey.created"]);
    });

    it("RF-NUC-140 (caducidad): se elige entre 30, 90 y 365 días; cualquier otra duración, un nombre vacío o demasiado largo se rechazan sin crear nada", async () => {
      const ana = await createUser("Ana");
      for (const days of [30, 90, 365]) {
        const before = Date.now();
        const created = await createKey(ana, { expiresInDays: days });
        const lifetime = new Date(created.expiresAt).getTime() - before;
        expect(Math.abs(lifetime - days * DAY), String(days)).toBeLessThan(MINUTE);
      }
      for (const body of [{ expiresInDays: 0 }, { expiresInDays: 7 }, { expiresInDays: 366 }, { expiresInDays: 36500 }, { expiresInDays: "90" }, { expiresInDays: null }, { name: "" }, { name: "   " }, { name: "x".repeat(61) }, { name: 7 }, { householdId: "" }]) {
        const reply = await createKeyRaw(ana, body);
        expect(reply.status, JSON.stringify(body)).toBe(400);
      }
      expect(await keysOf(ana.id)).toHaveLength(3);
    });

    it("RF-NUC-140 (solo el hash): la base de datos guarda el sha256 y el prefijo, nunca la clave; la lista enseña nombre, prefijo, ámbito, creación, último uso y caducidad, sin clave ni hash", async () => {
      const ana = await createUser("Ana");
      const casa = await createHousehold(ana, "Casa de Ana");
      const open = await createKey(ana, { name: "Abierta" });
      const scoped = await createKey(ana, { name: "De la casa", householdId: casa, expiresInDays: 30 });
      expect(scoped.household).toEqual({ id: casa, name: "Casa de Ana" });

      for (const created of [open, scoped]) {
        const row = await keyRow(created.id);
        expect(row.keyHash).toBe(sha256(created.key));
        expect(row.prefix).toBe(created.key.slice(0, 8));
        // Ninguna columna lleva la clave ni su parte aleatoria.
        expect(JSON.stringify(row)).not.toContain(created.key);
        expect(JSON.stringify(row)).not.toContain(created.key.slice(8));
      }
      expect((await keyRow(scoped.id)).scopeHouseholdId).toBe(casa);

      const list = await call("GET", KEYS, undefined, { cookie: ana.cookie });
      expect(list.status, list.text).toBe(200);
      expect(list.headers.get("cache-control")).toBe("private, no-store");
      expect(list.json).toMatchObject({ nextCursor: null });
      const items = list.json?.["items"] as Array<Record<string, unknown>>;
      // La más reciente primero.
      expect(items.map((item) => item["name"])).toEqual(["De la casa", "Abierta"]);
      expect(Object.keys(items[0] ?? {}).sort()).toEqual(["createdAt", "expired", "expiresAt", "household", "id", "lastUsedAt", "name", "prefix", "readOnly"]);
      expect(items[0]).toMatchObject({ id: scoped.id, prefix: scoped.prefix, household: { id: casa, name: "Casa de Ana" }, lastUsedAt: null, expired: false });
      expect(items[1]).toMatchObject({ id: open.id, household: null });
      for (const created of [open, scoped]) {
        expect(list.text).not.toContain(created.key);
        expect(list.text).not.toContain(created.key.slice(8));
        expect(list.text).not.toContain(sha256(created.key));
      }
      expect(list.text).not.toMatch(/keyHash|lastIp|"key"/);
    });

    it("RF-NUC-140 (último uso): usar la clave anota cuándo se usó por última vez, como mucho una vez cada 5 minutos, y la lista lo enseña", async () => {
      const ana = await createUser("Ana");
      const created = await createKey(ana);
      expect((await keyRow(created.id)).lastUsedAt).toBeNull();
      expect((await me(created.key, { ip: "192.0.2.77" })).status).toBe(200);
      const first = await keyRow(created.id);
      expect(first.lastUsedAt).toBeInstanceOf(Date);
      expect(first.lastIp).toBe("192.0.2.77");
      expect((await me(created.key)).status).toBe(200);
      expect((await keyRow(created.id)).lastUsedAt).toEqual(first.lastUsedAt);
      // Pasados 5 minutos del último apunte, se vuelve a anotar.
      const old = new Date(Date.now() - 6 * MINUTE);
      await patchKey(created.id, { lastUsedAt: old });
      expect((await me(created.key)).status).toBe(200);
      expect((await keyRow(created.id)).lastUsedAt?.getTime()).toBeGreaterThan(old.getTime());
      expect((await listKeys(ana))[0]?.["lastUsedAt"]).toEqual(expect.any(String));
    });

    it("RF-NUC-140 (límites; ampliación): una cuenta tiene como mucho 25 claves vivas (409 API_KEY_LIMIT) y crea como mucho 10 en 10 minutos (429); las revocadas y las caducadas no cuentan", async () => {
      const ana = await createUser("Ana");
      const first = await createKey(ana);
      const filler = Array.from({ length: API_KEY_MAX_ACTIVE - 1 }, () => {
        const key = randomKey();
        return { id: createId(), userId: ana.id, name: "Relleno", prefix: key.slice(0, 8), keyHash: sha256(key), expiresAt: new Date(Date.now() + DAY) };
      });
      await db().insertInto("core_api_key").values(filler).execute();
      const full = await createKeyRaw(ana);
      expect(full.status, full.text).toBe(409);
      expect(full.json).toMatchObject({ code: "API_KEY_LIMIT" });
      expect(await keysOf(ana.id)).toHaveLength(API_KEY_MAX_ACTIVE);
      // Revocar una o que caduque otra deja sitio.
      expect((await revokeKey(ana, first.id)).status).toBe(200);
      await createKey(ana);
      await patchKey(filler[0]?.id as string, { expiresAt: new Date(Date.now() - 1000) });
      await createKey(ana);
      expect((await createKeyRaw(ana)).status).toBe(409);

      // El tope de creaciones es por usuario: 10 en 10 minutos, cuenten o no.
      const berta = await createUser("Berta");
      for (let attempt = 0; attempt < 10; attempt += 1) await createKey(berta);
      const limited = await createKeyRaw(berta);
      expect(limited.status).toBe(429);
      expect(limited.json).toMatchObject({ code: "RATE_LIMITED" });
      expect(await keysOf(berta.id)).toHaveLength(10);
    });
  });

  // ------------------------------------------------------------------ La clave en claro no queda en ningún sitio

  describe("la clave en claro solo existe en la respuesta de creación", () => {
    it("RF-NUC-140 (una sola vez), RNF-NUC-02 (claves fuera de los registros): ni la clave ni su hash aparecen en lo que el servidor registra, en la actividad, en el historial de seguridad ni en las respuestas de idempotencia guardadas, y una clave en la URL no autentica", async () => {
      const ana = await createUser("Ana");
      const casa = await createHousehold(ana, "Casa de los registros");
      const lines: string[] = [];
      const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
      const spies = levels.map((level) =>
        vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
          lines.push(`${level} ${JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value))}`);
        }),
      );
      const secrets: string[] = [];
      let replies = "";
      try {
        const first = await createKey(ana, { name: "Registros" });
        const second = await createKey(ana, { name: "Del hogar", householdId: casa });
        secrets.push(first.key, second.key);
        // Uso normal: lecturas, una escritura auditada y una subida idempotente (su respuesta se guarda 30 días).
        replies += (await me(first.key)).text;
        replies += (await call("GET", H(casa), undefined, { bearer: second.key })).text;
        const robot = await call("POST", H(casa, "/members"), { displayName: "Robot" }, { bearer: second.key });
        expect(robot.status, robot.text).toBe(201);
        replies += robot.text;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const form = new FormData();
          form.set("file", new File([new Uint8Array(PNG)], "foto.png", { type: "image/png" }));
          const upload = await send("POST", H(casa, "/attachments"), { headers: { ...headersOf({ bearer: second.key }), "idempotency-key": "subida-con-clave" }, body: form });
          expect(upload.status, upload.text).toBe(201);
          expect(upload.headers.get("idempotent-replayed")).toBe(attempt === 0 ? null : "true");
          replies += upload.text;
        }
        replies += (await call("GET", H(casa, "/activity"), undefined, { bearer: second.key })).text;
        replies += (await call("GET", KEYS, undefined, { cookie: ana.cookie })).text;
        // Una clave en la URL no es una credencial (y la cadena de consulta no se registra).
        for (const name of ["api_key", "key", "token", "authorization"]) {
          unauthorized(await call("GET", `/api/v1/me?${name}=${first.key}`, undefined, { origin: null }), name);
        }
        // Errores: clave en una ruta reservada, de otro origen, revocada, mal formada y caducada.
        await call("POST", KEYS, { name: "Otra" }, { bearer: first.key });
        await call("POST", KEYS, { name: "Otra" }, { cookie: ana.cookie, origin: "https://otra.web" });
        await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, { bearer: first.key, origin: ORIGIN });
        await revokeKey(ana, first.id);
        await me(first.key);
        await me(`${second.key}x`);
        await patchKey(second.id, { expiresAt: new Date(Date.now() - 1000) });
        await me(second.key);
        await runCleanup(new Date());
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      // La captura funciona: están las peticiones y el rechazo por CSRF…
      expect(lines.some((line) => line.includes(KEYS))).toBe(true);
      expect(lines.some((line) => line.startsWith("warn") && line.includes("CSRF"))).toBe(true);
      // …y ninguna clave, entera, sin prefijo o como hash, está en ninguna línea.
      expect(secrets).toHaveLength(2);
      for (const secret of secrets) {
        const body = secret.slice(8);
        expect(lines.filter((line) => line.includes(body) || line.includes(sha256(secret)))).toEqual([]);
        // Tampoco en ninguna respuesta posterior a la de creación.
        expect(replies).not.toContain(body);
        expect(replies).not.toContain(sha256(secret));
      }

      // Nada de lo que queda escrito en la base de datos lleva la clave; el hash, solo `core_api_key.keyHash`.
      const tables = {
        core_api_key: await db().selectFrom("core_api_key").selectAll().execute(),
        core_security_event: await db().selectFrom("core_security_event").selectAll().execute(),
        core_activity: await db().selectFrom("core_activity").selectAll().execute(),
        core_event_outbox: await db().selectFrom("core_event_outbox").selectAll().execute(),
        core_idempotency_key: await db().selectFrom("core_idempotency_key").selectAll().execute(),
        core_rate_limit: await db().selectFrom("core_rate_limit").selectAll().execute(),
        core_attachment: await db().selectFrom("core_attachment").selectAll().execute(),
        core_notification: await db().selectFrom("core_notification").selectAll().execute(),
        core_session: await db().selectFrom("core_session").selectAll().execute(),
      };
      expect(tables.core_idempotency_key.length).toBeGreaterThan(0);
      expect(tables.core_activity.length).toBeGreaterThan(0);
      for (const [table, rows] of Object.entries(tables)) {
        const dump = JSON.stringify(rows);
        for (const secret of secrets) {
          expect(dump.includes(secret), `${table}: clave`).toBe(false);
          expect(dump.includes(secret.slice(8)), `${table}: parte aleatoria`).toBe(false);
          if (table !== "core_api_key") expect(dump.includes(sha256(secret)), `${table}: hash`).toBe(false);
        }
      }
      // El historial de seguridad apunta a la fila, no a la clave.
      const events = await db().selectFrom("core_security_event").selectAll().where("userId", "=", ana.id).execute();
      expect(events.map((event) => event.kind).sort()).toEqual(["apiKey.created", "apiKey.created", "apiKey.revoked"]);
      for (const event of events) expect(Object.keys(event.detail as Record<string, unknown>).sort().join()).toMatch(/^apiKeyId(,reason)?$/);
    });
  });

  // ------------------------------------------------------------------ Solo con sesión web

  describe("gestionar claves exige sesión web", () => {
    it("RF-NUC-140 (sesión web): ni una clave ni una credencial de dispositivo crean, listan o revocan claves (403), aunque envíen además la cookie de una sesión válida; sin credencial, 401", async () => {
      const ana = await createUser("Ana");
      const own = await createKey(ana);
      const device = await pairDevice(ana);
      const before = (await keysOf(ana.id)).length;

      for (const bearer of [own.key, device.accessToken]) {
        for (const extra of [{}, { cookie: ana.cookie }, { cookie: ana.cookie, origin: ORIGIN }, { origin: ORIGIN }] satisfies CallOptions[]) {
          const label = `${bearer.slice(0, 6)} ${JSON.stringify(Object.keys(extra))}`;
          // Sin `Origin` la creación ni llega al servicio (ruta solo web); con él, la rechaza el servicio.
          const create = await call("POST", KEYS, { name: "Colada" }, { bearer, ...extra });
          expect(create.status, label).toBe(403);
          expect(create.text, label).not.toContain("fgr_");
          forbidden(await call("GET", KEYS, undefined, { bearer, ...extra }), label);
          forbidden(await call("DELETE", `${KEYS}/${own.id}`, undefined, { bearer, ...extra }), label);
        }
      }
      // MCP es lo contrario: solo claves. Ni una sesión ni un dispositivo VÁLIDOS entran.
      const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
      const accept = { accept: "application/json, text/event-stream" };
      unauthorized(await call("POST", "/api/mcp", list, { cookie: ana.cookie, headers: accept }), "RF-NUC-143 sesión");
      unauthorized(await call("POST", "/api/mcp", list, { bearer: device.accessToken, cookie: ana.cookie, headers: accept }), "RF-NUC-143 dispositivo");
      expect((await call("POST", "/api/mcp", list, { bearer: own.key, headers: accept })).status).toBe(200);

      expect(await keysOf(ana.id)).toHaveLength(before);
      expect((await keyRow(own.id)).revokedAt).toBeNull();
      expect((await me(own.key)).status).toBe(200);

      for (const [method, url, body] of [["GET", KEYS, undefined], ["POST", KEYS, { name: "Anónima" }], ["DELETE", `${KEYS}/${own.id}`, undefined]] as const) {
        const reply = await call(method, url, body);
        unauthorized(reply, method);
        expect(reply.headers.get("cache-control")).toBe("private, no-store");
      }
      // Crear una clave es una mutación con cookie: desde otro origen, o sin `Origin`, no entra.
      expect((await createKeyRaw(ana, {}, { origin: "https://otra.web" })).status).toBe(403);
      expect((await createKeyRaw(ana, {}, { origin: null })).status).toBe(403);
      expect((await revokeKey(ana, own.id, { origin: "https://otra.web" })).status).toBe(403);
      expect(await keysOf(ana.id)).toHaveLength(before);
    });

    it("RF-NUC-140 (lo que una clave no puede): no cambia la contraseña, no empareja ni gestiona dispositivos, no canjea invitaciones y no sirve como cookie de sesión", async () => {
      const ana = await createUser("Ana");
      const { key } = await createKey(ana);
      const device = await pairDevice(ana);
      const account = () => db().selectFrom("core_account").select("password").where("userId", "=", ana.id).executeTakeFirstOrThrow();
      const passwordBefore = (await account()).password;

      for (const origin of [null, ORIGIN]) {
        const options = { bearer: key, origin };
        expect((await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, options)).status, "contraseña").toBe(403);
        expect((await call("POST", "/api/v1/devices/pairings", {}, options)).status, "emparejar").toBe(403);
        expect((await call("POST", "/api/v1/invites/claim", { token: randomBytes(32).toString("base64url") }, options)).status, "invitación").toBe(403);
        forbidden(await call("GET", "/api/v1/me/devices", undefined, options), "lista de dispositivos");
        forbidden(await call("DELETE", `/api/v1/me/devices/${device.deviceId}`, undefined, options), "desvincular");
        forbidden(await call("DELETE", "/api/v1/me/devices/current", undefined, options), "desvincular el actual");
      }
      expect((await account()).password).toBe(passwordBefore);
      expect((await db().selectFrom("core_device_pairing").select("id").where("userId", "=", ana.id).where("consumedAt", "is", null).execute())).toEqual([]);
      expect((await db().selectFrom("core_device").select("revokedAt").where("id", "=", device.deviceId).executeTakeFirstOrThrow()).revokedAt).toBeNull();

      // La clave no es una sesión: como cookie no autentica, ni en la API ni en Better Auth.
      for (const cookie of [`${SESSION}=${key}`, `fogarr_session=${key}`, `${SESSION}=${encodeURIComponent(key)}`]) {
        unauthorized(await call("GET", "/api/v1/me", undefined, { cookie }), "clave como cookie");
      }
      // Sí puede lo que puede su usuario fuera de la seguridad de la cuenta: leer y cambiar su perfil y crear hogares.
      expect((await call("PATCH", "/api/v1/me", { name: "Ana por API" }, { bearer: key })).status).toBe(200);
      expect((await call("POST", "/api/v1/households", { name: "Creado por API", type: "HOME" }, { bearer: key })).status).toBe(201);
    });

    it("RF-NUC-140 (sin `Origin`), RNF-NUC-02 (rutas solo web): una clave funciona fuera del navegador, sin `Origin` ni cookie, también en escrituras; las rutas solo web siguen cerradas sin el origen propio", async () => {
      const ana = await createUser("Ana");
      const casa = await createHousehold(ana, "Casa sin navegador");
      const { key } = await createKey(ana);
      const plain = { authorization: `Bearer ${key}`, "content-type": "application/json", "x-forwarded-for": freshIp() };
      // Solo `Authorization` y JSON: ni `Origin`, ni `Sec-Fetch-Site`, ni `X-Fogarr-Client`.
      expect((await send("GET", H(casa), { headers: plain })).status).toBe(200);
      const renamed = await send("PATCH", H(casa), { headers: plain, body: JSON.stringify({ name: "Renombrada por script" }) });
      expect(renamed.status, renamed.text).toBe(200);
      expect(renamed.json).toMatchObject({ name: "Renombrada por script" });
      // Un origen ajeno tampoco importa: la cabecera `Authorization` no la pone otra web.
      expect((await call("PATCH", H(casa), { name: "Otra vez" }, { bearer: key, origin: "https://otra.web" })).status).toBe(200);

      expect(WEB_ONLY_API_ROUTES).toContain(KEYS);
      for (const route of WEB_ONLY_API_ROUTES) {
        for (const options of [{ bearer: key, origin: null }, { bearer: key, origin: "https://otra.web" }, { bearer: key, cookie: ana.cookie, origin: null }] satisfies CallOptions[]) {
          const reply = await call("POST", route, {}, options);
          expect(reply.status, `${route} ${JSON.stringify(options.origin)}`).toBe(403);
        }
      }
      expect(await keysOf(ana.id)).toHaveLength(1);
    });
  });

  // ------------------------------------------------------------------ Validez

  describe("revocación, caducidad y cuenta desactivada", () => {
    it("RF-NUC-140 (revocar): la revocación es inmediata (la siguiente petición recibe 401), deja la clave fuera de la lista, queda en el historial y repetirla no cambia nada", async () => {
      const ana = await createUser("Ana");
      const kept = await createKey(ana, { name: "Se queda" });
      const gone = await createKey(ana, { name: "Se va" });
      expect((await me(gone.key)).status).toBe(200);

      const reply = await revokeKey(ana, gone.id);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ id: gone.id, revoked: true });
      expect(reply.headers.get("cache-control")).toBe("private, no-store");
      unauthorized(await me(gone.key));
      expect(await keyRow(gone.id)).toMatchObject({ revokedReason: "USER" });
      const revokedAt = (await keyRow(gone.id)).revokedAt;
      expect(revokedAt).toBeInstanceOf(Date);
      expect((await listKeys(ana)).map((item) => item["id"])).toEqual([kept.id]);

      expect((await revokeKey(ana, gone.id)).json).toEqual({ id: gone.id, revoked: true });
      expect((await keyRow(gone.id)).revokedAt).toEqual(revokedAt);
      expect((await eventsOf(ana.id)).filter((kind) => kind === "apiKey.revoked")).toHaveLength(1);
      expect((await me(kept.key)).status).toBe(200);
    });

    it("RF-NUC-140 (caducidad): una clave caducada responde 401 desde su instante de caducidad y sigue en la lista, marcada, hasta que se borra", async () => {
      const ana = await createUser("Ana");
      const created = await createKey(ana, { expiresInDays: 30 });
      await patchKey(created.id, { expiresAt: new Date(Date.now() + 5000) });
      expect((await me(created.key)).status).toBe(200);
      await patchKey(created.id, { expiresAt: new Date(Date.now() - 1) });
      unauthorized(await me(created.key));
      unauthorized(await call("GET", "/api/v1/households", undefined, { bearer: created.key }));
      expect(await listKeys(ana)).toMatchObject([{ id: created.id, expired: true }]);
      // Caducar no es revocar: la fila no cambia de estado.
      expect((await keyRow(created.id)).revokedAt).toBeNull();
    });

    it("RF-NUC-140 (cuenta desactivada o de invitado): la clave de una cuenta desactivada no autentica, y su sesión no crea claves; la de un invitado, tampoco", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const kept = await createKey(berta);
      const created = await createKey(ana);
      await db().updateTable("core_user").set({ disabledAt: new Date() }).where("id", "=", ana.id).execute();
      unauthorized(await me(created.key));
      expect((await createKeyRaw(ana)).status).toBe(401);
      expect((await me(kept.key)).status).toBe(200);
      // No se revoca: al reactivar la cuenta la clave vuelve a servir (hasta que caduque).
      await db().updateTable("core_user").set({ disabledAt: null }).where("id", "=", ana.id).execute();
      expect((await me(created.key)).status).toBe(200);

      await db().updateTable("core_user").set({ isGuest: true }).where("id", "=", ana.id).execute();
      unauthorized(await me(created.key));
      forbidden(await createKeyRaw(ana));
      await db().updateTable("core_user").set({ isGuest: false }).where("id", "=", ana.id).execute();
      expect(await keysOf(ana.id)).toHaveLength(1);
    });

    it("RF-NUC-140, RNF-NUC-02 (Bearer inválido): una clave mal formada, desconocida, revocada o caducada responde el MISMO 401 y cuenta para el límite por IP (tras 20 fallos en 5 minutos, 429); una clave válida no se bloquea", async () => {
      const ana = await createUser("Ana");
      const good = await createKey(ana, { name: "Buena" });
      const revoked = await createKey(ana, { name: "Revocada" });
      const expired = await createKey(ana, { name: "Caducada" });
      await revokeKey(ana, revoked.id);
      await patchKey(expired.id, { expiresAt: new Date(Date.now() - 1000) });
      const ip = "203.0.113.140";
      const bodies = new Set<string>();
      const bad = ["fgr_", "fgr_corta", randomKey(), revoked.key, expired.key, `${good.key}x`, good.key.slice(0, -1), good.key.toLowerCase(), good.key.replace("fgr_", "FGR_"), good.key.replace("fgr_", "fgd_a_"), sha256(good.key), `fgr_${sha256(good.key)}`];
      for (const bearer of bad) {
        const reply = await me(bearer, { ip });
        unauthorized(reply, bearer.slice(0, 8));
        bodies.add(reply.text);
      }
      for (const authorization of [`Token ${good.key}`, `Bearer ${good.key} extra`, `Basic ${Buffer.from(`ana:${good.key}`).toString("base64")}`, good.key]) {
        const reply = await call("GET", "/api/v1/me", undefined, { ip, origin: null, headers: { authorization } });
        expect(reply.status, authorization.slice(0, 8)).toBe(401);
        bodies.add(reply.text);
      }
      // Nada distingue un motivo de otro: tampoco «revocada» de «nunca existió».
      expect(bodies.size).toBe(1);
      expect([...bodies][0]).not.toContain("DEVICE_REVOKED");

      // 16 fallos hasta aquí; con 4 más se agota el cupo y el siguiente es 429.
      for (let attempt = 0; attempt < 4; attempt += 1) unauthorized(await me(randomKey(), { ip }));
      const blocked = await me(revoked.key, { ip });
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      // Solo cuentan los fallos: la clave buena de esa misma red sigue entrando…
      expect((await me(good.key, { ip })).status).toBe(200);
      // …otra IP no se ve afectada, y en una ruta pública la clave mala no impide responder.
      unauthorized(await me(revoked.key));
      expect((await call("GET", "/api/v1/meta", undefined, { bearer: revoked.key, ip })).status).toBe(200);
    });

    it("RF-NUC-140 (la cookie se ignora): con cabecera `Authorization` manda la clave: una clave inválida con una sesión válida es 401, y una clave válida con la cookie de otra persona actúa como el dueño de la clave", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const { id, key } = await createKey(ana);
      unauthorized(await me(randomKey(), { cookie: berta.cookie }));
      unauthorized(await me(`${key}x`, { cookie: ana.cookie, origin: ORIGIN }));
      const mixed = await me(key, { cookie: berta.cookie, origin: ORIGIN });
      expect(mixed.status).toBe(200);
      expect(mixed.json).toMatchObject({ id: ana.id });
      // No se renueva ni se fija ninguna cookie en una petición con clave.
      expect(mixed.headers.getSetCookie()).toEqual([]);
      await revokeKey(ana, id);
      unauthorized(await me(key, { cookie: ana.cookie, origin: ORIGIN }));
    });

    it("RF-NUC-13 (claves al cambiar o restablecer la contraseña; ampliación): cambiar la contraseña y restablecerla revocan TODAS las claves de la cuenta en la misma operación; las de otra persona, no", async () => {
      const berta = await createUser("Berta");
      const untouched = await createKey(berta);

      const ana = await createUser("Ana");
      const first = await createKey(ana);
      const second = await createKey(ana, { name: "Segunda" });
      const wrong = await call("POST", "/api/v1/me/password", { currentPassword: "no-es-esta-contraseña", newPassword: NEW_PASSWORD }, { cookie: ana.cookie });
      expect(wrong.status).toBe(403);
      expect((await me(first.key)).status).toBe(200);
      const changed = await call("POST", "/api/v1/me/password", { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, revokeDevices: false }, { cookie: ana.cookie });
      expect(changed.status, changed.text).toBe(200);
      expect(changed.json).toMatchObject({ revokedApiKeys: 2 });
      for (const created of [first, second]) {
        unauthorized(await me(created.key));
        expect(await keyRow(created.id)).toMatchObject({ revokedReason: "PASSWORD_CHANGED" });
      }
      expect(await listKeys(ana)).toEqual([]);

      const carla = await createUser("Carla");
      const third = await createKey(carla);
      const link = await createPasswordReset(carla.email, { now: new Date() });
      const reset = await call("POST", "/api/v1/password-reset", { token: link?.token, password: NEW_PASSWORD });
      expect(reset.status, reset.text).toBe(200);
      unauthorized(await me(third.key));
      expect(await keyRow(third.id)).toMatchObject({ revokedReason: "PASSWORD_RESET" });
      // Un enlace que no sirve no revoca nada.
      expect((await call("POST", "/api/v1/password-reset", { token: randomBytes(32).toString("base64url"), password: NEW_PASSWORD })).status).toBe(403);
      expect((await me(untouched.key)).status).toBe(200);
    });

    it("RF-NUC-140 (limpieza; ampliación): la limpieza horaria borra las claves revocadas o caducadas hace más de 30 días y no toca las vivas ni las recientes", async () => {
      const ana = await createUser("Ana");
      const alive = await createKey(ana, { name: "Viva" });
      const recent = await createKey(ana, { name: "Revocada ayer" });
      const oldRevoked = await createKey(ana, { name: "Revocada hace mucho" });
      const oldExpired = await createKey(ana, { name: "Caducada hace mucho" });
      const justExpired = await createKey(ana, { name: "Caducada ayer" });
      const now = Date.now();
      await patchKey(recent.id, { revokedAt: new Date(now - DAY), revokedReason: "USER" });
      await patchKey(oldRevoked.id, { revokedAt: new Date(now - 31 * DAY), revokedReason: "USER" });
      await patchKey(oldExpired.id, { expiresAt: new Date(now - 31 * DAY) });
      await patchKey(justExpired.id, { expiresAt: new Date(now - DAY) });
      const result = await runCleanup(new Date(now));
      expect(result.apiKeys).toBeGreaterThanOrEqual(2);
      expect((await keysOf(ana.id)).map((row) => row.name).sort()).toEqual(["Caducada ayer", "Revocada ayer", "Viva"]);
      expect((await me(alive.key)).status).toBe(200);
      expect((await runCleanup(new Date(now))).apiKeys).toBe(0);
    });
  });

  // ------------------------------------------------------------------ Aislamiento entre usuarios

  describe("aislamiento entre usuarios", () => {
    it("RF-NUC-140 (claves ajenas): un usuario no ve las claves de otro, y revocar una ajena responde el mismo 404 que una que no existe, sin tocarla", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const mine = await createKey(ana, { name: "De Ana" });
      const hers = await createKey(berta, { name: "De Berta" });

      expect((await listKeys(ana)).map((item) => item["id"])).toEqual([mine.id]);
      expect((await listKeys(berta)).map((item) => item["id"])).toEqual([hers.id]);
      const list = await call("GET", KEYS, undefined, { cookie: berta.cookie });
      expect(list.text).not.toContain(mine.id);
      expect(list.text).not.toContain("De Ana");

      const foreign = await revokeKey(berta, mine.id);
      const missing = await revokeKey(berta, createId());
      expect(foreign.status).toBe(404);
      expect(foreign.json).toMatchObject({ code: "NOT_FOUND", status: 404 });
      expect(foreign.text).toBe(missing.text);
      expect((await keyRow(mine.id)).revokedAt).toBeNull();
      expect((await me(mine.key)).status).toBe(200);
      // Una clave ya revocada de otra persona tampoco se distingue.
      await revokeKey(ana, mine.id);
      expect((await revokeKey(berta, mine.id)).text).toBe(missing.text);
      expect(await eventsOf(berta.id)).toEqual(["apiKey.created"]);
    });
  });

  // ------------------------------------------------------------------ Alcance por hogar y permisos

  describe("alcance por hogar y permisos del usuario", () => {
    it("RF-NUC-140 (ámbito), RF-NUC-142 (clave acotada): una clave limitada al hogar A recibe en CUALQUIER ruta del hogar B —aunque su usuario sea miembro de B— el mismo 404 que en un hogar ajeno o inexistente, y no cambia nada en B", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const casaA = await createHousehold(ana, "Casa A");
      const casaB = await createHousehold(ana, "Casa B");
      const ajena = await createHousehold(berta, "Casa ajena");
      const memberB = await memberOf(casaB, ana);
      const scoped = (await createKey(ana, { householdId: casaA })).key;
      const open = (await createKey(ana)).key;
      const missing = createId();
      const snapshot = async () => JSON.stringify(await db().selectFrom("core_household").selectAll().where("id", "=", casaB).execute()) + JSON.stringify(await db().selectFrom("core_member").selectAll().where("householdId", "=", casaB).execute());
      const before = await snapshot();
      const urlFor = (route: { path: string }, householdId: string) =>
        `/api/v1${route.path}`.replace("{householdId}", householdId).replace("{memberId}", memberB).replace("{moduleId}", "lists").replace(/\{[A-Za-z]+\}/g, "x");

      // Las rutas no dependen unas de otras: varias a la vez (ver `forEachConcurrently`).
      await forEachConcurrently(householdRoutes, 6, async (route) => {
        const body = route.method === "GET" ? undefined : {};
        // Son más de 120 peticiones con la misma clave (RF-NUC-148): el límite no es lo que se prueba aquí.
        await db().deleteFrom("core_rate_limit").where("key", "like", "api-key:%").execute();
        const own = await call(route.method, urlFor(route, casaB), body, { bearer: scoped });
        const foreign = await call(route.method, urlFor(route, ajena), body, { bearer: scoped });
        const inexistent = await call(route.method, urlFor(route, missing), body, { bearer: scoped });
        const label = `${route.name} (${route.method} ${route.path})`;
        expect(own.status, label).toBe(404);
        expect(own.json, label).toMatchObject({ code: "NOT_FOUND", status: 404 });
        // Ni un byte distingue «mi otro hogar» de «un hogar ajeno» o de «no existe».
        expect(own.text, label).toBe(foreign.text);
        expect(own.text, label).toBe(inexistent.text);
        expect(own.text, label).not.toContain("Casa B");
      });
      // Con un cuerpo válido tampoco entra.
      expect((await call("PATCH", H(casaB), { name: "Tomada" }, { bearer: scoped })).status).toBe(404);
      expect((await call("POST", H(casaB, "/members"), { displayName: "Intruso" }, { bearer: scoped })).status).toBe(404);
      expect(await snapshot()).toBe(before);

      // En su hogar entra, y la clave sin límite del mismo usuario entra en los dos.
      expect((await call("GET", H(casaA), undefined, { bearer: scoped })).status).toBe(200);
      expect((await call("PATCH", H(casaA), { name: "Casa A renombrada" }, { bearer: scoped })).status).toBe(200);
      expect((await call("GET", H(casaB), undefined, { bearer: open })).status).toBe(200);
      expect((await call("GET", H(ajena), undefined, { bearer: open })).status).toBe(404);
    });

    it("RF-NUC-140 (ámbito): una clave limitada a un hogar solo ve ese hogar en `me` y en la lista de hogares, y fuera de él no toca la cuenta ni crea hogares (403)", async () => {
      const ana = await createUser("Ana");
      const casaA = await createHousehold(ana, "Casa A");
      const casaB = await createHousehold(ana, "Casa B");
      const scoped = (await createKey(ana, { householdId: casaA })).key;
      const open = (await createKey(ana)).key;

      const who = await me(scoped);
      expect(who.status).toBe(200);
      expect(idsOf(who, "households")).toEqual([casaA]);
      const list = await call("GET", "/api/v1/households", undefined, { bearer: scoped });
      expect(idsOf(list, "items")).toEqual([casaA]);
      expect(who.text + list.text).not.toContain(casaB);
      expect(idsOf(await me(open), "households").sort()).toEqual([casaA, casaB].sort());

      const households = async () => (await db().selectFrom("core_member").select("householdId").where("userId", "=", ana.id).execute()).length;
      const before = await households();
      forbidden(await call("POST", "/api/v1/households", { name: "Otra", type: "HOME" }, { bearer: scoped }), "crear hogar");
      forbidden(await call("PATCH", "/api/v1/me", { name: "Otro nombre" }, { bearer: scoped }), "perfil");
      forbidden(await call("GET", "/api/v1/me/devices", undefined, { bearer: scoped }), "dispositivos");
      expect(await households()).toBe(before);
      expect((await db().selectFrom("core_user").select("name").where("id", "=", ana.id).executeTakeFirstOrThrow()).name).toBe("Ana");
      // Las rutas públicas siguen respondiendo.
      expect((await call("GET", "/api/v1/meta", undefined, { bearer: scoped })).status).toBe(200);
    });

    it("RF-NUC-140 (ámbito): solo se puede limitar una clave a un hogar del que se es miembro activo; uno ajeno responde el mismo 404 que uno que no existe y no crea nada", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const ajena = await createHousehold(berta, "Casa de Berta");
      const foreign = await createKeyRaw(ana, { householdId: ajena });
      const missing = await createKeyRaw(ana, { householdId: createId() });
      expect(foreign.status).toBe(404);
      expect(foreign.json).toMatchObject({ code: "NOT_FOUND", status: 404 });
      expect(foreign.text).toBe(missing.text);
      expect(foreign.text).not.toContain("Casa de Berta");
      // Tampoco a un hogar del que ya salió.
      const member = await join(ajena, ana, "MEMBER");
      await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", member).execute();
      expect((await createKeyRaw(ana, { householdId: ajena })).text).toBe(missing.text);
      expect(await keysOf(ana.id)).toEqual([]);
    });

    it("RF-NUC-140 (permisos del usuario), RF-NUC-142 (mismos permisos): una clave nunca puede más que su usuario, y si a su usuario le bajan el rol, la clave lo refleja en la siguiente petición", async () => {
      const ana = await createUser("Ana");
      const carlos = await createUser("Carlos");
      const casa = await createHousehold(ana, "Casa con roles");
      const member = await join(casa, carlos, "ADMIN");
      const keys = [(await createKey(carlos)).key, (await createKey(carlos, { householdId: casa })).key];
      const invite = { expiresAt: new Date(Date.now() + DAY).toISOString() };

      for (const key of keys) expect((await call("POST", H(casa, "/invites"), invite, { bearer: key })).status, "ADMIN").toBe(201);
      // De ADMIN a MEMBER: sin tocar la clave, deja de poder invitar y gestionar módulos.
      await db().updateTable("core_member").set({ role: "MEMBER" }).where("id", "=", member).execute();
      for (const key of keys) {
        const denied = await call("POST", H(casa, "/invites"), invite, { bearer: key });
        const withSession = await call("POST", H(casa, "/invites"), invite, { cookie: carlos.cookie });
        forbidden(denied, "MEMBER");
        // La misma respuesta que con su sesión web.
        expect(denied.text).toBe(withSession.text);
        forbidden(await call("PUT", H(casa, "/modules/lists"), { enabled: false }, { bearer: key }), "módulos");
        expect((await call("GET", H(casa, "/members"), undefined, { bearer: key })).status).toBe(200);
      }
      // A LIMITED: tampoco ve la actividad.
      await db().updateTable("core_member").set({ role: "LIMITED" }).where("id", "=", member).execute();
      for (const key of keys) {
        const permissions = (await call("GET", H(casa), undefined, { bearer: key })).json?.["permissions"];
        expect(permissions).toEqual((await call("GET", H(casa), undefined, { cookie: carlos.cookie })).json?.["permissions"]);
      }
      // En un hogar archivado, las escrituras responden lo mismo que con la sesión.
      await db().updateTable("core_member").set({ role: "ADMIN" }).where("id", "=", member).execute();
      expect((await call("POST", H(casa, "/status"), { status: "ARCHIVED" }, { cookie: ana.cookie })).status).toBe(200);
      for (const key of keys) {
        const archived = await call("POST", H(casa, "/invites"), invite, { bearer: key });
        expect(archived.status).toBe(409);
        expect(archived.text).toBe((await call("POST", H(casa, "/invites"), invite, { cookie: carlos.cookie })).text);
      }
    });

    it("RF-NUC-39 (claves acotadas al salir), RF-NUC-140 (ámbito): cuando el usuario sale del hogar o lo expulsan, sus claves dejan de entrar al instante: las limitadas a ese hogar quedan revocadas (401) y las demás reciben 404 en él y siguen sirviendo en sus otros hogares", async () => {
      const ana = await createUser("Ana");
      const casa = await createHousehold(ana, "Casa de la que se sale");
      for (const how of ["leave", "expel"] as const) {
        const carlos = await createUser("Carlos");
        const propia = await createHousehold(carlos, "Casa propia");
        const member = await join(casa, carlos, "MEMBER");
        const scoped = await createKey(carlos, { name: "Limitada", householdId: casa });
        const elsewhere = await createKey(carlos, { name: "De la propia", householdId: propia });
        const open = await createKey(carlos, { name: "Abierta" });
        for (const created of [scoped, open]) expect((await call("GET", H(casa), undefined, { bearer: created.key })).status, how).toBe(200);

        const gone = how === "leave" ? await call("DELETE", H(casa, `/members/${member}`), {}, { bearer: open.key }) : await call("DELETE", H(casa, `/members/${member}`), {}, { cookie: ana.cookie });
        expect(gone.status, gone.text).toBe(200);

        unauthorized(await call("GET", H(casa), undefined, { bearer: scoped.key }), how);
        unauthorized(await me(scoped.key), how);
        expect(await keyRow(scoped.id)).toMatchObject({ revokedReason: "MEMBER_LEFT" });
        const outside = await call("GET", H(casa), undefined, { bearer: open.key });
        expect(outside.status, how).toBe(404);
        expect(outside.text).toBe((await call("GET", H(createId()), undefined, { bearer: open.key })).text);
        expect((await call("GET", H(casa, "/members"), undefined, { bearer: open.key })).status).toBe(404);
        // Las demás claves no se tocan.
        expect((await keyRow(open.id)).revokedAt).toBeNull();
        expect((await keyRow(elsewhere.id)).revokedAt).toBeNull();
        expect((await call("GET", H(propia), undefined, { bearer: open.key })).status).toBe(200);
        expect((await call("GET", H(propia), undefined, { bearer: elsewhere.key })).status).toBe(200);
        expect((await listKeys(carlos)).map((item) => item["name"]).sort()).toEqual(["Abierta", "De la propia"]);
      }
    });

    it("RF-NUC-39, RF-NUC-140 (ámbito): crear una clave limitada a un hogar mientras se sale de él ni se bloquea con la baja ni deja la clave viva", async () => {
      const ana = await createUser("Ana");
      const carlos = await createUser("Carlos");
      const casa = await createHousehold(ana, "Casa con prisa");
      const member = await join(casa, carlos, "MEMBER");
      const before = await createKey(carlos, { householdId: casa });
      // La baja ya tiene el hogar y se queda a punto de escribir el miembro.
      const held = await holdInTransaction((trx) => trx.selectFrom("core_member").select("id").where("id", "=", member).forUpdate().execute());
      const replies: Array<ReturnType<typeof call>> = [];
      try {
        replies.push(call("DELETE", H(casa, `/members/${member}`), {}, { cookie: ana.cookie }));
        await waitForLockWaiters(1);
        replies.push(createKeyRaw(carlos, { householdId: casa }));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      const [gone, late] = await Promise.all(replies);
      expect(gone?.status, gone?.text).toBe(200);
      expect(late?.status, late?.text).toBe(404);
      expect((await keyRow(before.id)).revokedAt).not.toBeNull();
      expect(await listKeys(carlos)).toEqual([]);
    });
  });

  // ------------------------------------------------------------------ La API como contrato

  describe("la API REST es el mismo contrato para la web y para un script", () => {
    it("RF-NUC-142 (mismas rutas, validaciones y permisos): con la clave de un usuario, cada ruta responde exactamente lo mismo que con su sesión web: recurso directo, colecciones `{ items, nextCursor }` y errores con `code`", async () => {
      const ana = await createUser("Ana");
      const eva = await createUser("Eva");
      const casa = await createHousehold(ana, "Casa del contrato");
      const evaMember = await join(casa, eva, "LIMITED");
      const anaKey = (await createKey(ana)).key;
      const evaKey = (await createKey(eva, { householdId: casa })).key;

      const same = async (user: User, key: string, method: string, url: string, body: unknown, status: number) => {
        const withKey = await call(method, url, body, { bearer: key });
        const withSession = await call(method, url, body, { cookie: user.cookie });
        const label = `${method} ${url} ${JSON.stringify(body)}`;
        expect(withKey.status, label).toBe(status);
        expect(withSession.status, label).toBe(status);
        expect(withKey.text, label).toBe(withSession.text);
        if (status >= 400) expect(withKey.json, label).toMatchObject({ code: expect.any(String), status });
        return withKey;
      };

      // Recurso directo, sin envoltorio.
      const household = await same(ana, anaKey, "GET", H(casa), undefined, 200);
      expect(household.json).toMatchObject({ id: casa, name: "Casa del contrato" });
      expect(household.json).not.toHaveProperty("data");
      // Colecciones.
      for (const url of [H(casa, "/members"), H(casa, "/modules"), H(casa, "/invites"), H(casa, "/activity"), H(casa, "/notifications"), "/api/v1/households"]) {
        const page = await same(ana, anaKey, "GET", url, undefined, 200);
        expect(Array.isArray(page.json?.["items"]), url).toBe(true);
        expect(page.json, url).toHaveProperty("nextCursor");
      }
      // Mismas validaciones.
      await same(ana, anaKey, "PATCH", H(casa), { name: "" }, 400);
      await same(ana, anaKey, "PATCH", H(casa), { timezone: "Marte/Olimpo" }, 422);
      await same(ana, anaKey, "POST", H(casa, "/members"), { displayName: "" }, 400);
      await same(ana, anaKey, "GET", H(casa, "/activity?limit=1000"), undefined, 400);
      // Mismos permisos.
      await same(eva, evaKey, "PATCH", H(casa), { name: "Tomada" }, 403);
      await same(eva, evaKey, "POST", H(casa, "/invites"), { expiresAt: new Date(Date.now() + DAY).toISOString() }, 403);
      await same(eva, evaKey, "PUT", H(casa, "/modules/lists"), { enabled: false }, 403);
      await same(eva, evaKey, "DELETE", H(casa, `/members/${await memberOf(casa, ana)}`), {}, 403);
      await same(eva, evaKey, "GET", H(casa, `/members`), undefined, 200);
      expect(evaMember).not.toBe("");
      // Mismos 404 y 405/404 de rutas que no existen.
      await same(ana, anaKey, "GET", H(createId()), undefined, 404);
      await same(ana, anaKey, "GET", "/api/v1/no-existe", undefined, 404);
    });

    it("RF-NUC-148 (solo `actorKind`; sin límite por clave): lo que se hace con una clave queda en la actividad como `api`, a nombre del miembro del usuario; lo hecho con la sesión, como `user`", async () => {
      const ana = await createUser("Ana");
      const casa = await createHousehold(ana, "Casa auditada");
      const member = await memberOf(casa, ana);
      const { key } = await createKey(ana, { householdId: casa });
      expect((await call("POST", H(casa, "/members"), { displayName: "Con clave" }, { bearer: key })).status).toBe(201);
      expect((await call("POST", H(casa, "/members"), { displayName: "Con sesión" }, { cookie: ana.cookie })).status).toBe(201);

      const rows = await db().selectFrom("core_activity").select(["actorKind", "actorMemberId", "event"]).where("householdId", "=", casa).where("event", "=", "core.member.joined").orderBy("createdAt").orderBy("id").execute();
      expect(rows.map((row) => row.actorKind).sort()).toEqual(["api", "user"]);
      for (const row of rows) expect(row.actorMemberId).toBe(member);
      const served = (await call("GET", H(casa, "/activity"), undefined, { bearer: key })).json?.["items"] as Array<Record<string, unknown>>;
      expect(served.filter((entry) => entry["event"] === "core.member.joined").map((entry) => entry["actorKind"]).sort()).toEqual(["api", "user"]);
    });
  });

  // ------------------------------------------------------------------ Resolver entidades

  describe("resolver entidades", () => {
    const resolve = (householdId: string, refs: unknown, options: CallOptions) => call("POST", H(householdId, "/entities/resolve"), { refs }, options);
    const list = (entityId: string) => ({ moduleId: "lists", entityType: "list", entityId });

    it("RF-NUC-164: devuelve `{ ref, title, icon, href }` de cada entidad que existe, en el orden pedido y sin repetir, con el icono y la ruta del descriptor; omite las que no existen, las de otro hogar y las de tipos desconocidos", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const casa = await createHousehold(ana, "Casa de las listas");
      const ajena = await createHousehold(berta, "Casa ajena");
      const [compra, tareas, ajenaList] = [createId(), createId(), createId()];
      await seedReplicated([casa, ajena], (trx) => trx.insertInto("lists_list").values([{ id: compra, householdId: casa, name: "Compra" }, { id: tareas, householdId: casa, name: "Tareas" }, { id: ajenaList, householdId: ajena, name: "Secreta" }]).execute());
      const member = await memberOf(casa, ana);

      const refs = [
        list(tareas),
        list(createId()),
        list(compra),
        list(ajenaList),
        list(tareas),
        { moduleId: "core", entityType: "member", entityId: member },
        { moduleId: "core", entityType: "member", entityId: await memberOf(ajena, berta) },
        { moduleId: "core", entityType: "household", entityId: casa },
        { moduleId: "lists", entityType: "inventado", entityId: compra },
        { moduleId: "lists", entityType: "listItem", entityId: compra },
        { moduleId: "vehicles", entityType: "vehicle", entityId: createId() },
      ];
      const reply = await resolve(casa, refs, { cookie: ana.cookie });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({
        items: [
          { ref: list(tareas), title: "Tareas", icon: "ListChecks", href: `/h/${casa}/lists/${tareas}` },
          { ref: list(compra), title: "Compra", icon: "ListChecks", href: `/h/${casa}/lists/${compra}` },
          { ref: { moduleId: "core", entityType: "member", entityId: member }, title: "Ana", icon: "User", href: `/h/${casa}/settings/members` },
        ],
        nextCursor: null,
      });
      expect(reply.text).not.toContain("Secreta");
      // Con una clave de API, lo mismo.
      const { key } = await createKey(ana, { householdId: casa });
      expect((await resolve(casa, refs, { bearer: key })).text).toBe(reply.text);
      // Nada que resolver no es un error.
      expect((await resolve(casa, [list(createId())], { cookie: ana.cookie })).json).toEqual({ items: [], nextCursor: null });
    });

    it("RF-NUC-164 (módulo inactivo y acceso del miembro): omite las entidades de un módulo desactivado en el hogar y las de un módulo al que el miembro no tiene acceso, sin distinguirlas de las que no existen", async () => {
      const ana = await createUser("Ana");
      const eva = await createUser("Eva");
      const casa = await createHousehold(ana, "Casa con módulos");
      const evaMember = await join(casa, eva, "LIMITED");
      const compra = createId();
      await seedReplicated([casa], (trx) => trx.insertInto("lists_list").values({ id: compra, householdId: casa, name: "Compra" }).execute());
      const refs = [list(compra)];
      const nothing = (await resolve(casa, [list(createId())], { cookie: eva.cookie })).text;

      expect((await resolve(casa, refs, { cookie: eva.cookie })).json?.["items"]).toHaveLength(1);
      // Sin acceso al módulo para ESE miembro: para ella no existe; para Ana, sí.
      await db().insertInto("core_member_module_access").values({ householdId: casa, memberId: evaMember, moduleId: "lists", access: "NONE" }).execute();
      expect((await resolve(casa, refs, { cookie: eva.cookie })).text).toBe(nothing);
      expect((await resolve(casa, refs, { cookie: ana.cookie })).json?.["items"]).toHaveLength(1);
      // Módulo desactivado en el hogar: para nadie.
      expect((await call("PUT", H(casa, "/modules/lists"), { enabled: false }, { cookie: ana.cookie })).status).toBe(200);
      expect((await resolve(casa, refs, { cookie: ana.cookie })).text).toBe(nothing);
      expect((await call("PUT", H(casa, "/modules/lists"), { enabled: true }, { cookie: ana.cookie })).status).toBe(200);
      expect((await resolve(casa, refs, { cookie: ana.cookie })).json?.["items"]).toHaveLength(1);
    });

    it("RF-NUC-164 (entrada), RNF-NUC-01 (resolver entidades): de 1 a 100 referencias bien formadas; quien no es miembro recibe el mismo 404 que en un hogar que no existe, y sin credencial, 401", async () => {
      const ana = await createUser("Ana");
      const berta = await createUser("Berta");
      const casa = await createHousehold(ana, "Casa cerrada");
      const compra = createId();
      await seedReplicated([casa], (trx) => trx.insertInto("lists_list").values({ id: compra, householdId: casa, name: "Compra" }).execute());
      const many = (count: number) => Array.from({ length: count }, () => list(createId()));

      expect((await resolve(casa, many(100), { cookie: ana.cookie })).status).toBe(200);
      for (const refs of [[], many(101), "no-es-una-lista", [{ moduleId: "inventado", entityType: "list", entityId: compra }], [{ moduleId: "lists", entityType: "", entityId: compra }], [{ moduleId: "lists", entityType: "list" }], [{ moduleId: "lists", entityType: "list", entityId: "x".repeat(65) }]]) {
        expect((await resolve(casa, refs, { cookie: ana.cookie })).status, JSON.stringify(refs).slice(0, 60)).toBe(400);
      }
      const { key } = await createKey(berta);
      for (const options of [{ cookie: berta.cookie }, { bearer: key }] satisfies CallOptions[]) {
        const foreign = await resolve(casa, [list(compra)], options);
        expect(foreign.status).toBe(404);
        expect(foreign.text).toBe((await resolve(createId(), [list(compra)], options)).text);
        expect(foreign.text).not.toContain("Compra");
      }
      unauthorized(await resolve(casa, [list(compra)], {}));
    });
  });
});
