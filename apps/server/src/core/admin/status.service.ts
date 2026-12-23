import { statfs } from "node:fs/promises";
import { sql } from "kysely";
import { API_REVISION } from "@fogarr/api/revision";
import type { InstanceStatus } from "@fogarr/core/contract";
import { backupDirectoryOf, publicBackupError, readBackupDirectory, readLastBackup } from "@/core/backup";
import { getDatabaseUrl, SERVER_VERSION } from "@/core/config";
import { sumInt } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { readInstanceSetting, requireInstanceAdmin, writeInstanceSetting } from "@/core/instance";
import { defineJob } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { isMailActive, mailSettings, readMailState } from "@/core/mail";
import { adminConfig, type AdminCall } from "./config";
import { HEARTBEAT_STALE_MS, statusChecks, type StatusFacts } from "./status-checks";

// `/admin/status` (docs/spec/01-nucleo.md, RF-NUC-05): recoge los hechos; qué significan lo decide
// `./status-checks`. No llama a ningún servicio externo y solo ve el entorno que nombra `AdminConfig`.

/** Clave de `core_instance_setting` con la última señal del trabajador: `{ at, version }`. */
const HEARTBEAT_SETTING = "workerHeartbeat";

/** Lo que falla al medir vale `fallback`: una comprobación rota no tumba la página que la enseña. */
async function measure<T, F>(what: string, read: () => Promise<T>, fallback: F): Promise<T | F> {
  try {
    return await read();
  } catch (error) {
    logger.warn({ what, err: error }, "estado del sistema: no se ha podido medir");
    return fallback;
  }
}

/** Hay un trabajador, en este proceso o en otro, que ha dado señales hace poco. */
export async function isWorkerAlive(now: Date): Promise<boolean> {
  const heartbeat = await readHeartbeat();
  return heartbeat !== null && now.getTime() - heartbeat.at.getTime() <= HEARTBEAT_STALE_MS;
}

async function readHeartbeat(): Promise<StatusFacts["heartbeat"]> {
  const value = (await readInstanceSetting(HEARTBEAT_SETTING)) as { at?: unknown; version?: unknown } | null;
  if (typeof value?.at !== "string" || typeof value.version !== "string") return null;
  const at = new Date(value.at);
  return Number.isNaN(at.getTime()) ? null : { at, version: value.version };
}

async function readDisk(dataDir: string): Promise<StatusFacts["disk"]> {
  const { bavail, blocks, bsize } = await statfs(dataDir);
  // Algunos sistemas de ficheros en red no dicen su tamaño.
  return blocks > 0 ? { freeBytes: bavail * bsize, totalBytes: blocks * bsize } : null;
}

async function attachmentBytes(): Promise<number> {
  const { bytes } = await getRootDb()
    .selectFrom("core_attachment")
    .select((eb) => sumInt(eb, "sizeBytes").as("bytes"))
    .where("deletedAt", "is", null)
    .executeTakeFirstOrThrow();
  return bytes;
}

async function databaseBytes(): Promise<number> {
  const { rows } = await sql<{ bytes: number }>`select pg_database_size(current_database()) as bytes`.execute(getRootDb());
  return Number(rows[0]?.bytes ?? 0);
}

export async function getInstanceStatus(call: AdminCall): Promise<InstanceStatus> {
  await requireInstanceAdmin(call.actor);
  const { env, ocrProviders, startedAt } = adminConfig();
  const [heartbeat, last, directory, disk, attachments, database, mail] = await Promise.all([
    measure("latido del trabajador", readHeartbeat, null),
    measure("última copia", readLastBackup, null),
    measure("carpeta de copias", () => readBackupDirectory(backupDirectoryOf(env.FOGARR_DATA_DIR)), null),
    measure("disco", () => readDisk(env.FOGARR_DATA_DIR), null),
    measure("adjuntos", attachmentBytes, 0),
    measure("base de datos", databaseBytes, 0),
    isMailActive() ? measure("correo", readMailState, { sentAt: null, failure: null }) : null,
  ]);
  const checks = statusChecks({
    now: call.now,
    startedAt,
    serverVersion: SERVER_VERSION,
    apiRevision: API_REVISION,
    worker: env.FOGARR_WORKER,
    heartbeat,
    backup: {
      cron: env.FOGARR_BACKUP_CRON === "off" ? null : env.FOGARR_BACKUP_CRON,
      last: last && {
        ok: last.status === "ok",
        at: last.at,
        file: last.file ?? null,
        sizeBytes: last.sizeBytes ?? null,
        error: last.error ? publicBackupError(last.error, getDatabaseUrl()) : null,
      },
      fileExists: directory && last?.file ? directory.backups.some(({ file }) => file === last.file) : null,
    },
    disk,
    publicUrl: env.FOGARR_URL,
    push: env.FOGARR_PUSH === "off" ? "off" : env.FOGARR_PUSH_CONTENT,
    pairing: env.FOGARR_DEVICE_PAIRING === "on",
    ocrProviders,
    mail: mail && { ...mail, insecure: mailSettings().insecure },
  });
  return {
    checkedAt: call.now.toISOString(),
    checks,
    storage: {
      freeBytes: disk?.freeBytes ?? null,
      totalBytes: disk?.totalBytes ?? null,
      attachmentBytes: attachments,
      backupBytes: directory?.totalBytes ?? null,
      databaseBytes: database,
    },
  };
}

/**
 * Trabajo `core.worker.heartbeat`: deja constancia, cada minuto, de que el trabajador ejecuta y de su
 * versión. Plazo corto y sin reintentos: en una cola exclusiva, uno colgado callaría a los siguientes.
 */
export const workerHeartbeatJob = defineJob({
  name: "core.worker.heartbeat",
  cron: "* * * * *",
  exclusive: true,
  retryLimit: 0,
  expireInSeconds: 60,
  handler: async () => async (_payload, run) => {
    await writeInstanceSetting(getRootDb(), HEARTBEAT_SETTING, { at: run.now.toISOString(), version: SERVER_VERSION }, run.now);
  },
});
