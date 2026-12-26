import { randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { WEB_BACKUP_KEEP } from "@fogarr/core/kernel";
import { getDatabaseUrl, SERVER_VERSION } from "@/core/config";
import { getRootDb } from "@/core/db/root";
import { readInstanceSetting, writeInstanceSetting } from "@/core/instance";
import { defineJob } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { BackupError, dumpDatabase, ensureBackupDirectory, removeStalePartials, runTool } from "./dump";
import { closeFailureStreak, notifyBackupFailure } from "./failure-notice";
import {
  ARCHIVE_ATTACHMENTS_DIR,
  ARCHIVE_DUMP_NAME,
  backupFileName,
  expiredBackups,
  PARTIAL_SUFFIX,
  type BackupHeader,
  type BackupKind,
} from "./format";

/** Clave de `core_instance_setting` con el resultado de la última copia. La leen `/admin/backups` y `/admin/status` (RF-NUC-133, RF-NUC-05). */
export const LAST_BACKUP_SETTING = "lastBackup";

export interface LastBackup {
  status: "ok" | "failed";
  kind: BackupKind;
  /** Instante ISO. */
  at: string;
  /** Nombre del fichero (sin ruta), si la copia terminó. */
  file?: string;
  sizeBytes?: number;
  /** Motivo del fallo, sin la cadena de conexión pero quizá con la dirección o el usuario: hacia fuera sale por `publicBackupError`. */
  error?: string;
}

export function backupDirectoryOf(dataDir: string): string {
  return path.resolve(dataDir, "backups");
}

export interface BackupOptions {
  kind: "auto" | "web" | "manual";
  /** `FOGARR_DATA_DIR`. Las copias van a `<dataDir>/backups`. */
  dataDir: string;
  now: Date;
  /** Además del volcado, los ficheros de los adjuntos: produce un `.tar`. */
  withAttachments?: boolean;
  /** Copias automáticas que se conservan (`FOGARR_BACKUP_KEEP`). Solo se aplica a `kind: "auto"`; de las `web`, siempre `WEB_BACKUP_KEEP`. */
  keep?: number;
  signal?: AbortSignal | undefined;
  /** Ejecutables, para las pruebas. */
  pgDump?: string | undefined;
  tar?: string | undefined;
}

export interface BackupResult {
  path: string;
  file: string;
  sizeBytes: number;
  /** Copias antiguas de la MISMA clase borradas por la retención. */
  rotated: string[];
}

function databaseUrl(): string {
  const url = getDatabaseUrl();
  if (!url) throw new BackupError("DATABASE_URL (o DATABASE_URL_FILE) no está definida");
  return url;
}

/** Migraciones aplicadas en la base de datos, para la cabecera de la copia. */
async function appliedMigrations(): Promise<string[]> {
  const rows = await getRootDb().selectFrom("core_schema_migration").select(["owner", "name"]).orderBy("owner").orderBy("name").execute();
  return rows.map((row) => `${row.owner}/${row.name}`);
}

async function recordLastBackup(value: LastBackup): Promise<void> {
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      if (value.status === "ok") await closeFailureStreak(trx);
      await writeInstanceSetting(trx, LAST_BACKUP_SETTING, value, new Date(value.at));
    });
}

/** Resultado de la última copia, o `null` si nunca se ha hecho ninguna. */
export async function readLastBackup(): Promise<LastBackup | null> {
  return (await readInstanceSetting(LAST_BACKUP_SETTING)) as LastBackup | null;
}

/**
 * Borra las copias de una clase que sobran y devuelve sus nombres. Solo se llama DESPUÉS de
 * una copia correcta: si el volcado falla no se borra ninguna copia anterior. `fresh`, la recién
 * hecha, no se borra nunca, aunque el reloj haya retrocedido y su nombre parezca el más antiguo.
 */
export async function rotateBackups(directory: string, kind: BackupKind, keep: number, fresh?: string): Promise<string[]> {
  const expired = expiredBackups(await readdir(directory), kind, keep).filter((name) => name !== fresh);
  for (const name of expired) await rm(path.join(directory, name), { force: true });
  return expired;
}

/** No poder borrar una antigua no convierte en fallida la copia que se acaba de hacer: se registra y se reintenta con la siguiente. */
async function rotateOrWarn(directory: string, kind: BackupKind, keep: number, fresh: string): Promise<string[]> {
  try {
    return await rotateBackups(directory, kind, keep, fresh);
  } catch (error) {
    logger.error({ kind, err: error }, "la copia está hecha, pero no se han podido borrar las antiguas");
    return [];
  }
}

/** Empaqueta el volcado y la carpeta de adjuntos en un `.tar` (600), escrito como `.partial`. */
async function archiveWithAttachments(options: BackupOptions, directory: string, header: BackupHeader, fileName: string): Promise<string> {
  const target = path.join(directory, fileName);
  const partial = `${target}${PARTIAL_SUFFIX}`;
  const work = path.join(directory, `.work-${randomBytes(8).toString("hex")}`);
  await mkdir(work, { mode: 0o700 });
  try {
    await dumpDatabase({ directory: work, fileName: ARCHIVE_DUMP_NAME, header, databaseUrl: databaseUrl(), signal: options.signal, pgDump: options.pgDump });
    const dataDir = path.resolve(options.dataDir);
    const attachments = await stat(path.join(dataDir, ARCHIVE_ATTACHMENTS_DIR)).then((info) => info.isDirectory(), () => false);
    // El área temporal de subidas no es parte de los adjuntos.
    const args = ["-cf", partial, `--exclude=${ARCHIVE_ATTACHMENTS_DIR}/.tmp`, "-C", work, ARCHIVE_DUMP_NAME];
    if (attachments) args.push("-C", dataDir, ARCHIVE_ATTACHMENTS_DIR);
    const result = await runTool(options.tar ?? "tar", args, { signal: options.signal });
    if (result.code !== 0) throw new BackupError(`tar terminó con código ${result.code}${result.stderr ? `: ${result.stderr}` : ""}`);
    await chmod(partial, 0o600);
    await rename(partial, target);
    return target;
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * Copia de seguridad de la base de datos (docs/spec/01-nucleo.md, RF-NUC-130 y RF-NUC-131).
 * Deja constancia del resultado, correcto o fallido, en `core_instance_setting`
 * (`lastBackup`) y en el registro. Si falla, no borra ninguna copia anterior y lanza.
 */
export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const directory = backupDirectoryOf(options.dataDir);
  const at = options.now.toISOString();
  try {
    await ensureBackupDirectory(directory);
    await removeStalePartials(directory, options.now);
    const header: BackupHeader = { format: 1, kind: options.kind, version: SERVER_VERSION, createdAt: at, migrations: await appliedMigrations() };
    const fileName = backupFileName(options.kind, SERVER_VERSION, options.now, options.withAttachments ? "tar" : "sql.gz");
    const target = options.withAttachments
      ? await archiveWithAttachments(options, directory, header, fileName)
      : (await dumpDatabase({ directory, fileName, header, databaseUrl: databaseUrl(), signal: options.signal, pgDump: options.pgDump })).path;
    const sizeBytes = (await stat(target)).size;
    // Las de la consola no rotan nunca, y cada clase solo borra de las suyas.
    const keep = { auto: options.keep ?? 7, web: WEB_BACKUP_KEEP, manual: null }[options.kind];
    const rotated = keep === null ? [] : await rotateOrWarn(directory, options.kind, keep, fileName);
    await recordLastBackup({ status: "ok", kind: options.kind, at, file: fileName, sizeBytes });
    logger.info({ kind: options.kind, file: fileName, sizeBytes, rotated: rotated.length }, "copia de seguridad hecha");
    return { path: target, file: fileName, sizeBytes, rotated };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.error({ kind: options.kind, err: error }, "la copia de seguridad ha fallado: no se ha borrado ninguna copia anterior");
    // Dejar constancia no debe tapar el error original (la base de datos puede ser la causa).
    await recordLastBackup({ status: "failed", kind: options.kind, at, error: reason }).catch(() => {});
    throw error;
  }
}

/** Reintentos de la copia automática. Solo el fallo del último avisa. */
const AUTO_BACKUP_RETRIES = 2;

/**
 * Trabajo `core.backup.run` (docs/spec/01-nucleo.md, RF-NUC-130): copia automática según
 * `FOGARR_BACKUP_CRON`, con retención de `FOGARR_BACKUP_KEEP`. Si el servidor estaba parado a
 * su hora, se hace una al volver. `cron: null` (`FOGARR_BACKUP_CRON=off`) no lo programa.
 * Si falla también el último intento, avisa a quienes administran la instancia.
 */
export function backupJob(config: { cron: string | null; keep: number; dataDir: string; pgDump?: string | undefined }) {
  return defineJob({
    name: "core.backup.run",
    ...(config.cron ? { cron: config.cron } : {}),
    exclusive: true,
    catchUp: true,
    retryLimit: AUTO_BACKUP_RETRIES,
    retryDelaySeconds: 300,
    expireInSeconds: 3600,
    handler: async () => async (_payload, run) => {
      try {
        await runBackup({ kind: "auto", dataDir: config.dataDir, now: run.now, keep: config.keep, signal: run.signal, pgDump: config.pgDump });
      } catch (error) {
        // Que no se pueda avisar no debe tapar el fallo de la copia.
        if (run.attempt > AUTO_BACKUP_RETRIES) {
          await notifyBackupFailure(run.now).catch((err: unknown) => logger.error({ err }, "no se ha podido avisar de que la copia ha fallado"));
        }
        throw error;
      }
    },
  });
}
