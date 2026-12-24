import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { STATUS_CHECK_IDS } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { copyToHousehold } from "@/core/attachments";
import { readLastBackup, verifyDump } from "@/core/backup";
import { loadEnv, SERVER_VERSION } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import {
  holdHouseholdKey,
  integrationDatabaseAvailable,
  integrationDb,
  jobStates,
  postgresClientAvailable,
  sabotageJobsSchema,
  useFreshDatabase,
  waitForLockWaiters,
  type FreshDatabase,
} from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Administración de la instancia, por HTTP contra el arranque de verdad, PostgreSQL, pg-boss y un
// disco real: hogares, ajustes, cuota, copias y estado
// (docs/cambios/2026-12-20-administracion-de-la-instancia.md). Las cuentas, en su propio fichero.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const MB = 1024 * 1024;
/** Valores reconocibles: ninguno puede salir en una respuesta. */
const SECRET = "int-secreto-reconocible-0123456789abcdef0123456789";
const OCR_KEY = "clave-ocr-reconocible-0123456789";
const OCR_URL = "https://ocr-reconocible.test/v1";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}
interface CallOptions {
  cookie?: string;
  bearer?: string;
}
interface User {
  id: string;
  name: string;
  cookie: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`no ha ocurrido a tiempo: ${what}`);
    await sleep(100);
  }
}
/** Un campo de la respuesta con su tipo; falla si no viene. */
function field<T>(reply: Reply, name: string): T {
  const value = reply.json?.[name];
  if (value === undefined || value === null) throw new Error(`la respuesta no trae «${name}»: ${reply.text}`);
  return value as T;
}
type Check = Record<string, unknown>;
const checkOf = (reply: Reply, id: string) => field<Check[]>(reply, "checks").find((check) => check["id"] === id);
/** Un PDF de `bytes` bytes: se guarda tal cual, así que su tamaño final se conoce. */
const pdf = (bytes: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(bytes - 9, 32)]);

describe.skipIf(!integrationDatabaseAvailable())("administración de la instancia (PostgreSQL, cola y disco)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let root = "";
  let dataDir = "";
  let ipCounter = 0;
  let passwordHash = "";
  let ana: User;
  let berta: User;
  let casa = "";
  let personal = "";
  const savedPath = process.env["PATH"];

  async function call(method: string, url: string, body?: unknown, options: CallOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}` };
    if (options.bearer) headers["authorization"] = `Bearer ${options.bearer}`;
    else headers["origin"] = ORIGIN;
    if (options.cookie) headers["cookie"] = options.cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }
  const admin = (method: string, url: string, body?: unknown) => call(method, `/api/v1/admin${url}`, body, { cookie: ana.cookie });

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
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, name, cookie: await openSession(email) };
  }

  async function upload(householdId: string, data: Buffer, user = ana): Promise<Reply> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(data)], "factura-reconocible.pdf", { type: "application/pdf" }));
    const response = await app.request(`/api/v1/households/${householdId}/attachments`, {
      method: "POST",
      headers: { origin: ORIGIN, cookie: user.cookie, "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}` },
      body: form,
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as Record<string, unknown> };
  }

  async function apiKey(user: User): Promise<string> {
    const reply = await call("POST", "/api/v1/me/api-keys", { name: "Clave" }, { cookie: user.cookie });
    expect(reply.status, reply.text).toBe(201);
    const key = /fgr_[A-Za-z0-9_-]+/.exec(String(reply.json?.["key"] ?? reply.text))?.[0];
    if (!key) throw new Error("la respuesta no trae la clave");
    return key;
  }

  async function pairDevice(user: User): Promise<string> {
    const pairing = await call("POST", "/api/v1/devices/pairings", {}, { cookie: user.cookie });
    expect(pairing.status, pairing.text).toBe(201);
    const credentials = await call("POST", "/api/v1/devices/token", { grant: "pairing_code", code: pairing.json?.["code"], device: { name: "Móvil", platform: "ANDROID" } });
    expect(credentials.status, credentials.text).toBe(200);
    return String(credentials.json?.["accessToken"]);
  }

  async function newHousehold(name: string, user = ana): Promise<string> {
    const reply = await call("POST", "/api/v1/households", { name, type: "HOME" }, { cookie: user.cookie });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json?.["id"]);
  }

  const contextOf = async (user: User, householdId: string): Promise<HouseholdContext> =>
    (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now: new Date() })).ctx;

  const events = async (kind: string) => (await integrationDb().selectFrom("core_security_event").select(["userId", "detail"]).where("kind", "=", kind).orderBy("createdAt").orderBy("id").execute());
  const setting = async (key: string) => (await integrationDb().selectFrom("core_instance_setting").select("value").where("key", "=", key).executeTakeFirst())?.value ?? null;
  const setSettings = (body: Record<string, unknown>) => admin("PUT", "/settings", { householdCreation: "anyUser", defaultAttachmentQuotaMb: null, ...body });
  const filesOf = (householdId: string) => {
    const directory = path.join(dataDir, "attachments", householdId);
    return existsSync(directory) ? readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length : 0;
  };

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_admin");
    root = mkdtempSync(path.join(tmpdir(), "fogarr-admin-"));
    dataDir = path.join(root, "datos-reconocibles");
    mkdirSync(dataDir);
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: SECRET,
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
        FOGARR_INSTANCE_NAME: "Casa grande",
        FOGARR_OCR_PROVIDER: "openai-compatible",
        FOGARR_OCR_BASE_URL: OCR_URL,
        FOGARR_OCR_API_KEY: OCR_KEY,
        FOGARR_OCR_MODEL: "modelo",
      }),
    );
    app = createApp(deps);
    const setup = await call("POST", "/api/v1/setup", { name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } });
    expect(setup.status, setup.text).toBe(201);
    casa = String(setup.json?.["householdId"]);
    personal = String(setup.json?.["personalHouseholdId"]);
    ana = { id: String(setup.json?.["userId"]), name: "Ana", cookie: await openSession("ana@fogarr.test") };
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    berta = await createUser("Berta");
  });

  afterAll(async () => {
    process.env["PATH"] = savedPath;
    await deps?.jobs.stop();
    await database?.drop();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Quién entra

  it("RF-NUC-67 (/admin: hogares, ajustes, copias y estado): 404 a quien no administra, sin sesión, con un dispositivo y con una clave de API de quien sí administra", async () => {
    const who: Array<[string, CallOptions]> = [
      ["sin sesión", {}],
      ["no administradora", { cookie: berta.cookie }],
      ["dispositivo", { bearer: await pairDevice(ana) }],
      ["clave de API", { bearer: await apiKey(ana) }],
    ];
    const routes: Array<[string, string, unknown?]> = [
      ["GET", "/households"],
      ["PATCH", `/households/${casa}`, { attachmentQuotaMb: 1 }],
      ["GET", "/settings"],
      ["PUT", "/settings", { householdCreation: "adminOnly", defaultAttachmentQuotaMb: 1 }],
      ["GET", "/backups"],
      ["POST", "/backups", {}],
      ["GET", "/status"],
    ];
    for (const [label, options] of who) {
      for (const [method, url, body] of routes) expect((await call(method, `/api/v1/admin${url}`, body, options)).status, `${label}: ${method} ${url}`).toBe(404);
    }
    expect(await setting("householdCreation")).toBeNull();
    expect((await integrationDb().selectFrom("core_household").select("attachmentQuotaMb").where("id", "=", casa).executeTakeFirstOrThrow()).attachmentQuotaMb).toBeNull();
  });

  // ------------------------------------------------------------------ Hogares

  it("RF-NUC-68: la lista da metadatos y sumas de todos los hogares, el más reciente primero y por páginas, y nada de su contenido", async () => {
    const ajena = await newHousehold("Casa de Berta", berta);
    const bertaCtx = await contextOf(berta, ajena);
    await integrationDb()
      .insertInto("core_member")
      .values([
        { id: createId(), householdId: ajena, userId: null, displayName: "Nombre-reconocible", role: "MEMBER" },
        { id: createId(), householdId: ajena, userId: null, displayName: "Se fue", role: "MEMBER", status: "LEFT", leftAt: new Date() },
      ])
      .execute();
    const first = await upload(ajena, pdf(1000), berta);
    const second = await upload(ajena, pdf(500), berta);
    expect([first.status, second.status]).toEqual([201, 201]);
    await integrationDb().updateTable("core_attachment").set({ deletedAt: new Date() }).where("id", "=", String(second.json?.["id"])).execute();

    const all = await admin("GET", "/households");
    expect(all.status, all.text).toBe(200);
    const items = all.json?.["items"] as Array<Record<string, unknown>>;
    expect(items.map((item) => item["id"])[0]).toBe(ajena);
    expect(new Set(items.map((item) => item["id"]))).toEqual(new Set([ajena, casa, personal]));
    expect(items[0]).toEqual({
      id: ajena,
      name: "Casa de Berta",
      type: "HOME",
      status: "ACTIVE",
      memberCount: 2,
      attachmentBytes: 1000,
      attachmentQuotaMb: null,
      createdAt: expect.any(String),
      personalOf: null,
      removalDueAt: null,
    });
    expect(items.find((item) => item["id"] === personal)).toMatchObject({ type: "PERSONAL", personalOf: { userId: ana.id, name: "Ana" }, attachmentBytes: 0 });
    for (const secret of ["Nombre-reconocible", "factura-reconocible", bertaCtx.member.id]) expect(all.text).not.toContain(secret);

    const seen: unknown[] = [];
    let cursor: string | null = null;
    do {
      const page: Reply = await admin("GET", `/households?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      expect(page.json?.["items"]).toHaveLength(1);
      seen.push(...field<Array<{ id: string }>>(page, "items").map((item) => item.id));
      cursor = page.json?.["nextCursor"] as string | null;
    } while (cursor);
    expect(seen).toEqual(items.map((item) => item["id"]));
  });

  it("RF-NUC-68 (cuota): se fija y se quita, con su rastro en la cuenta de quien administra; repetirla no deja otro; un hogar que no existe, 404", async () => {
    const id = await newHousehold("Casa con cuota");
    const fixed = await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: 5 });
    expect(fixed.status, fixed.text).toBe(200);
    expect(fixed.json).toMatchObject({ id, attachmentQuotaMb: 5, memberCount: 1 });
    await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: 5 });
    expect((await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: null })).json).toMatchObject({ attachmentQuotaMb: null });
    expect(await events("admin.householdQuotaSet")).toEqual([
      { userId: ana.id, detail: { householdId: id, quotaMb: 5, byUserId: ana.id } },
      { userId: ana.id, detail: { householdId: id, quotaMb: null, byUserId: ana.id } },
    ]);
    expect((await admin("PATCH", "/households/no-existe", { attachmentQuotaMb: 5 })).status).toBe(404);
    for (const attachmentQuotaMb of [0, -1, 1.5]) expect((await admin("PATCH", `/households/${id}`, { attachmentQuotaMb })).status).toBe(400);
  });

  // ------------------------------------------------------------------ Ajustes

  it("RF-NUC-67 (ajustes de la instancia): se leen con lo que fija el entorno, y solo un cambio de verdad deja rastro", async () => {
    const initial = await admin("GET", "/settings");
    expect(initial.json).toEqual({
      householdCreation: "anyUser",
      defaultAttachmentQuotaMb: null,
      environment: { instanceName: "Casa grande", registration: expect.any(String), maxMembers: expect.any(Number), maxUploadMb: expect.any(Number), disabledModules: [] },
    });
    await setSettings({});
    expect(await events("admin.settingsChanged")).toEqual([]);
    const changed = await setSettings({ defaultAttachmentQuotaMb: 7 });
    expect(changed.json).toMatchObject({ householdCreation: "anyUser", defaultAttachmentQuotaMb: 7 });
    expect((await admin("GET", "/settings")).json).toEqual(changed.json);
    await setSettings({});
    expect((await events("admin.settingsChanged")).map((event) => event.detail)).toEqual([
      { householdCreation: "anyUser", defaultAttachmentQuotaMb: 7, byUserId: ana.id },
      { householdCreation: "anyUser", defaultAttachmentQuotaMb: null, byUserId: ana.id },
    ]);
  });

  it("RF-NUC-22: con `adminOnly`, crear un hogar responde 403 a quien no administra, también con clave de API, y `me` lo dice; quien administra puede", async () => {
    const me = async (options: CallOptions) => (await call("GET", "/api/v1/me", undefined, options)).json?.["canCreateHouseholds"];
    const create = (options: CallOptions) => call("POST", "/api/v1/households", { name: "Otra", type: "HOME" }, options);
    const bertaKey = await apiKey(berta);
    expect(await me({ cookie: berta.cookie })).toBe(true);
    await setSettings({ householdCreation: "adminOnly" });
    try {
      const before = (await integrationDb().selectFrom("core_household").select("id").execute()).length;
      for (const options of [{ cookie: berta.cookie }, { bearer: bertaKey }]) {
        const denied = await create(options);
        expect(denied.status, denied.text).toBe(403);
        expect(denied.json).toMatchObject({ code: "FORBIDDEN" });
        expect(await me(options)).toBe(false);
      }
      expect((await integrationDb().selectFrom("core_household").select("id").execute()).length).toBe(before);
      expect(await me({ cookie: ana.cookie })).toBe(true);
      expect((await create({ cookie: ana.cookie })).status).toBe(201);
    } finally {
      await setSettings({});
    }
    expect((await create({ cookie: berta.cookie })).status).toBe(201);
  });

  // ------------------------------------------------------------------ Cuota

  it("RF-NUC-77: la subida que supera la cuota responde 413 `QUOTA_EXCEEDED` sin dejar fila ni fichero; la propia manda sobre la de la instancia y lo borrado no cuenta", async () => {
    const id = await newHousehold("Casa llena");
    await setSettings({ defaultAttachmentQuotaMb: 1 });
    try {
      const first = await upload(id, pdf(0.6 * MB));
      expect(first.status, first.text).toBe(201);
      const rejected = await upload(id, pdf(0.6 * MB));
      expect(rejected.status, rejected.text).toBe(413);
      const size = pdf(0.6 * MB).length;
      expect(rejected.json).toMatchObject({ code: "QUOTA_EXCEEDED", data: { usedBytes: size, quotaBytes: MB, fileBytes: size } });
      expect(filesOf(id)).toBe(1);
      const detail = await call("GET", `/api/v1/households/${id}`, undefined, { cookie: ana.cookie });
      expect(detail.json?.["attachmentUsage"]).toEqual({ usedBytes: size, quotaBytes: MB });

      await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: 2 });
      expect((await upload(id, pdf(0.6 * MB))).status).toBe(201);
      await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: null });
      // Bajar la cuota no borra nada: solo frena lo nuevo.
      expect((await upload(id, pdf(100))).status).toBe(413);
      expect(filesOf(id)).toBe(2);
      await integrationDb().updateTable("core_attachment").set({ deletedAt: new Date() }).where("householdId", "=", id).execute();
      // Justo hasta el borde, cabe.
      expect((await upload(id, pdf(MB))).status).toBe(201);
      expect((await upload(id, pdf(100))).status).toBe(413);
    } finally {
      await setSettings({});
    }
    expect((await call("GET", `/api/v1/households/${id}`, undefined, { cookie: ana.cookie })).json?.["attachmentUsage"]).toEqual({ usedBytes: MB, quotaBytes: null });
  });

  it("RF-NUC-77: dos subidas simultáneas no caben las dos donde solo cabe una", async () => {
    const id = await newHousehold("Casa con prisa");
    await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: 1 });
    const held = await holdHouseholdKey(id, "core.attachments.quota");
    const uploads = Promise.all([upload(id, pdf(0.7 * MB)), upload(id, pdf(0.7 * MB))]);
    try {
      await waitForLockWaiters(2);
    } finally {
      await held.release();
    }
    expect((await uploads).map((reply) => reply.status).sort()).toEqual([201, 413]);
    expect(filesOf(id)).toBe(1);
  });

  it("RF-NUC-77 (copiar a otro hogar): la copia cuenta para la cuota del destino", async () => {
    const id = await newHousehold("Casa destino");
    await admin("PATCH", `/households/${id}`, { attachmentQuotaMb: 1 });
    const original = await upload(casa, pdf(0.6 * MB));
    const [source, target] = [await contextOf(ana, casa), await contextOf(ana, id)];
    await copyToHousehold(source, target, String(original.json?.["id"]));
    await expect(copyToHousehold(source, target, String(original.json?.["id"]))).rejects.toMatchObject({ code: "QUOTA_EXCEEDED" });
    expect(filesOf(id)).toBe(1);
  });

  // ------------------------------------------------------------------ Copias

  describe("copias", () => {
    const JOB = "core.backup.manual";
    const backupsDir = () => path.join(dataDir, "backups");
    const request = () => admin("POST", "/backups", {});
    /** Un `pg_dump` de mentira, el primero del `PATH`. */
    function fakePgDump(script: string): void {
      const bin = path.join(root, "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(path.join(bin, "pg_dump"), `#!/bin/sh\n${script}\n`);
      chmodSync(path.join(bin, "pg_dump"), 0o755);
      process.env["PATH"] = `${bin}:${savedPath}`;
    }
    async function finished(): Promise<string> {
      await until(async () => (await jobStates(JOB)).every((state) => state === "completed" || state === "failed"), "la copia termina");
      return (await jobStates(JOB)).at(-1) ?? "";
    }

    beforeEach(async () => {
      await integrationDb().deleteFrom("core_rate_limit").execute();
    });
    afterEach(async () => {
      process.env["PATH"] = savedPath;
      await deps.jobs.stop();
      // Borra el esquema de pg-boss: la prueba siguiente empieza con la cola vacía.
      await sabotageJobsSchema(false);
      await integrationDb().deleteFrom("core_instance_setting").where("key", "in", ["backupRequest", "lastBackup"]).execute();
      await integrationDb().deleteFrom("core_security_event").where("kind", "=", "admin.backupRequested").execute();
      rmSync(backupsDir(), { recursive: true, force: true });
    });

    it("RF-NUC-133: sin ninguna copia, la lista sale vacía con su programación; con ellas, solo el nombre del fichero, nunca la ruta", async () => {
      expect((await admin("GET", "/backups")).json).toEqual({ items: [], schedule: "0 3 * * *", timezone: expect.any(String), keep: 7, webKeep: 5, last: null, pending: null });
      mkdirSync(backupsDir());
      writeFileSync(path.join(backupsDir(), "fogarr-0.1.0-20261201-030000.sql.gz"), "abc");
      writeFileSync(path.join(backupsDir(), "fogarr-0.1.0-20261202-030000.sql.gz.partial"), "abc");
      const listed = await admin("GET", "/backups");
      expect(listed.json?.["items"]).toEqual([
        { file: "fogarr-0.1.0-20261201-030000.sql.gz", kind: "auto", version: "0.1.0", createdAt: "2026-12-01T03:00:00.000Z", sizeBytes: 3, includesAttachments: false },
      ]);
      expect(listed.text).not.toContain("datos-reconocibles");
    });

    it("RF-NUC-133 (sin cola): 409 `WORKER_UNAVAILABLE` y no queda marca ni rastro, ni con la cola parada ni si no admite el trabajo", async () => {
      const unavailable = async () => {
        const reply = await request();
        expect(reply.status, reply.text).toBe(409);
        expect(reply.json).toMatchObject({ code: "WORKER_UNAVAILABLE" });
        expect(await setting("backupRequest")).toBeNull();
        expect(await events("admin.backupRequested")).toEqual([]);
      };
      await unavailable();
      await deps.jobs.start({ work: false });
      // Una petición anterior que nadie ha ejecutado sigue en la cola exclusiva.
      expect(await deps.jobs.enqueue(JOB)).toEqual(expect.any(String));
      await unavailable();
    });

    it("RF-NUC-133: pedida dos veces a la vez, se encola UNA; mientras no termina, 409 `BACKUP_IN_PROGRESS`; una petición de hace más de una hora ya no cuenta", async () => {
      await deps.jobs.start({ work: false });
      const replies = await Promise.all([request(), request()]);
      expect(replies.map((reply) => reply.status).sort(), replies.map((reply) => reply.text).join()).toEqual([202, 409]);
      expect(replies.find((reply) => reply.status === 409)?.json).toMatchObject({ code: "BACKUP_IN_PROGRESS" });
      const requestedAt = replies.find((reply) => reply.status === 202)?.json?.["requestedAt"];
      expect((await admin("GET", "/backups")).json?.["pending"]).toEqual({ requestedAt });
      expect((await request()).json).toMatchObject({ code: "BACKUP_IN_PROGRESS" });
      expect(await jobStates(JOB)).toHaveLength(1);
      expect(await events("admin.backupRequested")).toEqual([{ userId: ana.id, detail: { byUserId: ana.id } }]);
      // La petición no hace la copia.
      expect(existsSync(backupsDir())).toBe(false);

      await integrationDb().updateTable("core_instance_setting").set({ value: JSON.stringify({ requestedAt: new Date(Date.now() - 61 * 60_000).toISOString() }) }).where("key", "=", "backupRequest").execute();
      expect((await admin("GET", "/backups")).json?.["pending"]).toBeNull();
    });

    it("RF-NUC-133: con la marca caducada y el trabajador vivo, la que sigue en la cola cuenta como en marcha", async () => {
      await deps.jobs.start({ work: false });
      expect(await deps.jobs.enqueue(JOB)).toEqual(expect.any(String));
      const value = JSON.stringify({ at: new Date().toISOString(), version: SERVER_VERSION });
      const saved = await setting("workerHeartbeat");
      await integrationDb().insertInto("core_instance_setting").values({ key: "workerHeartbeat", value, updatedAt: new Date() }).onConflict((conflict) => conflict.column("key").doUpdateSet({ value })).execute();
      expect((await request()).json).toMatchObject({ code: "BACKUP_IN_PROGRESS" });
      expect(await setting("backupRequest")).toBeNull();
      if (saved === null) await integrationDb().deleteFrom("core_instance_setting").where("key", "=", "workerHeartbeat").execute();
      else await integrationDb().updateTable("core_instance_setting").set({ value: JSON.stringify(saved) }).where("key", "=", "workerHeartbeat").execute();
    });

    it("RF-NUC-133: como mucho 6 copias por hora en la instancia", async () => {
      await deps.jobs.start({ work: false });
      const hour = 60 * 60_000;
      const windowStart = new Date(Math.floor(Date.now() / hour) * hour);
      const spent = (count: number) =>
        integrationDb()
          .insertInto("core_rate_limit")
          .values({ key: "admin-backup", windowStart, count })
          .onConflict((conflict) => conflict.columns(["key", "windowStart"]).doUpdateSet({ count }))
          .execute();
      await spent(6);
      expect((await request()).status).toBe(429);
      expect(await setting("backupRequest")).toBeNull();
      await spent(5);
      expect((await request()).status).toBe(202);
    });

    it("RF-NUC-133 (fallo): el trabajo no se reintenta, quita la marca y el error se enseña en una línea y sin datos de la conexión; el estado lo dice", async () => {
      fakePgDump('echo "CREATE TABLE a();"\nprintf \'connection to server at "%s" (10.20.30.40), port 5432 failed:\\nFATAL: password authentication failed for user "%s"; clave %s\' "$PGHOST" "$PGUSER" "$PGPASSWORD" >&2\nexit 1');
      await deps.jobs.start();
      expect((await request()).status).toBe(202);
      expect(await finished()).toBe("failed");
      expect(await jobStates(JOB)).toEqual(["failed"]);
      const listed = await admin("GET", "/backups");
      expect(listed.json).toMatchObject({ items: [], pending: null, last: { ok: false, kind: "web" } });
      const error = String(field<Record<string, unknown>>(listed, "last")["error"]);
      expect(error).toContain("pg_dump terminó con código 1");
      expect(error).not.toContain("\n");
      expect(readdirSync(backupsDir())).toEqual([]);
      const status = await admin("GET", "/status");
      expect(checkOf(status, "backup")).toMatchObject({ level: "error", reason: "backupFailed", params: { error } });
      const { hostname, username, password } = new URL(database.url);
      for (const value of [`"${hostname}"`, `"${decodeURIComponent(username)}"`, "10.20.30.40", database.url, ...(password && password !== "fogarr" ? [decodeURIComponent(password)] : [])]) {
        for (const body of [listed.text, status.text]) expect(body.includes(value) || body.includes(JSON.stringify(value).slice(1, -1))).toBe(false);
      }
    });

    it("RF-NUC-133: el trabajador hace la copia, sale en la lista y se puede pedir otra", async () => {
      fakePgDump('echo "CREATE TABLE a();"');
      await deps.jobs.start();
      expect((await request()).status).toBe(202);
      expect(await finished()).toBe("completed");
      const { json } = await admin("GET", "/backups");
      expect(json).toMatchObject({ pending: null, last: { ok: true, kind: "web", error: null } });
      expect(json?.["items"]).toEqual([expect.objectContaining({ kind: "web", version: SERVER_VERSION, includesAttachments: false, file: (await readLastBackup())?.file })]);
      const status = await admin("GET", "/status");
      expect(checkOf(status, "backup")).toMatchObject({ level: "ok", reason: "backupOk" });
      expect((await request()).status).toBe(202);
      await finished();
    });

    it("RF-NUC-133 (retención): se conservan las 5 últimas pedidas aquí; si la nueva falla no se borra ninguna, y las demás clases no se tocan nunca", async () => {
      const old = (prefix: string, day: number, extension = "sql.gz") => `${prefix}0.1.0-202612${String(day).padStart(2, "0")}-120000.${extension}`;
      const others = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((day) => [old("fogarr-", day), old("fogarr-manual-", day), old("fogarr-manual-", day, "tar"), old("pre-migrate-", day)]);
      // Siete, dos de más: así se nota si se borrara algo cuando la copia falla.
      const web = [1, 2, 3, 4, 5, 6, 7].map((day) => old("fogarr-web-", day));
      mkdirSync(backupsDir());
      for (const file of [...others, ...web, "notas.txt"]) writeFileSync(path.join(backupsDir(), file), "copia");
      const all = [...others, ...web, "notas.txt"].sort();

      fakePgDump("exit 1");
      await deps.jobs.start();
      expect((await request()).status).toBe(202);
      expect(await finished()).toBe("failed");
      expect(readdirSync(backupsDir()).sort()).toEqual(all);

      fakePgDump('echo "CREATE TABLE a();"');
      expect((await request()).status).toBe(202);
      await vi.waitFor(async () => expect(await readLastBackup()).toMatchObject({ status: "ok", kind: "web" }), { timeout: 20_000, interval: 100 });
      const file = (await readLastBackup())?.file ?? "";
      expect(file).toMatch(/^fogarr-web-/);
      expect(readdirSync(backupsDir()).sort()).toEqual([...others, ...web.slice(3), file, "notas.txt"].sort());
    });

    it.skipIf(!postgresClientAvailable())("RF-NUC-133 (pg_dump de verdad): la copia pedida es un volcado completo", async () => {
      await deps.jobs.start();
      expect((await request()).status).toBe(202);
      expect(await finished()).toBe("completed");
      const file = (await readLastBackup())?.file ?? "";
      expect(await verifyDump(path.join(backupsDir(), file))).toMatchObject({ kind: "web", version: SERVER_VERSION });
    });
  });

  // ------------------------------------------------------------------ Estado

  it("RF-NUC-05: el estado trae todas las comprobaciones en su orden y el espacio; el trabajador cuenta como en marcha cuando da señales", async () => {
    const worker = async () => {
      const reply = await admin("GET", "/status");
      expect(reply.status, reply.text).toBe(200);
      const checks = reply.json?.["checks"] as Array<Record<string, unknown>>;
      expect(checks.map((check) => check["id"])).toEqual([...STATUS_CHECK_IDS]);
      return checks[0];
    };
    await integrationDb().deleteFrom("core_instance_setting").where("key", "=", "workerHeartbeat").execute();
    expect(await worker()).toMatchObject({ reason: "workerStarting" });

    await deps.jobs.start();
    try {
      await deps.jobs.enqueue("core.worker.heartbeat");
      await until(async () => (await setting("workerHeartbeat")) !== null, "el trabajador da señales");
    } finally {
      await deps.jobs.stop();
    }
    expect(await setting("workerHeartbeat")).toEqual({ at: expect.any(String), version: SERVER_VERSION });
    expect(await worker()).toMatchObject({ level: "ok", reason: "workerOk", params: { lastSeenAt: expect.any(String) } });

    const status = await admin("GET", "/status");
    const storage = field<Record<string, number>>(status, "storage");
    expect(storage).toEqual({ freeBytes: expect.any(Number), totalBytes: expect.any(Number), attachmentBytes: expect.any(Number), backupBytes: 0, databaseBytes: expect.any(Number) });
    expect(storage["databaseBytes"]).toBeGreaterThan(MB);
    const sum = (await integrationDb().selectFrom("core_attachment").select("sizeBytes").where("deletedAt", "is", null).execute()).reduce((total, row) => total + row.sizeBytes, 0);
    expect(storage["attachmentBytes"]).toBe(sum);
    expect(checkOf(status, "ocr")).toMatchObject({ reason: "ocrOn", params: { providers: "openai-compatible" } });
  });

  it("RF-NUC-05: ninguna respuesta de administración lleva un secreto, la conexión ni la carpeta de datos", async () => {
    const password = decodeURIComponent(new URL(database.url).password);
    for (const url of ["/status", "/settings", "/backups", "/households"]) {
      const { status, text } = await admin("GET", url);
      expect(status).toBe(200);
      for (const secret of [SECRET, OCR_KEY, "ocr-reconocible.test", database.url, "postgresql://", "datos-reconocibles", ...(password.length > 8 ? [password] : [])]) {
        expect(text.includes(secret), url).toBe(false);
      }
    }
  });
});
