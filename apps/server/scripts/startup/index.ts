// Órdenes de arranque del contenedor (docker/entrypoint.sh; 03-tenancy-y-seguridad.md, 8.4):
//   fogarr db-wait        (2) espera a que PostgreSQL acepte conexiones
//   fogarr pre-migrate    (3) aborta si la BD es de una versión más nueva · (4) volcado previo
//   fogarr post-migrate   guarda la versión del servidor que ha migrado la BD
// Usan `pg` directamente (no Prisma): tienen que funcionar ANTES de que exista el esquema.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { Client } from "pg";
import { getDatabaseUrl, SERVER_VERSION } from "@/core/config";
import { backupFileName, planStartup, SERVER_VERSION_SETTING } from "./plan";

/**
 * Carpeta de migraciones. Este código se ejecuta desde tres sitios distintos: el fuente
 * (`apps/server/scripts/startup`), el paquete compilado (`apps/server/dist/cli.js`) y la
 * imagen (`/app/dist/cli.js`, con `/app/prisma`): se busca hacia arriba desde el fichero.
 */
export function findMigrationsDir(from: string = import.meta.dirname): string | null {
  let current = from;
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = join(current, "prisma/migrations");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function log(message: string) {
  console.log(`[fogarr] ${message}`);
}

function databaseUrl(): string {
  const url = getDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL (o DATABASE_URL_FILE) no está definida");
  return url;
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * Caso típico de primera instalación: PostgreSQL fija la contraseña SOLO al crear el
 * volumen. Cambiar después `POSTGRES_PASSWORD` en `.env` no cambia la de la base de datos.
 */
export const PASSWORD_HELP = [
  "[fogarr] La contraseña de DATABASE_URL no es la del usuario de la base de datos.",
  "[fogarr] PostgreSQL solo usa POSTGRES_PASSWORD la primera vez que crea su volumen: si la has",
  "[fogarr] cambiado en .env después de un primer arranque, el volumen conserva la anterior.",
  "[fogarr]   - Instalación nueva, sin datos:  docker compose down -v && docker compose up -d",
  "[fogarr]     (borra los volúmenes, también la base de datos)",
  "[fogarr]   - Con datos que conservar: vuelve a poner la contraseña anterior en .env, o cámbiala en",
  "[fogarr]     PostgreSQL:  docker compose exec db psql -U fogarr -c \"ALTER USER fogarr PASSWORD '<nueva>'\"",
].join("\n");

/** Espera a PostgreSQL. Separado de la migración: una migración rota NO se reintenta. */
export async function dbWaitCommand(attempts = 30, delayMs = 2000): Promise<number> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await withClient((client) => client.query("SELECT 1"));
      return 0;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // Una contraseña o una base de datos incorrectas no se arreglan esperando.
      if (/password authentication failed|database ".*" does not exist|role ".*" does not exist/.test(reason)) {
        console.error(`[fogarr] PostgreSQL rechaza la conexión: ${reason}`);
        if (/password authentication failed/.test(reason)) console.error(PASSWORD_HELP);
        return 1;
      }
      log(`PostgreSQL aún no está listo (${attempt}/${attempts}): ${reason}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  console.error("[fogarr] PostgreSQL no responde. ¿Está arrancado? ¿DATABASE_URL es correcta?");
  return 1;
}

async function readState(client: Client) {
  const exists = async (table: string) =>
    (await client.query("SELECT to_regclass($1) AS oid", [`public."${table}"`])).rows[0]?.oid !== null;

  let appliedMigrations: string[] | null = null;
  if (await exists("_prisma_migrations")) {
    const result = await client.query<{ migration_name: string }>(
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    );
    appliedMigrations = result.rows.map((row) => row.migration_name);
  }
  let storedVersion: string | null = null;
  if (await exists("core_instance_setting")) {
    const result = await client.query<{ value: unknown }>(
      'SELECT "value" FROM "core_instance_setting" WHERE "key" = $1',
      [SERVER_VERSION_SETTING],
    );
    const value = result.rows[0]?.value;
    storedVersion = typeof value === "string" ? value : null;
  }
  return { appliedMigrations, storedVersion };
}

function migrationsOnDisk(): string[] {
  const directory = findMigrationsDir();
  // Sin migraciones a la vista no se puede saber si hay algo pendiente: mejor fallar que
  // migrar sin volcado previo.
  if (!directory) throw new Error("no se encuentra la carpeta prisma/migrations junto al servidor");
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Variables de libpq (`PGHOST`, `PGPASSWORD`…) equivalentes a una URL `postgresql://`. */
export function libpqEnv(url: string): Record<string, string> {
  const parsed = new URL(url);
  const env: Record<string, string> = {
    PGHOST: parsed.hostname,
    PGDATABASE: decodeURIComponent(parsed.pathname.replace(/^\//, "")),
  };
  if (parsed.port) env["PGPORT"] = parsed.port;
  if (parsed.username) env["PGUSER"] = decodeURIComponent(parsed.username);
  if (parsed.password) env["PGPASSWORD"] = decodeURIComponent(parsed.password);
  const sslmode = parsed.searchParams.get("sslmode");
  if (sslmode) env["PGSSLMODE"] = sslmode;
  return env;
}

/** Volcado SQL comprimido con `pg_dump` (incluido en la imagen). Devuelve la ruta. */
async function dumpDatabase(directory: string, fileName: string): Promise<string> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = join(directory, fileName);
  // La conexión va por variables de entorno de libpq, nunca en los argumentos: la
  // contraseña no debe verse en `ps` ni en un mensaje de error.
  const child = spawn("pg_dump", ["--no-owner", "--no-privileges"], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ...libpqEnv(databaseUrl()) },
  });
  const finished = new Promise<void>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) =>
      reject(new Error(error.code === "ENOENT" ? "no se encuentra pg_dump en esta imagen" : error.message)),
    );
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump terminó con código ${code}`))));
  });
  const output = createWriteStream(target, { mode: 0o600 });
  const closed = new Promise<void>((resolve) => output.once("close", () => resolve()));
  try {
    await Promise.all([pipeline(child.stdout, createGzip(), output), finished]);
  } catch (error) {
    // Un volcado a medias no debe confundirse con una copia válida.
    output.destroy();
    await closed;
    rmSync(target, { force: true });
    throw error;
  }
  return target;
}

export async function preMigrateCommand(env: Record<string, string | undefined> = process.env): Promise<number> {
  const state = await withClient(readState);
  const plan = planStartup({ imageVersion: SERVER_VERSION, migrationsOnDisk: migrationsOnDisk(), ...state });
  if (plan.action === "abort") {
    console.error(
      `[fogarr] La base de datos fue migrada por fogarr ${plan.storedVersion} y esta imagen es la ${SERVER_VERSION}. ` +
        "No se puede volver a una versión anterior sobre los mismos datos: usa una imagen igual o más nueva, " +
        "o restaura una copia anterior a la actualización.",
    );
    return 1;
  }
  if (!plan.backup) {
    log(plan.pending.length > 0 ? `Migraciones pendientes: ${plan.pending.length} (base de datos nueva, sin volcado previo)` : "Esquema al día");
    return 0;
  }
  const directory = join(env["FOGARR_DATA_DIR"] ?? "/data", "backups");
  log(`Migraciones pendientes: ${plan.pending.join(", ")}. Volcado previo…`);
  try {
    const path = await dumpDatabase(directory, backupFileName(SERVER_VERSION, new Date()));
    log(`Volcado previo guardado en ${path}`);
    return 0;
  } catch (error) {
    console.error(
      `[fogarr] No se pudo hacer el volcado previo a la migración (${error instanceof Error ? error.message : error}). ` +
        "No se migra sin copia. Comprueba el espacio y los permisos de /data/backups.",
    );
    return 1;
  }
}

export async function postMigrateCommand(): Promise<number> {
  await withClient((client) =>
    client.query(
      `INSERT INTO "core_instance_setting" ("key", "value", "isEncrypted", "updatedAt")
       VALUES ($1, to_jsonb($2::text), false, now())
       ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updatedAt" = now()`,
      [SERVER_VERSION_SETTING, SERVER_VERSION],
    ),
  );
  return 0;
}
