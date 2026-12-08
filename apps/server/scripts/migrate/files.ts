// Migraciones en disco (docs/arquitectura/04-convenciones.md, apartado 5): SQL plano, una
// carpeta por propietario (`migrations/<ownerId>/NNNN_<descripcion>.sql`). Este fichero solo
// LEE y valida ficheros; quien los aplica es `runner.ts`.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MODULE_IDS } from "@fogarr/core/kernel";

/** Propietario del núcleo. Sus migraciones se aplican siempre antes que las de los módulos. */
export const CORE_OWNER = "core";

/** Propietarios admitidos: el núcleo y los módulos registrados. */
export const MIGRATION_OWNERS: readonly string[] = [CORE_OWNER, ...MODULE_IDS];

/**
 * Marcador de primera línea para migraciones que NO pueden ir dentro de una transacción
 * (`CREATE INDEX CONCURRENTLY`, `ALTER TYPE … ADD VALUE` usado en la misma migración…).
 * Sus sentencias se separan con `STATEMENT_SEPARATOR` y se ejecutan una a una, cada una en
 * su propia transacción implícita; deben ser idempotentes (`IF NOT EXISTS`), porque un fallo
 * a medias no se puede deshacer.
 */
export const NO_TRANSACTION_MARKER = "-- fogarr:no-transaction";
export const STATEMENT_SEPARATOR = "-- fogarr:statement";

const FILE_PATTERN = /^(\d{4})_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/;

export interface MigrationFile {
  owner: string;
  /** Nombre sin extensión: `0001_init`. */
  name: string;
  /** `<owner>/<name>`: identificador en los registros y en el plan de arranque. */
  id: string;
  sql: string;
  /** sha256 del contenido (con los finales de línea normalizados a LF). */
  checksum: string;
  transactional: boolean;
  /** Sentencias que se ejecutan por separado: una sola si es transaccional. */
  statements: string[];
}

export class MigrationFileError extends Error {}

export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

/** Construye la migración a partir de su contenido. Pura: la usan las pruebas. */
export function parseMigration(owner: string, fileName: string, content: string): MigrationFile {
  const id = `${owner}/${fileName.replace(/\.sql$/, "")}`;
  if (!MIGRATION_OWNERS.includes(owner)) {
    throw new MigrationFileError(`${id}: «${owner}» no es el núcleo ni un módulo registrado`);
  }
  if (!FILE_PATTERN.test(fileName)) {
    throw new MigrationFileError(`${id}: el nombre debe ser NNNN_<descripcion_snake>.sql`);
  }
  const sql = content.replace(/\r\n/g, "\n");
  if (sql.trim() === "") throw new MigrationFileError(`${id}: la migración está vacía`);
  const transactional = sql.split("\n", 1)[0]?.trim() !== NO_TRANSACTION_MARKER;
  if (transactional && sql.includes(STATEMENT_SEPARATOR)) {
    throw new MigrationFileError(`${id}: «${STATEMENT_SEPARATOR}» solo vale con «${NO_TRANSACTION_MARKER}» en la primera línea`);
  }
  // El ejecutor abre y cierra la transacción: una migración que lo haga por su cuenta
  // confirmaría a medias y dejaría el registro fuera de la transacción.
  if (/^\s*(BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|END)\s*;/im.test(sql)) {
    throw new MigrationFileError(`${id}: las migraciones no controlan la transacción (sin BEGIN, COMMIT ni ROLLBACK)`);
  }
  const statements = transactional
    ? [sql]
    : sql
        .split(STATEMENT_SEPARATOR)
        .map((statement) => statement.trim())
        .filter((statement) => statement.replace(/^--.*$/gm, "").trim() !== "");
  return { owner, name: fileName.replace(/\.sql$/, ""), id, sql, checksum: checksumOf(sql), transactional, statements };
}

/** Orden de aplicación: primero el núcleo, luego los demás propietarios; dentro de cada uno, por nombre. */
export function sortMigrations(migrations: readonly MigrationFile[]): MigrationFile[] {
  const rank = (owner: string) => (owner === CORE_OWNER ? `0${owner}` : `1${owner}`);
  return [...migrations].sort((a, b) =>
    a.owner === b.owner ? a.name.localeCompare(b.name, "en") : rank(a.owner).localeCompare(rank(b.owner), "en"),
  );
}

/** Lee y valida todas las migraciones de una carpeta `migrations/`. */
export function loadMigrations(directory: string): MigrationFile[] {
  const migrations: MigrationFile[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory()) {
      throw new MigrationFileError(`${entry.name}: las migraciones van en una carpeta por propietario (migrations/<ownerId>/)`);
    }
    const numbers = new Set<string>();
    for (const file of readdirSync(join(directory, entry.name)).sort()) {
      if (file.startsWith(".")) continue;
      const migration = parseMigration(entry.name, file, readFileSync(join(directory, entry.name, file), "utf8"));
      const number = file.slice(0, 4);
      if (numbers.has(number)) throw new MigrationFileError(`${migration.id}: número de migración repetido en «${entry.name}»`);
      numbers.add(number);
      migrations.push(migration);
    }
  }
  return sortMigrations(migrations);
}

/**
 * Carpeta de migraciones. Este código se ejecuta desde tres sitios: el fuente
 * (`apps/server/scripts/migrate`), el paquete compilado (`apps/server/dist/`) y la imagen
 * (`/app/dist/`, con `/app/migrations`): se busca hacia arriba desde el fichero.
 */
export function findMigrationsDir(from: string = import.meta.dirname): string | null {
  let current = from;
  for (let depth = 0; depth < 5; depth += 1) {
    const candidate = join(current, "migrations");
    if (existsSync(join(candidate, CORE_OWNER))) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** Migraciones de la instalación; falla si no se encuentra la carpeta. */
export function loadInstalledMigrations(): MigrationFile[] {
  const directory = findMigrationsDir();
  if (!directory) throw new MigrationFileError("no se encuentra la carpeta migrations/ junto al servidor");
  return loadMigrations(directory);
}
