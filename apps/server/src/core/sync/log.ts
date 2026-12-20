import { sql, type Kysely } from "kysely";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { logger, type JobDef } from "@/core/kernel";

// Mantenimiento del registro de cambios. Es de la instancia, sin contexto de hogar: usa el
// Kysely sin acotar, con el `householdId` escrito a mano en cada consulta.

/** Lo que se conserva el registro (RF-NUC-161). Un cursor más antiguo recibe una instantánea. */
export const SYNC_RETENTION_MS = 90 * 24 * 60 * 60_000;

/**
 * Obliga a TODOS los dispositivos de esos hogares a descargar una instantánea completa: para
 * quien escribe las tablas replicadas sin `recordChange` (el importador de killbill). En la
 * misma transacción que sus escrituras.
 */
export async function resetSyncLog(db: Kysely<DB>, householdIds: readonly string[]): Promise<void> {
  if (householdIds.length === 0) return;
  await db
    .updateTable("core_household")
    .set((eb) => ({ syncRevision: eb("syncRevision", "+", 1), syncFloorRevision: eb("syncRevision", "+", 1) }))
    .where("id", "in", [...householdIds])
    .execute();
  await db.deleteFrom("core_sync_change").where("householdId", "in", [...householdIds]).execute();
}

export interface SyncPruneResult {
  /** Cambios borrados por antigüedad. */
  expired: number;
  /** Cambios borrados porque otro posterior de la misma entidad los sustituye. */
  superseded: number;
}

/**
 * Compactación. Un cambio sobra si hay otro POSTERIOR de la misma entidad que llega, al menos, a
 * los mismos miembros: quien aún no lo haya leído recibirá el posterior, y el contenido se carga
 * al servirlo. La condición de los destinatarios no se puede quitar: si una lista pasa a privada
 * (cambio para todos) y después su dueño la edita (cambio solo para él), borrar el primero
 * dejaría a los demás con la lista en su réplica para siempre. No mueve el suelo: no se pierde
 * nada que un cursor válido necesite.
 */
async function compact(db: Kysely<DB>, householdId: string): Promise<number> {
  const result = await db
    .deleteFrom("core_sync_change as old")
    .where("old.householdId", "=", householdId)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("core_sync_change as newer")
          .select("newer.revision")
          .where("newer.householdId", "=", householdId)
          .whereRef("newer.scope", "=", "old.scope")
          .whereRef("newer.entityType", "=", "old.entityType")
          .whereRef("newer.entityId", "=", "old.entityId")
          .whereRef("newer.revision", ">", "old.revision")
          .where((inner) => inner.or([inner("newer.audience", "is", null), sql<boolean>`${sql.ref("newer.audience")} @> ${sql.ref("old.audience")}`])),
      ),
    )
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}

/**
 * Borra lo de más de 90 días y sube el suelo en la MISMA transacción: un lector ve las dos cosas
 * o ninguna, así que nunca da por bueno un cursor al que le faltan cambios. Se borra por
 * revisión, no por fecha: la fecha es la del inicio de la petición y dos escrituras seguidas
 * pueden llevarla al revés.
 */
async function expire(householdId: string, cutoff: Date): Promise<number> {
  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const last = await trx
        .selectFrom("core_sync_change")
        .select((eb) => eb.fn.max("revision").as("revision"))
        .where("householdId", "=", householdId)
        .where("createdAt", "<", cutoff)
        .executeTakeFirst();
      const floor = last?.revision ?? null;
      if (floor === null) return 0;
      // Nunca baja, aunque otro proceso lo haya subido entretanto.
      await trx.updateTable("core_household").set({ syncFloorRevision: floor }).where("id", "=", householdId).where("syncFloorRevision", "<", floor).execute();
      const result = await trx.deleteFrom("core_sync_change").where("householdId", "=", householdId).where("revision", "<=", floor).executeTakeFirst();
      return Number(result.numDeletedRows);
    });
}

/** Purga y compacta el registro, hogar a hogar. Repetirla o interrumpirla es inocuo. */
export async function pruneSyncLog(options: { now: Date; signal?: AbortSignal | undefined }): Promise<SyncPruneResult> {
  const cutoff = new Date(options.now.getTime() - SYNC_RETENTION_MS);
  const result: SyncPruneResult = { expired: 0, superseded: 0 };
  const households = await getRootDb().selectFrom("core_sync_change").select("householdId").distinct().execute();
  for (const { householdId } of households) {
    if (options.signal?.aborted) break;
    result.expired += await expire(householdId, cutoff);
    result.superseded += await compact(getRootDb(), householdId);
  }
  return result;
}

/** Trabajo `core.sync.prune`: cada día, a las 04:50. */
export const syncPruneJob: JobDef = {
  name: "core.sync.prune",
  cron: "50 4 * * *",
  handler: async () => async (_payload, run) => {
    const result = await pruneSyncLog({ now: run.now, signal: run.signal });
    logger.info({ job: "core.sync.prune", ...result }, "registro de sincronización purgado");
  },
};
