// Ejecutor de migraciones de fogarr (`fogarr migrate`): SQL plano sobre `pg`, sin ORM ni CLI
// de terceros (docs/decisiones/0005-capa-de-datos-kysely.md).
//
// Garantías:
//   - Bloqueo consultivo de sesión: dos réplicas que arrancan a la vez migran de una en una.
//   - Registro por (propietario, nombre, sha256) en `core_schema_migration`.
//   - Una transacción por migración: el SQL y su fila de registro se confirman juntos; si
//     la migración falla no queda rastro de ella.
//   - Una migración ya aplicada cuyo fichero ha cambiado, o que ya no está, ABORTA antes de
//     tocar nada (regla 3 de 04-convenciones.md, apartado 5).
//   - Las sentencias que no admiten transacción llevan un marcador (`files.ts`).
//
// Recibe la URL de conexión por parámetro: si algún día se separa el rol que migra
// (propietario del esquema) del rol de la aplicación (p. ej. para RLS), basta con pasarle
// otra URL.
import { Client } from "pg";
import type { MigrationFile } from "./files";

/** Tabla de registro. La crea el propio ejecutor: no puede depender de una migración. */
export const MIGRATIONS_TABLE = "core_schema_migration";

/** Clave del bloqueo consultivo: «fogarr» en ASCII (0x666f67617272). */
export const ADVISORY_LOCK_KEY = "112568767414898";

const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" (
  "owner" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "checksum" TEXT NOT NULL,
  "appliedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "executionMs" INTEGER NOT NULL,
  "serverVersion" TEXT NOT NULL,
  CONSTRAINT "${MIGRATIONS_TABLE}_pkey" PRIMARY KEY ("owner", "name")
)`;

export interface AppliedMigration {
  owner: string;
  name: string;
  checksum: string;
}

export type MigrationErrorCode =
  /** El fichero de una migración ya aplicada ha cambiado. */
  | "checksum_mismatch"
  /** La base de datos tiene aplicada una migración que esta instalación no conoce. */
  | "unknown_applied"
  /** Hay una migración pendiente anterior a otra ya aplicada del mismo propietario. */
  | "out_of_order"
  /** El SQL de una migración ha fallado. */
  | "failed";

export class MigrationError extends Error {
  constructor(
    readonly code: MigrationErrorCode,
    readonly migrationId: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Decide qué migraciones faltan y comprueba que el historial aplicado cuadra con el disco.
 * Pura. Lanza `MigrationError` sin haber tocado la base de datos.
 */
export function planMigrations(files: readonly MigrationFile[], applied: readonly AppliedMigration[]): MigrationFile[] {
  const onDisk = new Map(files.map((file) => [file.id, file]));
  const lastApplied = new Map<string, string>();
  for (const row of applied) {
    const id = `${row.owner}/${row.name}`;
    const file = onDisk.get(id);
    if (!file) {
      throw new MigrationError(
        "unknown_applied",
        id,
        `La base de datos tiene aplicada la migración ${id}, que esta versión de fogarr no conoce. ` +
          "¿Es una imagen anterior a la que migró la base de datos?",
      );
    }
    if (file.checksum !== row.checksum) {
      throw new MigrationError(
        "checksum_mismatch",
        id,
        `La migración ${id} ya está aplicada y su fichero ha cambiado (sha256 ${row.checksum.slice(0, 12)}… → ${file.checksum.slice(0, 12)}…). ` +
          "Una migración publicada no se edita: el cambio va en una migración nueva.",
      );
    }
    if ((lastApplied.get(row.owner) ?? "") < row.name) lastApplied.set(row.owner, row.name);
  }
  const done = new Set(applied.map((row) => `${row.owner}/${row.name}`));
  const pending = files.filter((file) => !done.has(file.id));
  for (const file of pending) {
    const last = lastApplied.get(file.owner);
    if (last !== undefined && file.name < last) {
      throw new MigrationError(
        "out_of_order",
        file.id,
        `La migración ${file.id} es anterior a ${file.owner}/${last}, que ya está aplicada. Renómbrala con el siguiente número.`,
      );
    }
  }
  return pending;
}

type Queryable = Pick<Client, "query">;

async function tableExists(client: Queryable): Promise<boolean> {
  const result = await client.query<{ oid: string | null }>("SELECT to_regclass($1) AS oid", [`public."${MIGRATIONS_TABLE}"`]);
  return result.rows[0]?.oid != null;
}

/** Migraciones aplicadas, o `null` si la base de datos nunca se ha migrado. Solo lee. */
export async function readAppliedMigrations(client: Queryable): Promise<AppliedMigration[] | null> {
  if (!(await tableExists(client))) return null;
  const result = await client.query<AppliedMigration>(
    `SELECT "owner", "name", "checksum" FROM "${MIGRATIONS_TABLE}" ORDER BY "appliedAt", "owner", "name"`,
  );
  return result.rows;
}

/** Línea del fichero en la que PostgreSQL sitúa el error (si lo indica). */
function lineOf(sql: string, position: unknown): string {
  const offset = Number(position);
  if (!Number.isInteger(offset) || offset < 1) return "";
  return `, línea ${sql.slice(0, offset - 1).split("\n").length}`;
}

async function applyMigration(client: Client, file: MigrationFile, serverVersion: string): Promise<void> {
  const started = performance.now();
  const record = async () =>
    client.query(
      `INSERT INTO "${MIGRATIONS_TABLE}" ("owner", "name", "checksum", "executionMs", "serverVersion") VALUES ($1, $2, $3, $4, $5)`,
      [file.owner, file.name, file.checksum, Math.round(performance.now() - started), serverVersion],
    );
  let statement = file.sql;
  try {
    if (file.transactional) {
      await client.query("BEGIN");
      await client.query(file.sql);
      await record();
      await client.query("COMMIT");
    } else {
      for (statement of file.statements) await client.query(statement);
      await record();
    }
  } catch (error) {
    if (file.transactional) await client.query("ROLLBACK").catch(() => undefined);
    const reason = error instanceof Error ? error.message : String(error);
    const where = lineOf(statement, (error as { position?: unknown }).position);
    throw new MigrationError(
      "failed",
      file.id,
      file.transactional
        ? `La migración ${file.id} ha fallado (${reason}${where}). Se ha deshecho entera; no se ha aplicado nada de ella.`
        : `La migración ${file.id} (sin transacción) ha fallado (${reason}${where}). Puede haber quedado aplicada A MEDIAS: ` +
            "sus sentencias son idempotentes y se repetirá completa en el próximo intento.",
    );
  }
}

export interface MigrateOptions {
  connectionString: string;
  migrations: readonly MigrationFile[];
  /** Versión del servidor que migra: queda en el registro. */
  serverVersion: string;
  log?: (message: string) => void;
}

export interface MigrateResult {
  /** Identificadores de las migraciones aplicadas en esta ejecución, en orden. */
  applied: string[];
  /** Migraciones que ya estaban aplicadas. */
  upToDate: number;
}

/**
 * Aplica las migraciones pendientes, una sola vez y de una en una. Si una falla, las
 * anteriores de esta ejecución quedan aplicadas (cada una se confirmó con su registro) y
 * se lanza `MigrationError`: no se reintenta sola.
 */
export async function runMigrations(options: MigrateOptions): Promise<MigrateResult> {
  const log = options.log ?? (() => undefined);
  const client = new Client({ connectionString: options.connectionString, connectionTimeoutMillis: 5000 });
  await client.connect();
  try {
    // Bloqueo de SESIÓN (no de transacción): cubre toda la ejecución y se libera solo si el
    // proceso muere, porque la conexión se cierra.
    await client.query("SELECT pg_advisory_lock($1::bigint)", [ADVISORY_LOCK_KEY]);
    try {
      await client.query(CREATE_TABLE_SQL);
      const applied = (await readAppliedMigrations(client)) ?? [];
      const pending = planMigrations(options.migrations, applied);
      for (const file of pending) {
        log(`Aplicando ${file.id}${file.transactional ? "" : " (sin transacción)"}…`);
        await applyMigration(client, file, options.serverVersion);
      }
      return { applied: pending.map((file) => file.id), upToDate: applied.length };
    } finally {
      await client.query("SELECT pg_advisory_unlock($1::bigint)", [ADVISORY_LOCK_KEY]).catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}
