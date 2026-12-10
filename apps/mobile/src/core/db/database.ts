import { deleteDatabaseSync, openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import type { SqlDriver, SqlValue } from "./driver";
import { migrate } from "./migrate";
import { migrations } from "./migrations";
import { outboxTable, queryCacheTable, syncStateTable } from "./tables";

/** Nombre del fichero: una base por servidor emparejado (05-clientes-y-api.md, 6.2). */
export function localDatabaseName(serverId: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(serverId)) throw new Error("Identificador de servidor no válido");
  return `fogarr-${serverId}.db`;
}

function toDriver(db: SQLiteDatabase): SqlDriver {
  return {
    execSync: (sql) => db.execSync(sql),
    runSync: (sql, params: SqlValue[] = []) => ({ changes: db.runSync(sql, params).changes }),
    getAllSync: <Row>(sql: string, params: SqlValue[] = []) => db.getAllSync<Row>(sql, params),
    getFirstSync: <Row>(sql: string, params: SqlValue[] = []) => db.getFirstSync<Row>(sql, params),
    withTransactionSync: (task) => db.withTransactionSync(task),
  };
}

export interface LocalDatabase {
  outbox: ReturnType<typeof outboxTable>;
  syncState: ReturnType<typeof syncStateTable>;
  queryCache: ReturnType<typeof queryCacheTable>;
  close(): void;
}

/** Tablas tipadas sobre una base ya abierta (la aplicación y las pruebas comparten esto). */
export function createLocalDatabase(driver: SqlDriver, close: () => void = () => {}): LocalDatabase {
  migrate(driver, migrations);
  return { outbox: outboxTable(driver), syncState: syncStateTable(driver), queryCache: queryCacheTable(driver), close };
}

/**
 * Abre (y migra) la base local del servidor emparejado. La abre la conexión (`@/core/auth`)
 * mientras el dispositivo está emparejado; la usan la cola de escrituras (`@/core/outbox`) y
 * la caché de consultas persistida (`@/core/cache`). Las réplicas son v1.
 */
export function openLocalDatabase(serverId: string): LocalDatabase {
  const db = openDatabaseSync(localDatabaseName(serverId));
  return createLocalDatabase(toDriver(db), () => db.closeSync());
}

/** Al desvincular el dispositivo se borra la base local entera. */
export function deleteLocalDatabase(serverId: string): void {
  deleteDatabaseSync(localDatabaseName(serverId));
}
