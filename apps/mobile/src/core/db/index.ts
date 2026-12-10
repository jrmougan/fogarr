// API pública de `@/core/db`: el almacén clave-valor, la base SQLite local (a la que solo
// se accede por esta capa tipada y sus migraciones numeradas) y los ficheros pendientes de
// subir.
export {
  createLocalDatabase,
  deleteLocalDatabase,
  localDatabaseName,
  openLocalDatabase,
  type LocalDatabase,
} from "./database";
export type { SqlDriver, SqlValue } from "./driver";
export { kv, type KeyValueStore } from "./kv";
export { currentVersion, migrate, type LocalMigration } from "./migrate";
export { deletePendingFiles, pendingFileStore, type PendingFileStore } from "./pending-files";
export type { NewOutboxEntry, OutboxCounts, OutboxDisplay, OutboxEntry, OutboxStatus, OutboxTable, QueryCacheTable } from "./tables";
