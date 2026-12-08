// `fogarr migrate`: aplica las migraciones pendientes · `fogarr migrate status`: las lista.
// Lo usan el arranque del contenedor (docker/entrypoint.sh, paso 5) y `pnpm db:migrate`.
import { Client } from "pg";
import { getDatabaseUrl, SERVER_VERSION } from "@/core/config";
import { loadInstalledMigrations, MigrationFileError } from "./files";
import { MigrationError, planMigrations, readAppliedMigrations, runMigrations } from "./runner";

export { findMigrationsDir, loadInstalledMigrations, loadMigrations, type MigrationFile } from "./files";
export { MIGRATIONS_TABLE, MigrationError, readAppliedMigrations, runMigrations } from "./runner";

const USAGE = `Uso: fogarr migrate [status]

  (sin argumentos)   Aplica las migraciones pendientes, cada una en su transacción
  status             Lista las migraciones aplicadas y las pendientes, sin cambiar nada`;

function log(message: string) {
  console.log(`[fogarr] ${message}`);
}

function databaseUrl(): string {
  const url = getDatabaseUrl();
  if (!url) throw new Error("DATABASE_URL (o DATABASE_URL_FILE) no está definida");
  return url;
}

async function status(): Promise<number> {
  const migrations = loadInstalledMigrations();
  const client = new Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    const applied = (await readAppliedMigrations(client)) ?? [];
    const pending = new Set(planMigrations(migrations, applied).map((file) => file.id));
    for (const file of migrations) console.log(`${pending.has(file.id) ? "pendiente" : "aplicada "}  ${file.id}`);
    log(`${migrations.length - pending.size} aplicadas, ${pending.size} pendientes`);
    return 0;
  } finally {
    await client.end();
  }
}

export async function migrateCommand(argv: string[]): Promise<number> {
  const [subcommand] = argv;
  if (subcommand === "--help" || subcommand === "-h") {
    console.log(USAGE);
    return 0;
  }
  if (subcommand !== undefined && subcommand !== "status") {
    console.error(`migrate: argumento desconocido «${subcommand}»\n\n${USAGE}`);
    return 3;
  }
  try {
    if (subcommand === "status") return await status();
    const result = await runMigrations({
      connectionString: databaseUrl(),
      migrations: loadInstalledMigrations(),
      serverVersion: SERVER_VERSION,
      log,
    });
    log(
      result.applied.length > 0
        ? `Migraciones aplicadas: ${result.applied.length} (${result.applied.join(", ")})`
        : `Esquema al día (${result.upToDate} migraciones)`,
    );
    return 0;
  } catch (error) {
    if (error instanceof MigrationError || error instanceof MigrationFileError) {
      console.error(`[fogarr] ${error.message}`);
      return 1;
    }
    throw error;
  }
}
