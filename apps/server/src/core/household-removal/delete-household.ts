import { sql, type Transaction } from "kysely";
import { NotFoundError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, type DB } from "@/core/db";

/**
 * Borra un hogar y TODO lo suyo, y deja anotados sus ficheros en `core_household_removal`, en la
 * transacción de quien llama, que ya tiene el hogar bloqueado (`FOR UPDATE`) y ha comprobado que
 * puede. No mira permisos ni el tipo: también borra el hogar personal al borrar la cuenta.
 *
 * Lo demás cae en cascada: TODA tabla de hogar lo referencia directamente con `ON DELETE CASCADE`. Las
 * claves sin cascada entre ellas (un gasto y quien lo pagó) no estorban: PostgreSQL las comprueba
 * después de esas cascadas, cuando los dos extremos ya no están. Las dos cosas las vigila
 * `household-removal-tables.int.test.ts`, con todas las tablas llenas.
 *
 * Con el hogar bloqueado nadie puede añadirle una fila: toda tabla de hogar lo referencia. Quien llama
 * reintenta ante un interbloqueo (`retryOnDeadlock`): otra escritura puede tener ya un gasto suyo.
 */
export async function deleteHousehold(trx: Transaction<DB>, householdId: string, { now }: { now: Date }): Promise<void> {
  // Las claves de API limitadas al hogar caen con él; en el historial de su dueño queda por qué.
  const keys = await trx.selectFrom("core_api_key").select(["id", "userId"]).where("scopeHouseholdId", "=", householdId).where("revokedAt", "is", null).execute();
  if (keys.length > 0) {
    await trx
      .insertInto("core_security_event")
      .values(keys.map((key) => ({ id: createId(), userId: key.userId, kind: "apiKey.revoked", detail: jsonb({ apiKeyId: key.id, reason: "HOUSEHOLD_DELETED" }), createdAt: now })))
      .execute();
  }
  await trx
    .insertInto("core_household_removal")
    .values({ removedHouseholdId: householdId, removedAt: now })
    // Ya estaba: se restauró una copia y se vuelve a borrar. El plazo empieza otra vez.
    .onConflict((conflict) => conflict.column("removedHouseholdId").doUpdateSet({ removedAt: now }))
    .execute();
  const removed = await trx.deleteFrom("core_household").where("id", "=", householdId).executeTakeFirst();
  if (removed.numDeletedRows !== 1n) throw new NotFoundError("Hogar no encontrado");
  // Contadores de peticiones por hogar (`<límite>:<householdId>`): no tienen clave foránea.
  await sql`delete from "core_rate_limit" where right("key", ${householdId.length + 1}) = ${`:${householdId}`}`.execute(trx);
}
