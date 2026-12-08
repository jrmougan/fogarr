// API pública de `@/core/db`: el almacén clave-valor y la base SQLite local, a la que solo
// se accede por esta capa tipada y sus migraciones numeradas.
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
export type { NewOutboxEntry, OutboxEntry, OutboxStatus } from "./tables";
