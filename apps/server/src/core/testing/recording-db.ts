// Kysely SIN base de datos para pruebas unitarias: compila las consultas con el dialecto de
// PostgreSQL, las anota y devuelve las filas que se le hayan preparado (ninguna por defecto).
// Sirve para comprobar QUÉ SQL sale (p. ej. el filtro de hogar) sin abrir conexiones.
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
} from "kysely";
import type { DB } from "@/core/db";

export interface RecordedQuery {
  sql: string;
  parameters: readonly unknown[];
}

export interface RecordingDb {
  db: Kysely<DB>;
  /** Consultas ejecutadas, en orden (incluye `begin` con sus opciones, `commit` y `rollback`). */
  queries: RecordedQuery[];
  /** Filas que devolverá la siguiente consulta (una entrada por consulta). */
  respondWith(rows: unknown[]): void;
}

export function createRecordingDb(): RecordingDb {
  const queries: RecordedQuery[] = [];
  const responses: unknown[][] = [];
  const mark = (sql: string) => void queries.push({ sql, parameters: [] });

  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      queries.push({ sql: compiled.sql, parameters: compiled.parameters });
      return { rows: (responses.shift() ?? []) as R[] };
    },
    // eslint-disable-next-line require-yield
    async *streamQuery() {
      throw new Error("createRecordingDb: no admite consultas en flujo");
    },
  };
  const driver: Driver = {
    async init() {},
    async acquireConnection() {
      return connection;
    },
    async beginTransaction(_connection, settings) {
      // Con opciones, se anotan como las escribiría PostgreSQL: `begin isolation level …, read only`.
      const modes = [settings.isolationLevel && `isolation level ${settings.isolationLevel}`, settings.accessMode].filter(Boolean);
      mark(modes.length > 0 ? `begin ${modes.join(", ")}` : "begin");
    },
    async commitTransaction() {
      mark("commit");
    },
    async rollbackTransaction() {
      mark("rollback");
    },
    async releaseConnection() {},
    async destroy() {},
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, queries, respondWith: (rows) => void responses.push(rows) };
}
