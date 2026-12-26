import type { Transaction } from "kysely";
import { tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { lockInstanceAdmins } from "@/core/instance";
import { logger } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";

let queue: Promise<unknown> = Promise.resolve();

/**
 * Transacción de una escritura sobre cuentas: empieza por el bloqueo de administradores, que vuelve
 * a comprobar que quien la pide lo sigue siendo.
 *
 * En este proceso van de una en una: varias esperando el bloqueo ocuparían el `Pool` entero. Entre
 * réplicas las ordena el bloqueo de la base de datos. `change` consulta SOLO con `trx`: pedir otra
 * conexión con la cuenta bloqueada colgaría el servidor si las demás están esperando esa cuenta.
 */
export function adminTransaction<T>(byUserId: string, change: (trx: Transaction<DB>) => Promise<T>): Promise<T> {
  const result = queue.then(() =>
    getRootDb()
      .transaction()
      .execute(async (trx) => {
        await lockInstanceAdmins(trx, byUserId);
        return change(trx);
      }),
  );
  queue = result.catch(() => undefined);
  return result;
}

export type AccountNotice = "adminPasswordLink" | "adminTwoFactorRemoved" | "adminDeviceRevoked" | "adminAccountEnabled" | "adminChatProfileChanged";

/**
 * Avisa a la persona de lo que un administrador ha hecho con su cuenta, en la misma transacción. Va
 * a su hogar `PERSONAL`, donde no hay nadie más. Quien actúa sobre su propia cuenta no se avisa.
 */
export async function notifyAccountOwner(
  trx: Transaction<DB>,
  notice: AccountNotice,
  target: { userId: string; byUserId: string; now: Date; params?: Record<string, string> },
): Promise<void> {
  const { userId, now } = target;
  if (userId === target.byUserId) return;
  const personal = await trx
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["m.id as memberId", "m.householdId"])
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .where("h.type", "=", "PERSONAL")
    .executeTakeFirst();
  if (!personal) {
    logger.warn({ userId, notice }, "la cuenta no tiene hogar personal donde avisar de un cambio del administrador");
    return;
  }
  await notifyFrom(
    { householdId: personal.householdId, db: tenantDb(trx, personal.householdId), actorMemberId: null, now, rootDb: trx },
    {
      type: `core.account.${notice}`,
      recipients: [personal.memberId],
      titleKey: `core.notifications.${notice}.title`,
      bodyKey: `core.notifications.${notice}.body`,
      params: target.params ?? {},
      ref: { moduleId: "core", entityType: "account", entityId: "security" },
    },
  );
}
