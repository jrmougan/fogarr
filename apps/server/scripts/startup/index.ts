// Órdenes de arranque del contenedor (docker/entrypoint.sh; 03-tenancy-y-seguridad.md, 8.4):
//   fogarr db-wait        (2) espera a que PostgreSQL acepte conexiones
//   fogarr pre-migrate    (3) aborta si la BD es de una versión más nueva · (4) volcado previo
//   fogarr post-migrate   guarda la versión del servidor que ha migrado la BD
// Entre `pre-migrate` y `post-migrate` va `fogarr migrate` (`scripts/migrate`).
// Usan `pg` directamente: tienen que funcionar ANTES de que exista el esquema.
import { Client } from "pg";
import { BACKUP_FORMAT, backupDirectoryOf, backupFileName, dumpDatabase, PRE_MIGRATE_KEEP, rotateBackups } from "@/core/backup";
import { getDatabaseUrl, SERVER_VERSION } from "@/core/config";
import { loadInstalledMigrations, readAppliedMigrations } from "../migrate";
import { planStartup, SERVER_VERSION_SETTING } from "./plan";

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
  "[fogarr]   - Con datos que conservar: vuelve a poner la contraseña anterior en .env, o cámbiala en",
  "[fogarr]     PostgreSQL:  docker compose exec db psql -U fogarr -c \"ALTER USER fogarr PASSWORD '<nueva>'\"",
  "[fogarr]     y después:   docker compose up -d",
  "[fogarr]   - SOLO en una instalación nueva, sin nada que perder:  docker compose down -v && docker compose up -d",
  "[fogarr]     ATENCIÓN: `down -v` BORRA PARA SIEMPRE todos los datos (base de datos, adjuntos y copias)",
].join("\n");

const DATABASE_HELP =
  "[fogarr] Revisa el usuario y el nombre de la base de datos en DATABASE_URL (postgresql://usuario:contraseña@host:5432/bd): " +
  "los dos tienen que existir ya en PostgreSQL. Con el docker-compose.yml de fogarr no hay que tocarlos.";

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
        console.error(/password authentication failed/.test(reason) ? PASSWORD_HELP : DATABASE_HELP);
        return 1;
      }
      log(`PostgreSQL aún no está listo (${attempt}/${attempts}): ${reason}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  console.error(
    "[fogarr] PostgreSQL no responde. Mira si está arrancado (docker compose ps) y qué dice (docker compose logs db). " +
      "Si usas tu propio PostgreSQL, comprueba el host y el puerto de DATABASE_URL.",
  );
  return 1;
}

async function readState(client: Client) {
  const exists = async (table: string) =>
    (await client.query("SELECT to_regclass($1) AS oid", [`public."${table}"`])).rows[0]?.oid !== null;

  const applied = await readAppliedMigrations(client);
  const appliedMigrations = applied ? applied.map((row) => `${row.owner}/${row.name}`) : null;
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
  // Sin migraciones a la vista no se puede saber si hay algo pendiente: mejor fallar
  // (`loadInstalledMigrations` lanza) que migrar sin volcado previo.
  return loadInstalledMigrations().map((migration) => migration.id);
}

export async function preMigrateCommand(env: Record<string, string | undefined> = process.env): Promise<number> {
  const state = await withClient(readState);
  const plan = planStartup({ imageVersion: SERVER_VERSION, migrationsOnDisk: migrationsOnDisk(), ...state });
  if (plan.action === "abort") {
    console.error(
      `[fogarr] La base de datos fue migrada por fogarr ${plan.storedVersion} y esta imagen es la ${SERVER_VERSION}. ` +
        `No se puede volver a una versión anterior sobre los mismos datos: usa la imagen ${plan.storedVersion} o una más nueva (FOGARR_IMAGE), ` +
        "o restaura con `fogarr restore` una copia anterior a la actualización.",
    );
    return 1;
  }
  if (!plan.backup) {
    log(plan.pending.length > 0 ? `Migraciones pendientes: ${plan.pending.length} (base de datos nueva, sin volcado previo)` : "Esquema al día");
    return 0;
  }
  const directory = backupDirectoryOf(env["FOGARR_DATA_DIR"] ?? "/data");
  log(`Migraciones pendientes: ${plan.pending.join(", ")}. Volcado previo…`);
  try {
    const now = new Date();
    // El nombre lleva la versión que deja de estar (la que migró la base de datos), que es la
    // que hay que volver a instalar para usar esta copia.
    const previousVersion = state.storedVersion ?? SERVER_VERSION;
    const dump = await dumpDatabase({
      directory,
      fileName: backupFileName("pre-migrate", previousVersion, now),
      header: { format: BACKUP_FORMAT, kind: "pre-migrate", version: previousVersion, createdAt: now.toISOString(), migrations: state.appliedMigrations ?? [] },
      databaseUrl: databaseUrl(),
    });
    log(`Volcado previo guardado en ${dump.path}`);
    // Solo después de un volcado correcto se borran los antiguos: quedan los 3 últimos.
    const rotated = await rotateBackups(directory, "pre-migrate", PRE_MIGRATE_KEEP);
    if (rotated.length > 0) log(`Volcados previos antiguos borrados: ${rotated.join(", ")}`);
    return 0;
  } catch (error) {
    console.error(
      `[fogarr] No se pudo hacer el volcado previo a la migración (${error instanceof Error ? error.message : error}). ` +
        `No se migra sin copia y no se ha cambiado nada. Comprueba el espacio libre y los permisos de ${directory} y repite: docker compose up -d`,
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
