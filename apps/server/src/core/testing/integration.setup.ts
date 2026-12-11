// Preparación global de las pruebas de integración: deja la base de datos de DATABASE_URL
// con todas las migraciones aplicadas (lo mismo que `fogarr migrate`). Sin DATABASE_URL no
// hace nada: las pruebas se saltan solas (`integrationDatabaseAvailable`).
import { loadInstalledMigrations } from "../../../scripts/migrate/files";
import { runMigrations } from "../../../scripts/migrate/runner";

export default async function setup(): Promise<void> {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) return;
  await runMigrations({ connectionString, migrations: loadInstalledMigrations(), serverVersion: "test", log: () => {} });
}
