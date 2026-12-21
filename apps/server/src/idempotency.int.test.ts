import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import type { TenantDb } from "@/core/db";
import { loadHouseholdContext } from "@/core/households";
import { IDEMPOTENCY_LEASE_MS, requestFingerprint, runIdempotent, type IdempotentCall } from "@/core/http/idempotency";
import { runCleanup } from "@/core/maintenance";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Idempotencia de las escrituras `offline: true` (`Idempotency-Key`) contra PostgreSQL REAL:
// el arranque de verdad (`bootstrap` + `createApp`) en memoria y un disco real para los
// adjuntos. La subida de adjuntos es hoy el único procedimiento `offline: true` del
// contrato, así que la cadena de guardas se prueba de extremo a extremo con ella, y el
// mecanismo (`runIdempotent`), además, con manejadores de prueba sobre la misma base.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const DAY = 24 * 60 * 60_000;
const UPLOAD_ROUTE = "core.attachments.upload";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

interface User {
  id: string;
  name: string;
  cookie: string;
}

describe.skipIf(!integrationDatabaseAvailable())("idempotencia de las escrituras (PostgreSQL y disco)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let dataDir = "";
  let ipCounter = 0;
  let passwordHash = "";

  // Ana: OWNER de «Casa A» (y de su hogar personal). Dani: ADMIN de Casa A. Berta: OWNER de
  // «Casa B», ajena a Casa A.
  let ana: User;
  let dani: User;
  let berta: User;
  let casaA = "";
  let casaB = "";
  let personalA = "";
  let jpeg: Buffer;
  let png: Buffer;

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const db = () => integrationDb();
  const keyRows = () => db().selectFrom("core_idempotency_key").selectAll().orderBy("createdAt").execute();
  const keyRow = (key: string) => db().selectFrom("core_idempotency_key").selectAll().where("key", "=", key).executeTakeFirst();
  const countAttachments = async () => Number((await db().selectFrom("core_attachment").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
  const storedFiles = () => {
    const root = path.join(dataDir, "attachments");
    if (!existsSync(root)) return [];
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
      .filter((file) => !file.startsWith(".tmp"));
  };

  async function request(method: string, url: string, init: { cookie?: string; headers?: Record<string, string>; body?: BodyInit; origin?: string | null } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, ...init.headers };
    if (init.origin !== null) headers["origin"] = init.origin ?? ORIGIN;
    if (init.cookie) headers["cookie"] = init.cookie;
    const response = await app.request(url, { method, headers, ...(init.body === undefined ? {} : { body: init.body }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  const sendJson = (user: User | null, method: string, url: string, body: unknown, headers: Record<string, string> = {}, origin?: string | null) =>
    request(method, url, {
      ...(user ? { cookie: user.cookie } : {}),
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      ...(origin === undefined ? {} : { origin }),
    });

  /** Sube un fichero a un hogar; con `key`, lleva la cabecera `Idempotency-Key`. */
  function upload(user: User, householdId: string, data: Uint8Array, key?: string, title?: string): Promise<Reply> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(data)], "foto.jpg", { type: "application/octet-stream" }));
    if (title !== undefined) form.set("title", title);
    return request("POST", H(householdId, "/attachments"), { cookie: user.cookie, ...(key === undefined ? {} : { headers: { "idempotency-key": key } }), body: form });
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

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await db().insertInto("core_user").values({ id, name, email }).execute();
    await db().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, name, cookie: await openSession(email) };
  }

  async function join(householdId: string, user: User, role: MemberRole): Promise<void> {
    await db().insertInto("core_member").values({ id: createId(), householdId, userId: user.id, displayName: user.name, role }).execute();
  }

  /** Cliente acotado al hogar de un usuario, como el que recibe la cadena de guardas. */
  async function tenantOf(user: User, householdId: string): Promise<TenantDb> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now: new Date() })).ctx.db;
  }

  /** Una llamada idempotente de un procedimiento de prueba. */
  async function callOf(user: User, householdId: string, key: string, overrides: Partial<IdempotentCall> = {}): Promise<IdempotentCall> {
    const route = overrides.route ?? "core.prueba.crear";
    return {
      db: await tenantOf(user, householdId),
      actorUserId: user.id,
      route,
      key,
      fingerprint: await requestFingerprint(route, { householdId, name: "leche" }),
      successStatus: 201,
      now: () => new Date(),
      ...overrides,
    };
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_idempotency");
    dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-idempotency-"));
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
        FOGARR_MAX_UPLOAD_MB: "1",
      }),
    );
    app = createApp(deps);

    const setup = await sendJson(null, "POST", "/api/v1/setup", { name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } });
    expect(setup.status, setup.text).toBe(201);
    casaA = String(setup.json?.["householdId"]);
    personalA = String(setup.json?.["personalHouseholdId"]);
    ana = { id: String(setup.json?.["userId"]), name: "Ana", cookie: await openSession("ana@fogarr.test") };
    passwordHash = (await db().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    [dani, berta] = (await Promise.all(["Dani", "Berta"].map(createUser))) as [User, User];
    await join(casaA, dani, "ADMIN");
    const created = await sendJson(berta, "POST", "/api/v1/households", { name: "Casa B", type: "HOME" });
    expect(created.status, created.text).toBe(201);
    casaB = String(created.json?.["id"]);

    const flat = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } } });
    jpeg = await flat(640, 480).jpeg().toBuffer();
    png = await flat(320, 200).png().toBuffer();
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db().deleteFrom("core_rate_limit").execute();
    await db().deleteFrom("core_idempotency_key").execute();
  });

  // ------------------------------------------------------------------ La cadena de guardas, de extremo a extremo

  describe("procedimiento offline: true por HTTP (subida de adjuntos)", () => {
    it("RF-NUC-160, RNF-NUC-09 (reintento seguro): reenviar con la misma clave devuelve la misma respuesta, marcada como reenvío, sin repetir el efecto", async () => {
      const key = `cola-${createId()}`;
      const first = await upload(ana, casaA, jpeg, key, "Ticket");
      expect(first.status, first.text).toBe(201);
      expect(first.headers.get("idempotent-replayed")).toBeNull();
      const attachments = await countAttachments();
      const files = storedFiles().length;

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const again = await upload(ana, casaA, jpeg, key, "Ticket");
        expect(again.status).toBe(201);
        expect(again.json).toEqual(first.json);
        expect(again.headers.get("idempotent-replayed")).toBe("true");
      }
      expect(await countAttachments()).toBe(attachments);
      expect(storedFiles().length).toBe(files);

      // Sin la cabecera no hay idempotencia: es otra subida, y no se guarda ninguna clave.
      const plain = await upload(ana, casaA, jpeg, undefined, "Ticket");
      expect(plain.status).toBe(201);
      expect(plain.json?.["id"]).not.toBe(first.json?.["id"]);
      expect((await keyRows()).map((row) => row.key)).toEqual([key]);
    });

    it("RF-NUC-160 (lo que se guarda), RNF-NUC-02 (sin secretos en la clave guardada): la fila lleva el procedimiento, el usuario, la huella de la petición y la respuesta tal cual; ni el fichero, ni la cookie, ni la entrada", async () => {
      const key = `cola-${createId()}`;
      const first = await upload(ana, casaA, jpeg, key, "Ticket del súper");
      expect(first.status, first.text).toBe(201);
      const row = await keyRow(key);
      expect(row).toMatchObject({ householdId: casaA, route: UPLOAD_ROUTE, actorUserId: ana.id, responseStatus: 201, lockedUntil: null });
      expect(row?.responseBody).toEqual(first.json);
      expect(row?.requestHash).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(row ?? {}).sort()).toEqual(["actorUserId", "createdAt", "householdId", "key", "lockedUntil", "requestHash", "responseBody", "responseStatus", "route"]);
      // La huella no es reversible ni coincide con el sha256 del fichero guardado.
      const attachment = await db().selectFrom("core_attachment").select("sha256").where("id", "=", String(first.json?.["id"])).executeTakeFirstOrThrow();
      expect(row?.requestHash).not.toBe(attachment.sha256);
      const dump = JSON.stringify(row);
      expect(dump).not.toContain(ana.cookie.split("=")[1]);
      expect(dump).not.toContain(PASSWORD);
    });

    it("RF-NUC-160 (concurrencia): 8 peticiones simultáneas con la misma clave producen un solo adjunto y las 8 reciben la misma respuesta", async () => {
      const key = `cola-${createId()}`;
      const attachments = await countAttachments();
      const files = storedFiles().length;
      const replies = await Promise.all(Array.from({ length: 8 }, () => upload(ana, casaA, jpeg, key)));
      expect(replies.map((reply) => reply.status)).toEqual(Array<number>(8).fill(201));
      for (const reply of replies) expect(reply.json).toEqual(replies[0]?.json);
      expect(replies.filter((reply) => reply.headers.get("idempotent-replayed") === "true")).toHaveLength(7);
      expect(await countAttachments()).toBe(attachments + 1);
      expect(storedFiles().length).toBe(files + 2); // el original y su miniatura
      expect(await keyRows()).toHaveLength(1);
    }, 30_000);

    it("RF-NUC-160 (clave de otro usuario), RNF-NUC-01 (idempotencia): la respuesta guardada de un usuario NUNCA se sirve a otro que use la misma clave, y en otro hogar la clave es otra", async () => {
      const key = `cola-${createId()}`;
      const first = await upload(ana, casaA, jpeg, key);
      expect(first.status, first.text).toBe(201);
      const id = String(first.json?.["id"]);
      const attachments = await countAttachments();

      // Dani es del mismo hogar y manda exactamente la misma petición con la misma clave.
      const other = await upload(dani, casaA, jpeg, key);
      expect(other.status).toBe(409);
      expect(other.json).toMatchObject({ code: "CONFLICT", data: { reason: "idempotency-key-reused" } });
      expect(other.text).not.toContain(id);
      expect(other.headers.get("idempotent-replayed")).toBeNull();
      expect(await countAttachments()).toBe(attachments);
      // La clave sigue siendo de Ana.
      expect((await upload(ana, casaA, jpeg, key)).json).toEqual(first.json);

      // Berta no es de Casa A: el mismo 404 con clave que sin ella, y sin leer ni guardar nada.
      const outsider = await upload(berta, casaA, jpeg, key);
      const outsiderPlain = await upload(berta, casaA, jpeg);
      expect(outsider.status).toBe(404);
      expect(outsider.text).toBe(outsiderPlain.text);
      expect(outsider.text).not.toContain(id);
      expect(await upload(berta, "no-existe", jpeg, key)).toMatchObject({ status: 404, text: outsider.text });

      // En otro hogar la misma clave es otra operación: la de Ana en su hogar personal y la de Berta en el suyo.
      const elsewhere = await upload(ana, personalA, jpeg, key);
      expect(elsewhere.status).toBe(201);
      expect(elsewhere.json?.["id"]).not.toBe(id);
      const bertaOwn = await upload(berta, casaB, jpeg, key);
      expect(bertaOwn.status).toBe(201);
      expect(bertaOwn.headers.get("idempotent-replayed")).toBeNull();
      expect((await keyRows()).map((row) => row.householdId).sort()).toEqual([casaA, casaB, personalA].sort());
    });

    it("RF-NUC-160 (misma clave, otra petición): con otro fichero u otros datos responde 409 y no ejecuta ni cambia lo guardado", async () => {
      const key = `cola-${createId()}`;
      const first = await upload(ana, casaA, jpeg, key, "Ticket");
      expect(first.status, first.text).toBe(201);
      const attachments = await countAttachments();
      for (const reply of [await upload(ana, casaA, png, key, "Ticket"), await upload(ana, casaA, jpeg, key, "Otro título"), await upload(ana, casaA, jpeg, key)]) {
        expect(reply.status).toBe(409);
        expect(reply.json).toMatchObject({ code: "CONFLICT", data: { reason: "idempotency-key-reused" } });
        expect(reply.text).not.toContain(String(first.json?.["id"]));
      }
      expect(await countAttachments()).toBe(attachments);
      expect((await upload(ana, casaA, jpeg, key, "Ticket")).json).toEqual(first.json);
    });

    it("RF-NUC-160 (los errores no se recuerdan): una petición rechazada (422, 409 de hogar archivado, 429) no guarda la clave y el reintento con la misma clave se ejecuta", async () => {
      const key = `cola-${createId()}`;
      // 422: el contenido no es un tipo admitido.
      const rejected = await upload(ana, casaA, new TextEncoder().encode("esto no es una imagen"), key);
      expect(rejected.status).toBe(422);
      expect(await keyRows()).toEqual([]);
      const rejectedAgain = await upload(ana, casaA, new TextEncoder().encode("esto no es una imagen"), key);
      expect(rejectedAgain.status).toBe(422);
      expect(rejectedAgain.headers.get("idempotent-replayed")).toBeNull();

      // 429: agotado el límite de subidas, la clave tampoco se queda reservada…
      const limited = `cola-${createId()}`;
      const minute = Math.floor(Date.now() / 60_000) * 60_000;
      await db().deleteFrom("core_rate_limit").execute();
      // Esta ventana y la siguiente, por si el minuto cambia a mitad de la prueba.
      await db().insertInto("core_rate_limit").values([0, 60_000].map((offset) => ({ key: `attachment-upload:${ana.id}`, windowStart: new Date(minute + offset), count: 1000 }))).execute();
      expect((await upload(ana, casaA, jpeg, limited)).status).toBe(429);
      expect(await keyRows()).toEqual([]);
      // … y cuando el límite se levanta, el MISMO reintento (misma clave) se ejecuta y ya se guarda.
      await db().deleteFrom("core_rate_limit").execute();
      const retried = await upload(ana, casaA, jpeg, limited);
      expect(retried.status, retried.text).toBe(201);
      expect(retried.headers.get("idempotent-replayed")).toBeNull();
      expect((await upload(ana, casaA, jpeg, limited)).json).toEqual(retried.json);

      // 409: en un hogar archivado la guarda responde antes de mirar la clave.
      const archived = await sendJson(berta, "POST", "/api/v1/households", { name: "Archivado", type: "HOME" });
      const archivedId = String(archived.json?.["id"]);
      expect((await sendJson(berta, "POST", H(archivedId, "/status"), { status: "ARCHIVED" })).status).toBe(200);
      const blocked = await upload(berta, archivedId, jpeg, key);
      expect(blocked.status).toBe(409);
      expect(blocked.json).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE" });
      expect((await keyRows()).filter((row) => row.householdId === archivedId)).toEqual([]);
    });

    it("RF-NUC-160 (formato de la clave): una clave vacía, con espacios o de más de 128 caracteres responde 422 y no sube nada", async () => {
      const attachments = await countAttachments();
      for (const key of ["x".repeat(129), "con espacio", ""]) {
        const reply = await upload(ana, casaA, jpeg, key);
        expect(reply.status, JSON.stringify(key)).toBe(422);
        expect(reply.json, JSON.stringify(key)).toMatchObject({ code: "VALIDATION_ERROR" });
      }
      expect(await countAttachments()).toBe(attachments);
      expect((await upload(ana, casaA, jpeg, "x".repeat(128))).status).toBe(201);
    });

    it("RF-NUC-160 (caducidad): pasados 30 días la limpieza borra la clave, también la de una petición que se quedó a medias, y el reenvío vuelve a ejecutar", async () => {
      const key = `cola-${createId()}`;
      const first = await upload(ana, casaA, jpeg, key);
      expect(first.status, first.text).toBe(201);
      const now = Date.now();
      await db().insertInto("core_idempotency_key").values({ householdId: casaA, key: "a-medias", route: UPLOAD_ROUTE, actorUserId: ana.id, requestHash: "0".repeat(64), lockedUntil: new Date(now - 31 * DAY), createdAt: new Date(now - 31 * DAY) }).execute();

      const age = (days: number) => db().updateTable("core_idempotency_key").set({ createdAt: new Date(now - days * DAY) }).where("key", "=", key).execute();

      await age(29);
      await runCleanup(new Date(now));
      expect((await keyRows()).map((row) => row.key)).toEqual([key]);
      expect((await upload(ana, casaA, jpeg, key)).json).toEqual(first.json);

      await age(31);
      await runCleanup(new Date(now));
      expect(await keyRows()).toEqual([]);
      const after = await upload(ana, casaA, jpeg, key);
      expect(after.status).toBe(201);
      expect(after.headers.get("idempotent-replayed")).toBeNull();
      expect(after.json?.["id"]).not.toBe(first.json?.["id"]);
    });
  });

  // ------------------------------------------------------------------ Lo que NO es offline

  describe("procedimientos que no son offline: true", () => {
    it("RF-NUC-160 (solo offline: true), RNF-NUC-02 (respuestas con secretos): crear un hogar, una invitación o un código de emparejamiento y canjearlo ignoran la cabecera, se ejecutan cada vez y NADA de sus respuestas queda guardado", async () => {
      const key = `cola-${createId()}`;
      const withKey = { "idempotency-key": key };
      const secrets: string[] = [];
      // Los campos secretos de una respuesta: tokens, códigos y enlaces que los llevan.
      const collect = (value: unknown): void => {
        if (typeof value !== "object" || value === null) return;
        for (const [field, item] of Object.entries(value)) {
          if (typeof item === "string" && /token|code|url/i.test(field)) secrets.push(item);
          else collect(item);
        }
      };

      // Crear un hogar: dos peticiones idénticas con la misma clave crean dos hogares.
      const households = [await sendJson(ana, "POST", "/api/v1/households", { name: "Repetido", type: "HOME" }, withKey), await sendJson(ana, "POST", "/api/v1/households", { name: "Repetido", type: "HOME" }, withKey)];
      expect(households.map((reply) => reply.status)).toEqual([201, 201]);
      expect(households[0]?.json?.["id"]).not.toBe(households[1]?.json?.["id"]);

      // Crear una invitación: dos enlaces distintos; el token solo viaja en la respuesta.
      const expiresAt = new Date(Date.now() + 7 * DAY).toISOString();
      const invites = [await sendJson(ana, "POST", H(casaA, "/invites"), { expiresAt }, withKey), await sendJson(ana, "POST", H(casaA, "/invites"), { expiresAt }, withKey)];
      expect(invites.map((reply) => reply.status), invites[0]?.text).toEqual([201, 201]);
      expect(invites[0]?.text).not.toBe(invites[1]?.text);
      invites.forEach((reply) => collect(reply.json));

      // Crear un código de emparejamiento y canjearlo: códigos y tokens de dispositivo.
      const pairings = [await sendJson(ana, "POST", "/api/v1/devices/pairings", {}, withKey), await sendJson(ana, "POST", "/api/v1/devices/pairings", {}, withKey)];
      expect(pairings.map((reply) => reply.status), pairings[0]?.text).toEqual([201, 201]);
      expect(pairings[0]?.json?.["code"]).not.toBe(pairings[1]?.json?.["code"]);
      pairings.forEach((reply) => collect(reply.json));
      const redeem = { grant: "pairing_code", code: pairings[1]?.json?.["code"], device: { name: "Pixel de pruebas", platform: "ANDROID" } };
      const credentials = await sendJson(null, "POST", "/api/v1/devices/token", redeem, withKey, null);
      expect(credentials.status, credentials.text).toBe(200);
      expect(String(credentials.json?.["accessToken"])).toMatch(/^fgd_a_/);
      collect(credentials.json);
      // El código es de un solo uso: repetir el canje con la misma clave NO devuelve las credenciales otra vez.
      const again = await sendJson(null, "POST", "/api/v1/devices/token", redeem, withKey, null);
      expect(again.status).toBe(403);
      expect(again.text).not.toContain(String(credentials.json?.["accessToken"]));
      expect(again.text).not.toContain(String(credentials.json?.["refreshToken"]));

      for (const reply of [...households, ...invites, ...pairings, credentials, again]) expect(reply.headers.get("idempotent-replayed")).toBeNull();
      // Ni una fila: ninguna de esas respuestas (ni sus tokens) se ha guardado.
      expect(await keyRows()).toEqual([]);
      expect(secrets.length).toBeGreaterThanOrEqual(6);

      // Y la credencial de dispositivo recién emitida sí puede usar la clave en un procedimiento offline: el
      // actor es el mismo usuario, venga por cookie o por dispositivo.
      const form = () => {
        const data = new FormData();
        data.set("file", new File([new Uint8Array(jpeg)], "foto.jpg"));
        return data;
      };
      const bearer = { authorization: `Bearer ${String(credentials.json?.["accessToken"])}`, "idempotency-key": key };
      const fromDevice = await request("POST", H(casaA, "/attachments"), { headers: bearer, body: form(), origin: null });
      expect(fromDevice.status, fromDevice.text).toBe(201);
      const fromDeviceAgain = await request("POST", H(casaA, "/attachments"), { headers: bearer, body: form(), origin: null });
      expect(fromDeviceAgain.json).toEqual(fromDevice.json);
      expect(fromDeviceAgain.headers.get("idempotent-replayed")).toBe("true");
      const dump = JSON.stringify(await keyRows());
      for (const secret of secrets) expect(dump).not.toContain(secret);
    });
  });

  // ------------------------------------------------------------------ El mecanismo, con manejadores de prueba

  describe("runIdempotent con un procedimiento cualquiera", () => {
    it("RF-NUC-160 (concurrencia): de 8 llamadas simultáneas con la misma clave, el manejador se ejecuta una sola vez y las 8 reciben su salida", async () => {
      const key = `k-${createId()}`;
      let executions = 0;
      const results = await Promise.all(
        Array.from({ length: 8 }, async () =>
          runIdempotent(await callOf(ana, casaA, key), async () => {
            executions += 1;
            await sleep(300);
            return { id: "creado", n: executions, createdAt: new Date("2026-12-09T10:00:00.000Z") };
          }),
        ),
      );
      expect(executions).toBe(1);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      // Todas reciben lo mismo que viaja al cliente: el JSON de la salida (los instantes, en ISO 8601).
      for (const result of results) expect(JSON.parse(JSON.stringify(result.output))).toEqual({ id: "creado", n: 1, createdAt: "2026-12-09T10:00:00.000Z" });
      expect(await keyRow(key)).toMatchObject({ responseStatus: 201, lockedUntil: null, responseBody: { id: "creado", n: 1, createdAt: "2026-12-09T10:00:00.000Z" } });
    });

    it("RF-NUC-160 (acción sin resultado): una respuesta 204 también se recuerda y el reenvío no ejecuta", async () => {
      const key = `k-${createId()}`;
      let executions = 0;
      const run = async () => runIdempotent(await callOf(ana, casaA, key, { successStatus: 204 }), async () => void (executions += 1));
      expect(await run()).toEqual({ replayed: false, output: undefined });
      expect(await run()).toEqual({ replayed: true, output: undefined });
      expect(executions).toBe(1);
      expect(await keyRow(key)).toMatchObject({ responseStatus: 204, responseBody: null });
    });

    it("RF-NUC-160 (los errores no se recuerdan), RNF-NUC-12 (objetivo borrado): si el manejador falla la clave queda libre; sobre un objetivo ya borrado cada reintento recibe su 404 y, cuando funciona, se ejecuta una vez", async () => {
      const key = `k-${createId()}`;
      let executions = 0;
      const failing = async () => {
        executions += 1;
        throw new Error("no encontrado");
      };
      await expect(runIdempotent(await callOf(ana, casaA, key), failing)).rejects.toThrow("no encontrado");
      await expect(runIdempotent(await callOf(ana, casaA, key), failing)).rejects.toThrow("no encontrado");
      expect(executions).toBe(2);
      expect(await keyRow(key)).toBeUndefined();
      expect(await runIdempotent(await callOf(ana, casaA, key), async () => ({ ok: true }))).toEqual({ replayed: false, output: { ok: true } });
      expect(await runIdempotent(await callOf(ana, casaA, key), failing)).toEqual({ replayed: true, output: { ok: true } });
      expect(executions).toBe(2);
    });

    it("RF-NUC-160 (clave de otro usuario u otra petición), RNF-NUC-01 (idempotencia): otro usuario, otra entrada u otro procedimiento nunca reciben la salida guardada; otro hogar tiene sus propias claves", async () => {
      const key = `k-${createId()}`;
      const secret = { id: "de-ana", note: "solo para Ana" };
      expect((await runIdempotent(await callOf(ana, casaA, key), async () => secret)).replayed).toBe(false);
      const never = async () => {
        throw new Error("no debe ejecutarse");
      };

      await expect(runIdempotent(await callOf(dani, casaA, key), never)).rejects.toMatchObject({ code: "CONFLICT", status: 409, data: { reason: "idempotency-key-reused" } });
      const otherInput = await requestFingerprint("core.prueba.crear", { householdId: casaA, name: "pan" });
      await expect(runIdempotent(await callOf(ana, casaA, key, { fingerprint: otherInput }), never)).rejects.toMatchObject({ code: "CONFLICT", data: { reason: "idempotency-key-reused" } });

      // Otro procedimiento y otro hogar: la misma clave es otra operación, que sí se ejecuta.
      expect(await runIdempotent(await callOf(ana, casaA, key, { route: "core.prueba.borrar" }), async () => "otra")).toEqual({ replayed: false, output: "otra" });
      expect(await runIdempotent(await callOf(ana, personalA, key), async () => "personal")).toEqual({ replayed: false, output: "personal" });
      expect(await runIdempotent(await callOf(berta, casaB, key), async () => "de-berta")).toEqual({ replayed: false, output: "de-berta" });
      expect(await runIdempotent(await callOf(ana, casaA, key), never)).toEqual({ replayed: true, output: secret });
      // El cliente acotado de Berta no ve ni toca las claves de Casa A.
      expect(await (await tenantOf(berta, casaB)).selectFrom("core_idempotency_key").select(["key", "route"]).execute()).toEqual([{ key, route: "core.prueba.crear" }]);
    });

    it("RF-NUC-160 (huella de la petición): no depende del orden de los campos; cambia con cualquier valor, con el contenido de un fichero y con el procedimiento", async () => {
      const file = (bytes: string) => new File([bytes], "a.txt");
      const base = await requestFingerprint("r", { householdId: "h", name: "leche", file: file("abc"), tags: ["a", "b"] });
      expect(await requestFingerprint("r", { tags: ["a", "b"], file: new File(["abc"], "otro-nombre.bin"), name: "leche", householdId: "h", extra: undefined })).toBe(base);
      expect(await requestFingerprint("r", { householdId: "h", name: "leche", file: file("abd"), tags: ["a", "b"] })).not.toBe(base);
      expect(await requestFingerprint("r", { householdId: "h", name: "leche", file: file("abc"), tags: ["b", "a"] })).not.toBe(base);
      expect(await requestFingerprint("r", { householdId: "h2", name: "leche", file: file("abc"), tags: ["a", "b"] })).not.toBe(base);
      expect(await requestFingerprint("r2", { householdId: "h", name: "leche", file: file("abc"), tags: ["a", "b"] })).not.toBe(base);
    });

    it("RF-NUC-160 (petición en curso): mientras otra petición con la misma clave sigue en curso, el reenvío espera y acaba en 409 con el tiempo de reintento, sin ejecutar", async () => {
      const key = `k-${createId()}`;
      const now = new Date();
      await db().insertInto("core_idempotency_key").values({ householdId: casaA, key, route: "core.prueba.crear", actorUserId: ana.id, requestHash: (await callOf(ana, casaA, key)).fingerprint, lockedUntil: new Date(now.getTime() + 20_000), createdAt: now }).execute();
      let pauses = 0;
      const call = await callOf(ana, casaA, key, { now: () => now, pause: async () => void (pauses += 1) });
      await expect(runIdempotent(call, async () => "no debe ejecutarse")).rejects.toMatchObject({ code: "CONFLICT", status: 409, data: { reason: "idempotency-in-progress", retryAfterSeconds: 20 } });
      expect(pauses).toBeGreaterThan(10);
      expect(await keyRow(key)).toMatchObject({ responseStatus: null });
    });

    it("RF-NUC-160 (reserva caducada): si el proceso murió a medias, pasado el plazo de la reserva UNA sola de las peticiones la toma y ejecuta", async () => {
      const key = `k-${createId()}`;
      const started = new Date(Date.now() - IDEMPOTENCY_LEASE_MS - 5_000);
      const fingerprint = (await callOf(ana, casaA, key)).fingerprint;
      await db().insertInto("core_idempotency_key").values({ householdId: casaA, key, route: "core.prueba.crear", actorUserId: ana.id, requestHash: fingerprint, lockedUntil: new Date(started.getTime() + IDEMPOTENCY_LEASE_MS), createdAt: started }).execute();
      let executions = 0;
      const results = await Promise.all(
        Array.from({ length: 5 }, async () =>
          runIdempotent(await callOf(ana, casaA, key), async () => {
            executions += 1;
            await sleep(200);
            return "recuperada";
          }),
        ),
      );
      expect(executions).toBe(1);
      expect(results.map((result) => result.output)).toEqual(Array<string>(5).fill("recuperada"));
      // La clave conserva su fecha original: caduca a los 30 días de la primera petición.
      expect((await keyRow(key))?.createdAt.getTime()).toBe(started.getTime());
    });
  });
});
