// API pública de `@/core/backup`: copias de seguridad de la base de datos con `pg_dump` y
// restauración con `psql` (03-tenancy-y-seguridad.md, apartado 8.3;
// docs/decisiones/0009-trabajos-y-copias.md). La CLI (`fogarr backup`, `fogarr restore` y el
// volcado previo de `fogarr pre-migrate`) y el trabajo `core.backup.run` usan lo mismo.
export {
  backupDirectoryOf,
  backupJob,
  LAST_BACKUP_SETTING,
  readLastBackup,
  rotateBackups,
  runBackup,
  type BackupOptions,
  type BackupResult,
  type LastBackup,
} from "./backup.service";
export { readBackupDirectory, type BackupDirectoryContent, type BackupFile } from "./files";
export { publicBackupError } from "./public-error";
export { BackupError, dumpDatabase, ensureBackupDirectory, verifyDump, type DumpOptions } from "./dump";
export {
  ARCHIVE_ATTACHMENTS_DIR,
  ARCHIVE_DUMP_NAME,
  BACKUP_FORMAT,
  backupFileName,
  backupStamp,
  checkRestorable,
  describeTarget,
  expiredBackups,
  libpqEnv,
  parseBackupFileName,
  parseBackupHeader,
  PRE_MIGRATE_KEEP,
  type BackupHeader,
  type BackupKind,
  type RestoreVerdict,
} from "./format";
export { openBackup, RESET_SYNC_AFTER_RESTORE, restoreDatabase, swapAttachments, type OpenedBackup } from "./restore";
