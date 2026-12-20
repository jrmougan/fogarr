// Piezas comunes de las pruebas de integración de la aplicación: el servidor REAL compilado
// como proceso aparte, la «web» por `fetch` (registro, sesión, códigos de emparejamiento) y un
// «móvil» emparejado con el código de la aplicación (credencial, cliente con credencial y una
// cola de escrituras sobre un SQLite real en memoria). No es una prueba: lo importan los
// `*.int.test.ts` (Listas; `devices.int.test.ts` tiene aún sus propias copias).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ApiClient } from "@fogarr/api/client";
import { createDeviceApiClient, createPublicApiClient, networkFetch, type ClientIdentity } from "@/core/api/client";
import { LocalFileMissingError, uploadAttachment, UploadNetworkError, type UploadFile, type UploadTransport } from "@/core/attachments/upload";
import { createDeviceAuth } from "@/core/auth/device-auth";
import { createPairingFlow } from "@/core/auth/pairing";
import { memoryCredentialStore } from "@/core/auth/stored-credentials";
import { createLocalDatabase } from "@/core/db/database";
import type { SqlDriver, SqlValue } from "@/core/db/driver";
import { createOutboxDispatcher, type PurposeHandler } from "@/core/outbox/dispatch";
import { createOutbox, UPLOAD_PROCEDURE, type OutboxFiles, type OutboxOptions } from "@/core/outbox/queue";

export const DATABASE_URL = process.env["DATABASE_URL"];
const SERVER_DIR = path.resolve(__dirname, "../../../server");
export const PASSWORD = "contraseña-larga-de-prueba-movil";
const IDENTITY: ClientIdentity = { version: "0.1.0", os: "android", build: "1" };
const DEVICE = { name: "Pixel de pruebas", platform: "ANDROID" as const, appVersion: "0.1.0", apiRevision: 17 };

if (!DATABASE_URL && process.env["CI"]) throw new Error("Las pruebas de integración de la aplicación necesitan DATABASE_URL");

export function memoryDriver(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  return {
    execSync: (sql) => db.exec(sql),
    runSync: (sql, params: SqlValue[] = []) => ({ changes: Number(db.prepare(sql).run(...params).changes) }),
    getAllSync: <Row>(sql: string, params: SqlValue[] = []) => db.prepare(sql).all(...params) as Row[],
    getFirstSync: <Row>(sql: string, params: SqlValue[] = []) => (db.prepare(sql).get(...params) as Row | undefined) ?? null,
    withTransactionSync: (task) => {
      db.exec("BEGIN");
      try {
        task();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const nodeRandom = (count: number) => new Uint8Array(randomBytes(count));
const nodeSha256 = async (ascii: string) => new Uint8Array(createHash("sha256").update(ascii, "ascii").digest());

/**
 * Una IP nueva por llamada de la «web» y por «móvil» (el servidor confía en `X-Forwarded-For`):
 * los límites de peticiones van por IP y se guardan en la base, que comparten todas las pruebas.
 */
const ipPrefix = `10.${1 + Math.floor(Math.random() * 250)}`;
let ipCounter = 0;
export const freshIp = () => {
  ipCounter += 1;
  return `${ipPrefix}.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}`;
};

/**
 * Un puerto del tramo de ESTE proceso de Jest: las suites corren en paralelo y, con un puerto al
 * azar entre todas, dos podían coincidir; la segunda usaba sin saberlo el servidor de la primera
 * y se quedaba sin él (`ECONNREFUSED`) cuando aquella terminaba.
 */
export const workerPort = () => 3300 + (Number(process.env["JEST_WORKER_ID"] ?? 1) % 64) * 100 + Math.floor(Math.random() * 100);

/**
 * El servidor compilado (`pnpm build`) en un puerto propio, migrado, con los datos de sistema y
 * con el registro abierto. `stop()` y otra vez `start()` lo reinician en el mismo puerto (y con
 * la misma carpeta de datos: los adjuntos siguen ahí). `extraEnv` se lee al arrancar (p. ej. el
 * OCR apuntando a un servidor HTTP falso de la prueba).
 */
export function realServer(label: string, extraEnv: Record<string, string> = {}) {
  const port = workerPort();
  const origin = `http://127.0.0.1:${port}`;
  let child: ChildProcess | null = null;
  let dataDir = "";
  let log = "";

  async function start(): Promise<void> {
    const main = path.join(SERVER_DIR, "dist/main.js");
    const cli = path.join(SERVER_DIR, "dist/cli.js");
    if (!existsSync(main) || !existsSync(cli)) throw new Error("Falta el servidor compilado: ejecuta `pnpm build` antes");
    if (!dataDir) dataDir = mkdtempSync(path.join(tmpdir(), `fogarr-mobile-${label}-`));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      DATABASE_URL: DATABASE_URL as string,
      FOGARR_URL: origin,
      FOGARR_SECRET: "int-movil-0123456789abcdef0123456789abcdef0123",
      FOGARR_INSTANCE_NAME: "Casa de pruebas (móvil)",
      FOGARR_LOG_LEVEL: "warn",
      FOGARR_INSECURE_COOKIES: "true",
      FOGARR_TRUST_PROXY: "true",
      FOGARR_REGISTRATION: "open",
      FOGARR_WORKER: "off",
      FOGARR_PUSH: "off",
      FOGARR_BACKUP_CRON: "off",
      FOGARR_DATA_DIR: dataDir,
      ...extraEnv,
    };
    const migrated = spawnSync(process.execPath, [cli, "migrate"], { env, encoding: "utf8" });
    if (migrated.status !== 0) throw new Error(`fogarr migrate ha fallado:\n${migrated.stdout}\n${migrated.stderr}`);
    // Datos de sistema (categorías de Gastos…): sin ellos, un alta sin categoría no es válida.
    const seeded = spawnSync(process.execPath, [cli, "seed"], { env, encoding: "utf8" });
    if (seeded.status !== 0) throw new Error(`fogarr seed ha fallado:\n${seeded.stdout}\n${seeded.stderr}`);
    child = spawn(process.execPath, [main], { env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (chunk: Buffer) => (log += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (log += chunk.toString()));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      // Si ha muerto (p. ej. puerto ocupado), quien responda en el puerto es otro servidor.
      if (child.exitCode !== null) break;
      try {
        if ((await fetch(`${origin}/api/v1/meta`)).ok) return;
      } catch {
        // Aún arrancando.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`El servidor no ha arrancado:\n${log}`);
  }

  /** Apaga el servidor; con `{ keepData: true }` conserva su carpeta para volver a arrancarlo. */
  async function stop(options: { keepData?: boolean } = {}): Promise<void> {
    const running = child;
    if (running && running.exitCode === null) {
      const exited = new Promise((resolve) => running.once("exit", resolve));
      running.kill("SIGTERM");
      await exited;
    }
    if (dataDir && !options.keepData) {
      rmSync(dataDir, { recursive: true, force: true });
      dataDir = "";
    }
  }

  /** Una petición de la «web» (con su cookie de sesión). */
  async function web(method: string, route: string, body?: unknown, cookie?: string): Promise<Response> {
    return fetch(`${origin}${route}`, {
      method,
      headers: {
        origin,
        "x-forwarded-for": freshIp(),
        "x-fogarr-client": "web/0.1.0",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function json<T>(response: Response, status: number): Promise<T> {
    if (response.status !== status) throw new Error(`esperaba ${status} y llegó ${response.status}: ${await response.text()}`);
    return (await response.json()) as T;
  }

  /** Cuenta nueva con su sesión web. */
  async function newWebUser(name: string): Promise<{ email: string; cookie: string }> {
    // Con un trozo aleatorio: las suites corren en procesos paralelos con su propio contador, y
    // dos con el mismo correo compartirían usuario (el registro responde igual si ya existe).
    const email = `${name.toLowerCase()}-${Date.now()}-${ipCounter}-${Math.random().toString(36).slice(2, 10)}@movil.test`;
    await json(await web("POST", "/api/v1/register", { name, email, password: PASSWORD }), 202);
    const signIn = await web("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });
    if (signIn.status !== 200) throw new Error(`no se pudo iniciar sesión: ${signIn.status}`);
    const cookie = signIn.headers
      .getSetCookie()
      .map((value) => value.split(";")[0] as string)
      .find((value) => /session_token|fogarr_session/.test(value));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return { email, cookie };
  }

  /**
   * Un «móvil» emparejado (flujo B, tecleando el código) con su propia IP. `network.online`
   * simula la cobertura: sin ella, cada petición del cliente con credencial falla como en el
   * móvil («Network request failed»); `network.loseNext` pierde la respuesta de las siguientes
   * N peticiones DESPUÉS de que el servidor las haya procesado.
   */
  async function pairedPhone(user: { cookie: string }) {
    const ip = freshIp();
    // Como en `connection.tsx`: el `fetch` real envuelto en `networkFetch`.
    const viaOwnIp = networkFetch((request: Request, init?: RequestInit) => {
      const outgoing = new Request(request, init);
      outgoing.headers.set("x-forwarded-for", ip);
      return fetch(outgoing);
    });
    const store = memoryCredentialStore();
    const publicClient = createPublicApiClient({ serverUrl: origin, identity: IDENTITY, locale: "es", fetch: viaOwnIp });
    const auth = createDeviceAuth({
      store,
      refresh: (refreshToken) => publicClient.core.devices.token({ grant: "refresh_token", refreshToken }),
      fetch: viaOwnIp,
      onRevoked: () => undefined,
      sleep: async () => {},
    });
    const pairing = createPairingFlow({
      random: nodeRandom,
      sha256: nodeSha256,
      redeem: async ({ serverUrl, code, codeVerifier, device }) => {
        const credentials = await publicClient.core.devices.token({ grant: "pairing_code", code, ...(codeVerifier ? { codeVerifier } : {}), device });
        await auth.adopt(credentials);
        return { serverUrl, credentials };
      },
    });
    const { code } = await json<{ code: string }>(await web("POST", "/api/v1/devices/pairings", {}, user.cookie), 201);
    const outcome = await pairing.redeemCode(origin, code, DEVICE);
    if (!outcome.ok) throw new Error(`no se pudo emparejar: ${outcome.reason}`);

    const network = { online: true, loseNext: 0, replayed: [] as Array<string | null> };
    const api: ApiClient = createDeviceApiClient({
      serverUrl: origin,
      identity: IDENTITY,
      locale: "es",
      auth: {
        fetch: async (request, init) => {
          if (!network.online) throw new TypeError("Network request failed");
          const response = await auth.fetch(request, init);
          network.replayed.push(response.headers.get("Idempotent-Replayed"));
          if (network.loseNext > 0) {
            network.loseNext -= 1;
            await response.arrayBuffer();
            throw new TypeError("Network request failed");
          }
          return response;
        },
      },
    });
    return { api, network, auth, ip };
  }

  /** La cola de escrituras de la aplicación (el mismo código) sobre un SQLite en memoria, enviando por `api`. */
  function phoneOutbox(api: ApiClient, options: Pick<OutboxOptions, "onSent"> = {}) {
    const local = createLocalDatabase(memoryDriver());
    const outbox = createOutbox({
      table: local.outbox,
      files: { adopt: async () => "", remove: async () => {}, prune: async () => {}, clear: async () => {} },
      random: nodeRandom,
      dispatch: createOutboxDispatcher({ client: api, purposes: {}, upload: async () => Promise.reject(new Error("sin subidas")) }),
      ...options,
    });
    return { local, outbox };
  }

  /**
   * La cola de la aplicación CON subidas reales: un «disco» en memoria para las copias
   * pendientes, la subida por `fetch` + `FormData` (en el móvil, la tarea nativa de
   * `expo-file-system`) con la cobertura del «móvil» (`network.online`) y los destinos dados.
   * `loseUploads`: cuántas subidas pierden la respuesta DESPUÉS de que el servidor la procese.
   */
  function phoneUploadOutbox(phone: Awaited<ReturnType<typeof pairedPhone>>, purposes: Readonly<Record<string, PurposeHandler>> = {}, options: Pick<OutboxOptions, "onSent"> = {}) {
    const local = createLocalDatabase(memoryDriver());
    const disk = new Map<string, Uint8Array>();
    const uploads: Array<{ status: number; replayed: boolean }> = [];
    const control = { loseUploads: 0 };
    const transport: UploadTransport = async (request) => {
      if (!phone.network.online) throw new UploadNetworkError();
      const bytes = disk.get(request.file.uri);
      if (!bytes) throw new LocalFileMissingError();
      const form = new FormData();
      for (const [name, value] of Object.entries(request.fields)) form.append(name, value);
      form.append("file", new Blob([new Uint8Array(bytes)], { type: request.file.mimeType }), request.file.name);
      let response: Response;
      try {
        response = await fetch(request.url, { method: "POST", headers: { ...request.headers, "x-forwarded-for": phone.ip }, body: form });
      } catch {
        throw new UploadNetworkError();
      }
      uploads.push({ status: response.status, replayed: response.headers.get("Idempotent-Replayed") === "true" });
      if (control.loseUploads > 0) {
        control.loseUploads -= 1;
        await response.arrayBuffer();
        throw new UploadNetworkError();
      }
      return response;
    };
    const files: OutboxFiles = {
      async adopt(sourceUri, name) {
        const uri = `mem://pending/${name}`;
        disk.set(uri, disk.get(sourceUri) as Uint8Array);
        return uri;
      },
      async remove(uri) {
        disk.delete(uri);
      },
      async prune(keep) {
        for (const uri of [...disk.keys()]) if (uri.startsWith("mem://pending/") && !keep.includes(uri)) disk.delete(uri);
      },
      async clear() {
        for (const uri of [...disk.keys()]) if (uri.startsWith("mem://pending/")) disk.delete(uri);
      },
    };
    const upload = async (file: UploadFile, householdId: string, idempotencyKey: string) =>
      (
        await uploadAttachment({
          serverUrl: origin,
          householdId,
          idempotencyKey,
          file,
          headers: { "X-Fogarr-Client": "mobile/0.1.0 (android; build 1; api 19)", "Accept-Language": "es" },
          transport,
          authorized: phone.auth.authorized,
        })
      ).attachment;
    const outbox = createOutbox({
      table: local.outbox,
      files,
      random: nodeRandom,
      dispatch: createOutboxDispatcher({ client: phone.api, purposes, upload: async (entry, file) => upload(file, entry.householdId, entry.idempotencyKey) }),
      ...options,
    });
    /** «Hace una foto» (bytes en la caché del disco simulado) y la encola con su destino. */
    async function enqueuePhoto(householdId: string, bytes: Uint8Array, extra: { purpose?: string; target?: Record<string, string | boolean | null> } = {}) {
      const source = `mem://cache/${Math.random().toString(36).slice(2)}`;
      disk.set(source, bytes);
      try {
        return await outbox.enqueue({
          householdId,
          procedure: UPLOAD_PROCEDURE,
          input: { householdId, ...(extra.target ? { target: extra.target } : {}) },
          attachment: { uri: source, mimeType: "image/png", name: "ticket.png", extension: "png" },
          ...(extra.purpose ? { purpose: extra.purpose } : {}),
        });
      } finally {
        disk.delete(source);
      }
    }
    return { local, outbox, disk, uploads, control, enqueuePhoto, upload };
  }

  return { origin, start, stop, web, json, newWebUser, pairedPhone, phoneOutbox, phoneUploadOutbox };
}
