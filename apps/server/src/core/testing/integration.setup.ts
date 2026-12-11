// Preparación global de las pruebas de integración: deja la base de datos de DATABASE_URL
// con todas las migraciones aplicadas (lo mismo que `fogarr migrate`). Sin DATABASE_URL no
// hace nada: las pruebas se saltan solas (`integrationDatabaseAvailable`). También le quita
// la espera del volcado a disco en cada confirmación (`skipCommitFlush`).
import { loadInstalledMigrations } from "../../../scripts/migrate/files";
import { runMigrations } from "../../../scripts/migrate/runner";
import { skipCommitFlush } from "./integration";

export default async function setup(): Promise<void> {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) return;
  await skipCommitFlush(connectionString);
  await runMigrations({ connectionString, migrations: loadInstalledMigrations(), serverVersion: "test", log: () => {} });
}
