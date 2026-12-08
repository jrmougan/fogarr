import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { getDatabaseUrl } from "@/core/config";
import { logger } from "@/core/kernel";
import type { DB } from "./schema";
import { pgTypes } from "./pg-types";

/** Kysely SIN acotar sobre todas las tablas. */
export type RootDb = Kysely<DB>;

export interface DatabaseHandle {
  /** El `Pool` de `pg`. Es el que recibirá Better Auth (su adaptador de Kysely) cuando exista. */
  pool: pg.Pool;
  db: RootDb;
}

/**
 * Crea un `Pool` y su Kysely para una URL concreta. Lo usan `getRootDb()` y las pruebas de
 * integración que necesitan una base de datos propia. Quien lo llama lo cierra (`db.destroy()`).
 */
export function createDatabase(connectionString: string): DatabaseHandle {
  const pool = new pg.Pool({ connectionString, types: pgTypes });
  // Sin este manejador, un error en una conexión OCIOSA (PostgreSQL reiniciado) tumbaría el
  // proceso. El pool descarta la conexión y abre otra en la siguiente consulta.
  pool.on("error", (error) => logger.warn({ err: error.message }, "conexión ociosa de PostgreSQL descartada"));
  return { pool, db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }) };
}

// Un pool por proceso.
const KEY = Symbol.for("fogarr.db");
type GlobalWithDb = typeof globalThis & { [KEY]?: DatabaseHandle };

function handle(): DatabaseHandle {
  const holder = globalThis as GlobalWithDb;
  if (!holder[KEY]) {
    const connectionString = getDatabaseUrl();
    if (!connectionString) throw new Error("DATABASE_URL (o DATABASE_URL_FILE) no está definida");
    holder[KEY] = createDatabase(connectionString);
  }
  return holder[KEY];
}

/**
 * Kysely SIN acotar. Solo puede importarse desde `apps/server/src/core/**` y
 * `apps/server/scripts/**` (regla de dependency-cruiser); los módulos usan `ctx.db`.
 *
 * Se crea de forma perezosa: importar este fichero no abre conexiones ni exige
 * `DATABASE_URL`, de modo que las pruebas unitarias no dependen de la BD.
 */
export function getRootDb(): RootDb {
  return handle().db;
}

/** El `Pool` compartido del proceso (mismas restricciones de importación que `getRootDb`). */
export function getPool(): pg.Pool {
  return handle().pool;
}

/** Comprobación barata de conexión para `GET /api/health`. */
export async function pingDb(): Promise<boolean> {
  try {
    await sql`select 1`.execute(getRootDb());
    return true;
  } catch {
    return false;
  }
}

/** Cierra las conexiones si el pool llegó a crearse (parada ordenada del proceso). */
export async function disconnectRootDb(): Promise<void> {
  const holder = globalThis as GlobalWithDb;
  const current = holder[KEY];
  if (!current) return;
  delete holder[KEY];
  await current.db.destroy();
}
