import { cleanupApiKeys } from "@/core/api-keys";
import { pruneTwoFactorFailures } from "@/core/auth";
import { getRootDb } from "@/core/db/root";
import { cleanupDevices } from "@/core/devices";
import { defineJob } from "@/core/jobs";
import { cleanupExports } from "@/core/export";
import { logger } from "@/core/kernel";
import { pruneNotifications } from "@/core/notifications";

/**
 * Las ventanas de `core_rate_limit` dejan de contar cuando ya no solapan con la ventana
 * deslizante de su regla. La regla más larga es de 24 h (subidas de invitados) y cuenta la
 * ventana anterior entera: pasadas 48 h ninguna ventana puede influir en un veredicto.
 */
export const RATE_LIMIT_RETENTION_MS = 48 * 60 * 60_000;
/** Una clave de idempotencia se conserva 30 días (docs/spec/01-nucleo.md, RF-NUC-160). */
export const IDEMPOTENCY_RETENTION_MS = 30 * 24 * 60 * 60_000;

export interface CleanupResult {
  rateLimitWindows: number;
  sessions: number;
  verifications: number;
  /** Enlaces y avisos de correo de una cuenta, caducados (RF-NUC-176 y RF-NUC-177). */
  accountEmails: number;
  idempotencyKeys: number;
  /** Códigos de emparejamiento vencidos. */
  pairings: number;
  /** Dispositivos revocados por 90 días sin uso. */
  idleDevices: number;
  refreshHistory: number;
  /** Notificaciones de más de 90 días (RF-NUC-90). */
  notifications: number;
  /** Claves de API revocadas o caducadas hace más de 30 días. */
  apiKeys: number;
  /** Exportaciones de hogar caducadas (RF-NUC-134) y ficheros suyos sin dueño. */
  exports: number;
  exportFiles: number;
  /** Códigos de segundo factor fallidos anotados hace más de 90 días (RF-NUC-15). */
  twoFactorFailures: number;
}

/**
 * Limpieza horaria de filas caducadas de TODA la instancia (docs/spec/01-nucleo.md, apartado
 * 9.3, trabajo `core.maintenance.cleanup`): ventanas viejas del límite de peticiones,
 * sesiones, verificaciones y enlaces de correo vencidos y claves de idempotencia de más de 30 días. Es
 * mantenimiento de la instancia, sin contexto de hogar: usa el Kysely sin acotar. Solo borra
 * filas que ya no tienen ningún efecto (una sesión vencida no autentica; un enlace vencido
 * se rechaza igual que uno inexistente), así que repetirla o interrumpirla es inocuo.
 *
 * Además borra los códigos de emparejamiento vencidos y REVOCA los dispositivos con 90 días
 * sin uso (`cleanupDevices`; RF-NUC-156), y borra las notificaciones de más de 90 días
 * (`pruneNotifications`; RF-NUC-90) y las claves de API revocadas o caducadas hace más de 30
 * días (`cleanupApiKeys`), y caduca las exportaciones de más de 7 días, con su fichero
 * (`cleanupExports`; RF-NUC-134).
 * Del historial de seguridad solo borra los códigos de segundo factor fallidos de más de 90
 * días (`pruneTwoFactorFailures`; RF-NUC-15).
 */
export async function runCleanup(now: Date): Promise<CleanupResult> {
  const root = getRootDb();
  const count = (rows: unknown[]) => rows.length;
  const rateLimitWindows = count(
    await root
      .deleteFrom("core_rate_limit")
      .where("windowStart", "<", new Date(now.getTime() - RATE_LIMIT_RETENTION_MS))
      .returning("key")
      .execute(),
  );
  const sessions = count(await root.deleteFrom("core_session").where("expiresAt", "<", now).returning("id").execute());
  const verifications = count(await root.deleteFrom("core_verification").where("expiresAt", "<", now).returning("id").execute());
  // Lo bloqueado se deja para la próxima: borrar varias filas de una cuenta se cruzaría con quien la cambia.
  const accountEmails = count(
    await root
      .deleteFrom("core_account_email")
      .where("id", "in", (eb) => eb.selectFrom("core_account_email").select("id").where("expiresAt", "<", now).forUpdate().skipLocked())
      .returning("id")
      .execute(),
  );
  const idempotencyKeys = count(
    await root
      .deleteFrom("core_idempotency_key")
      .where("createdAt", "<", new Date(now.getTime() - IDEMPOTENCY_RETENTION_MS))
      .returning("key")
      .execute(),
  );
  const notifications = await pruneNotifications(now);
  const apiKeys = await cleanupApiKeys(now);
  const twoFactorFailures = await pruneTwoFactorFailures(now);
  return { twoFactorFailures, rateLimitWindows, sessions, verifications, accountEmails, idempotencyKeys, notifications, apiKeys, ...(await cleanupDevices(now)), ...(await cleanupExports(now)) };
}

/** Trabajo `core.maintenance.cleanup`: cada hora, en el minuto 17. */
export const maintenanceCleanupJob = defineJob({
  name: "core.maintenance.cleanup",
  cron: "17 * * * *",
  handler: async () => async (_payload, run) => {
    const result = await runCleanup(run.now);
    logger.info({ job: "core.maintenance.cleanup", ...result }, "limpieza de filas caducadas");
  },
});
