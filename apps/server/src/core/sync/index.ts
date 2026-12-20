// API pública de `@/core/sync` (docs/spec/01-nucleo.md, RF-NUC-161; 05-clientes-y-api.md,
// apartado 6.3; docs/cambios/2026-12-20-sincronizacion-y-replica.md).
//
// Un módulo de nivel `replica` llama a `recordChanges` (o `recordChange`) en la transacción de
// cada escritura y aporta `providers.sync` en su manifiesto.
export { configureSync, isSyncEntity, SyncError, syncScopes, type SyncConfig } from "./config";
export { pruneSyncLog, resetSyncLog, SYNC_RETENTION_MS, syncPruneJob, type SyncPruneResult } from "./log";
export { pullChanges } from "./pull.service";
export { recordChange, recordChanges, unionAudience, type SyncOp, type SyncRecord } from "./record";
