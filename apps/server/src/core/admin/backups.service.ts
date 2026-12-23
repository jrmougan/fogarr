import { sql, type Kysely } from "kysely";
import type { AdminBackups } from "@fogarr/core/contract";
import { PolicyError, RateLimitedError, WEB_BACKUP_KEEP } from "@fogarr/core/kernel";
import { backupDirectoryOf, publicBackupError, readBackupDirectory, readLastBackup, runBackup } from "@/core/backup";
import { getDatabaseUrl } from "@/core/config";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { readInstanceSetting, recordAdminEvent, requireInstanceAdmin, writeInstanceSetting } from "@/core/instance";
import { defineJob } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { consumeRateLimit, type RateLimitRule } from "@/core/rate-limit";
import { adminConfig, type AdminCall } from "./config";
import { isWorkerAlive } from "./status.service";

// `/admin/backups` (docs/spec/01-nucleo.md, RF-NUC-133). La petición solo ENCOLA; la copia la hace
// quien ejecute los trabajos, que puede ser otro proceso (`fogarr worker`). Sin descarga ni borrado:
// un volcado lleva los datos de todos los hogares.

const MANUAL_BACKUP_JOB = "core.backup.manual";
/** Clave de `core_instance_setting` con la copia pedida y sin terminar: `{ requestedAt }`. */
const BACKUP_REQUEST_SETTING = "backupRequest";
/** Plazo del trabajo. Pasado, una petición sin terminar deja de contar: su proceso murió. */
const BACKUP_TIMEOUT_MS = 60 * 60_000;
/** 6 copias por hora en toda la instancia: cada una vuelca la base de datos entera. */
const BACKUP_REQUEST_RULE: RateLimitRule = { limit: 6, windowMs: 60 * 60_000, capRejected: true };
/** Bloqueo consultivo de la petición. Número arbitrario y fijo. */
const BACKUP_REQUEST_LOCK_KEY = "7203541960022";

const inProgress = () => new PolicyError("BACKUP_IN_PROGRESS", "Ya hay una copia en marcha");
const workerUnavailable = () => new PolicyError("WORKER_UNAVAILABLE", "La cola de trabajos no está en marcha");

async function readPending(now: Date, db: Kysely<DB> = getRootDb()): Promise<{ requestedAt: string } | null> {
  const value = (await readInstanceSetting(BACKUP_REQUEST_SETTING, db)) as { requestedAt?: unknown } | null;
  const requestedAt = typeof value?.requestedAt === "string" ? new Date(value.requestedAt) : null;
  if (!requestedAt || Number.isNaN(requestedAt.getTime()) || now.getTime() - requestedAt.getTime() >= BACKUP_TIMEOUT_MS) return null;
  return { requestedAt: requestedAt.toISOString() };
}

export async function listAdminBackups(call: AdminCall): Promise<AdminBackups> {
  await requireInstanceAdmin(call.actor);
  const { env } = adminConfig();
  const { backups } = await readBackupDirectory(backupDirectoryOf(env.FOGARR_DATA_DIR));
  const last = await readLastBackup();
  return {
    items: backups.map((backup) => ({ ...backup, createdAt: backup.createdAt.toISOString() })),
    schedule: env.FOGARR_BACKUP_CRON === "off" ? null : env.FOGARR_BACKUP_CRON,
    // La misma con la que la cola lee las expresiones cron (`TZ`).
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    keep: env.FOGARR_BACKUP_KEEP,
    webKeep: WEB_BACKUP_KEEP,
    last: last && { ok: last.status === "ok", kind: last.kind, at: last.at, error: last.error ? publicBackupError(last.error, getDatabaseUrl()) : null },
    pending: await readPending(call.now),
  };
}

/**
 * Pide una copia de la base de datos. La marca, el rastro y el encolado van bajo un bloqueo
 * consultivo y en una transacción: si no se encola, no queda nada. El trabajo toma el mismo bloqueo
 * para quitar la marca, así que por rápido que termine la encuentra ya confirmada.
 */
export async function requestBackup(call: AdminCall): Promise<{ requestedAt: string }> {
  const byUserId = await requireInstanceAdmin(call.actor);
  const { jobs } = adminConfig();
  if (jobs.status() !== "running") throw workerUnavailable();
  // Pulsar dos veces no gasta el límite.
  if (await readPending(call.now)) throw inProgress();
  const verdict = await consumeRateLimit("admin-backup", BACKUP_REQUEST_RULE, call.now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiadas copias seguidas", { retryAfterSeconds: verdict.retryAfterSeconds });

  const requestedAt = call.now.toISOString();
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      // Sin esperar: quien no lo consigue sabe que otra petición está encolando la suya, y no
      // retiene una conexión que la otra necesita para encolar.
      const lock = await sql<{ taken: boolean }>`select pg_try_advisory_xact_lock(${BACKUP_REQUEST_LOCK_KEY}::bigint) as taken`.execute(trx);
      if (!lock.rows[0]?.taken || (await readPending(call.now, trx))) throw inProgress();
      await writeInstanceSetting(trx, BACKUP_REQUEST_SETTING, { requestedAt }, call.now);
      await recordAdminEvent(trx, { kind: "admin.backupRequested", userId: byUserId, byUserId, ip: call.clientIp, now: call.now });
      // `null`: la cola se ha parado o ya hay una. Si el trabajador da señales, está con ella (esperó
      // turno y su marca caducó); si no, es una petición anterior que nadie ha ejecutado.
      if ((await jobs.enqueue(MANUAL_BACKUP_JOB)) === null) throw (await isWorkerAlive(call.now)) ? inProgress() : workerUnavailable();
    });
  return { requestedAt };
}

async function clearBackupRequest(): Promise<void> {
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(${BACKUP_REQUEST_LOCK_KEY}::bigint)`.execute(trx);
      await trx.deleteFrom("core_instance_setting").where("key", "=", BACKUP_REQUEST_SETTING).execute();
    });
}

/**
 * Trabajo `core.backup.manual`: la copia que pide un administrador (RF-NUC-133), de clase `web`: al
 * terminar bien, borra las que pasen de las 5 últimas pedidas aquí. Sin reintentos: si
 * falla, se ve en `/admin/backups` y quien la quiera la vuelve a pedir.
 */
export function manualBackupJob(config: { dataDir: string }) {
  return defineJob({
    name: MANUAL_BACKUP_JOB,
    exclusive: true,
    retryLimit: 0,
    expireInSeconds: BACKUP_TIMEOUT_MS / 1000,
    handler: async () => async (_payload, run) => {
      try {
        await runBackup({ kind: "web", dataDir: config.dataDir, now: run.now, signal: run.signal });
      } finally {
        // Sin quitar, la marca caduca sola en una hora: no debe tapar el resultado de la copia.
        await clearBackupRequest().catch((error: unknown) => {
          logger.error({ err: error instanceof Error ? error.message : String(error) }, "no se ha podido quitar la marca de la copia pedida");
        });
      }
    },
  });
}
