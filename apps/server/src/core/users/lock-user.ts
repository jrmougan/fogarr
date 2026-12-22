import type { Transaction } from "kysely";
import type { DB } from "@/core/db";

/**
 * Bloquea la fila de una cuenta (`null` si no existe). Va ANTES que cualquier otra fila suya
 * (enlaces, sesiones, dispositivos, claves), salvo la del segundo factor, que va antes que ella.
 * `NO KEY UPDATE`: no frena a quien solo inserta filas que la referencian.
 */
export async function lockUser(trx: Transaction<DB>, userId: string) {
  return (
    (await trx
      .selectFrom("core_user")
      .select(["id", "name", "isGuest", "isInstanceAdmin", "disabledAt", "twoFactorEnabled"])
      .where("id", "=", userId)
      .forNoKeyUpdate()
      .executeTakeFirst()) ?? null
  );
}
