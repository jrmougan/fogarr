import type { EntityRef } from "@fogarr/core/kernel";
import type { PlainDate } from "@fogarr/core/lib/dates";
import type { TenantDb } from "@/core/db";
import { baseQuery, lockSeries, withAssignees, type ReminderRecord } from "./store";

// Lecturas por TIPO de entidad para un módulo cuyas entidades son solo una serie de recordatorios,
// sin tabla propia («Tareas del hogar» de Mantenimiento, RF-MAN-61). `listFor` es de una en una.
// Sin permisos: los comprueba el módulo, que solo pregunta por lo suyo.

export type ReminderEntityType = Pick<EntityRef, "moduleId" | "entityType">;

/** El recordatorio pendiente de esas entidades (de todas las del tipo, sin `ids`), con sus asignados. */
export async function pendingOfType(db: TenantDb, type: ReminderEntityType, ids?: readonly string[]): Promise<ReminderRecord[]> {
  if (ids?.length === 0) return [];
  let query = baseQuery(db).where("status", "=", "PENDING").where("refModule", "=", type.moduleId).where("refType", "=", type.entityType);
  if (ids) query = query.where("refId", "in", [...ids]);
  return withAssignees(db, await query.orderBy("id").execute());
}

/**
 * Como `pendingOfType` de UNA entidad, para cambiarla: antes toma el turno de los recordatorios del
 * hogar (`lockSeries`), así que nadie cierra esa ocurrencia entre leerla y volver a declararla.
 */
export async function lockPendingOf(tx: TenantDb, ref: EntityRef): Promise<ReminderRecord | null> {
  await lockSeries(tx);
  return (await pendingOfType(tx, ref, [ref.entityId]))[0] ?? null;
}

/** Última vez que se hizo cada entidad y quién, por su id, en una consulta. */
export async function lastDoneOfType(db: TenantDb, type: ReminderEntityType, ids: readonly string[]): Promise<Map<string, { completedOn: PlainDate; completedByMemberId: string | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .selectFrom("core_reminder")
    .distinctOn("refId")
    .select(["refId", "completedOn", "completedByMemberId"])
    .where("status", "=", "DONE")
    .where("completedOn", "is not", null)
    .where("refModule", "=", type.moduleId)
    .where("refType", "=", type.entityType)
    .where("refId", "in", [...ids])
    .orderBy("refId")
    .orderBy("completedOn", "desc")
    .orderBy("completedAt", "desc")
    .execute();
  return new Map(rows.flatMap(({ refId, completedOn, completedByMemberId }) => (refId && completedOn ? [[refId, { completedOn, completedByMemberId }] as const] : [])));
}

/** Entidades del tipo que han tenido alguna vez un recordatorio, para exportar su historial. */
export async function entityIdsOfType(db: TenantDb, type: ReminderEntityType): Promise<string[]> {
  const rows = await db.selectFrom("core_reminder").select("refId").distinct().where("refModule", "=", type.moduleId).where("refType", "=", type.entityType).orderBy("refId").execute();
  return rows.flatMap((row) => (row.refId === null ? [] : [row.refId]));
}
