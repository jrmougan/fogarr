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
import { createDeviceAuth } from "@/core/auth/device-auth";
import { createPairingFlow } from "@/core/auth/pairing";
import { memoryCredentialStore } from "@/core/auth/stored-credentials";
import { createLocalDatabase } from "@/core/db/database";
import type { SqlDriver, SqlValue } from "@/core/db/driver";
import { createOutboxDispatcher } from "@/core/outbox/dispatch";
import { createOutbox, type OutboxOptions } from "@/core/outbox/queue";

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
 * El servidor compilado (`pnpm build`) en un puerto propio, migrado, con los datos de sistema y
 * con el registro abierto. `stop()` y otra vez `start()` lo reinician en el mismo puerto.
 */
export function realServer(label: string) {
  const port = 3300 + Math.floor(Math.random() * 600);
  const origin = `http://127.0.0.1:${port}`;
  let child: ChildProcess | null = null;
  let dataDir = "";
  let log = "";

  async function start(): Promise<void> {
    const main = path.join(SERVER_DIR, "dist/main.js");
    const cli = path.join(SERVER_DIR, "dist/cli.js");
    if (!existsSync(main) || !existsSync(cli)) throw new Error("Falta el servidor compilado: ejecuta `pnpm build` antes");
    dataDir = mkdtempSync(path.join(tmpdir(), `fogarr-mobile-${label}-`));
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
      try {
        if ((await fetch(`${origin}/api/v1/meta`)).ok) return;
      } catch {
        // Aún arrancando.
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error(`El servidor no ha arrancado:\n${log}`);
  }

  async function stop(): Promise<void> {
    const running = child;
    if (running && running.exitCode === null) {
      const exited = new Promise((resolve) => running.once("exit", resolve));
      running.kill("SIGTERM");
      await exited;
    }
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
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
    const email = `${name.toLowerCase()}-${Date.now()}-${ipCounter}@movil.test`;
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
    return { api, network };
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

  return { origin, start, stop, web, json, newWebUser, pairedPhone, phoneOutbox };
}
