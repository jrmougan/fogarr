import { sql, type Transaction } from "kysely";
import { tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { readInstanceSetting, writeInstanceSetting } from "@/core/instance";
import { logger } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";

// Aviso de que la copia automática ha fallado (docs/spec/01-nucleo.md, RF-NUC-130): uno por racha de
// fallos, a cada administrador activo, en su hogar personal. El motivo no va en él: puede llevar
// rutas y direcciones, y está en `/admin/backups`.

/** Clave de `core_instance_setting`: existe mientras dura una racha de la que ya se ha avisado. También la quita `restore.ts`. */
export const BACKUP_FAILURE_NOTICE_SETTING = "backupFailureNotice";

/** Bloqueo consultivo de la racha. Número arbitrario y fijo. */
const STREAK_LOCK_KEY = "7203541960037";

const lockStreak = (trx: Transaction<DB>) => sql`select pg_advisory_xact_lock(${STREAK_LOCK_KEY}::bigint)`.execute(trx);

/** Una copia ha salido bien: el siguiente fallo volverá a avisar. En la transacción que anota el resultado. */
export async function closeFailureStreak(trx: Transaction<DB>): Promise<void> {
  await lockStreak(trx);
  await trx.deleteFrom("core_instance_setting").where("key", "=", BACKUP_FAILURE_NOTICE_SETTING).execute();
}

/** Avisa si es el primer fallo de la racha. La marca va con los avisos: si algo falla, no queda ninguno y se intenta la próxima vez. */
export async function notifyBackupFailure(now: Date): Promise<void> {
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      await lockStreak(trx);
      if ((await readInstanceSetting(BACKUP_FAILURE_NOTICE_SETTING, trx)) !== null) return;
      const admins = await trx
        .selectFrom("core_user")
        .select("id")
        .where("isInstanceAdmin", "=", true)
        .where("isGuest", "=", false)
        .where("disabledAt", "is", null)
        .orderBy("id")
        .execute();
      let notified = 0;
      for (const { id: userId } of admins) {
        const personal = await trx
          .selectFrom("core_member as m")
          .innerJoin("core_household as h", "h.id", "m.householdId")
          .select(["m.id as memberId", "m.householdId"])
          .where("m.userId", "=", userId)
          .where("m.status", "=", "ACTIVE")
          .where("h.type", "=", "PERSONAL")
          .executeTakeFirst();
        if (!personal) {
          logger.warn({ userId }, "copia fallida: la cuenta no tiene hogar personal donde avisar");
          continue;
        }
        await notifyFrom(
          { householdId: personal.householdId, db: tenantDb(trx, personal.householdId), actorMemberId: null, now, rootDb: trx },
          {
            type: "core.account.backupFailed",
            recipients: [personal.memberId],
            titleKey: "core.notifications.backupFailed.title",
            bodyKey: "core.notifications.backupFailed.body",
            ref: { moduleId: "core", entityType: "account", entityId: "backups" },
          },
        );
        notified += 1;
      }
      if (notified === 0) {
        logger.warn("copia fallida: no hay ningún administrador a quien avisar");
        return;
      }
      await writeInstanceSetting(trx, BACKUP_FAILURE_NOTICE_SETTING, { at: now.toISOString() }, now);
    });
}
