import type { Selectable } from "kysely";
import type { ChecklistStep, TaskRecurrence } from "@fogarr/module-maintenance/domain/types";
import type { EntityRef } from "@fogarr/core/kernel";
import type { DB, TenantDb } from "@/core/db";
import { invalid, notFound } from "./errors";

// Filas de `maintenance_task` y sus asignados fijos (RF-MAN-18 a RF-MAN-31). Los turnos no se
// guardan aquí: son de `@/core/rotations`, con la tarea como entidad.
//
// ORDEN DE BLOQUEO: elemento → vivienda → tareas (por `id`) → costes → series de recordatorios.
// Nadie bloquea una tarea teniendo ya las series: por eso, dentro de una transacción, lo de las
// tareas va ANTES que lo de las garantías.

export type TaskRow = Omit<Selectable<DB["maintenance_task"]>, "householdId">;

const COLUMNS = [
  "id",
  "propertyId",
  "assetId",
  "roomId",
  "templateKey",
  "title",
  "description",
  "checklist",
  "supplies",
  "recurrenceUnit",
  "recurrenceEvery",
  "recurrenceAnchor",
  "nextDueDate",
  "anchorDate",
  "seriesDate",
  "lastCompletedOn",
  "occurrenceSeq",
  "leadTimes",
  "assigneeMode",
  "priority",
  "estimatedMinutes",
  "requiresProfessional",
  "contactId",
  "status",
  "createdByMemberId",
  "createdAt",
  "updatedAt",
] as const;

export const TASK_COLUMNS = COLUMNS;
export const taskQuery = (db: TenantDb) => db.selectFrom("maintenance_task").select(COLUMNS);

export const taskRef = (taskId: string): EntityRef => ({ moduleId: "maintenance", entityType: "task", entityId: taskId });

export const recurrenceOf = (row: Pick<TaskRow, "recurrenceUnit" | "recurrenceEvery" | "recurrenceAnchor">): TaskRecurrence | null =>
  row.recurrenceUnit !== null && row.recurrenceEvery !== null && row.recurrenceAnchor !== null ? { unit: row.recurrenceUnit, every: row.recurrenceEvery, anchor: row.recurrenceAnchor } : null;

export const recurrenceColumns = (recurrence: TaskRecurrence | null) => ({
  recurrenceUnit: recurrence?.unit ?? null,
  recurrenceEvery: recurrence?.every ?? null,
  recurrenceAnchor: recurrence?.anchor ?? null,
});

/** Lo escriben solo los servicios de tareas, ya validado. */
export const checklistOf = (row: { checklist: unknown }): ChecklistStep[] => row.checklist as ChecklistStep[];

export async function loadTask(db: TenantDb, taskId: string): Promise<TaskRow> {
  const row = await taskQuery(db).where("id", "=", taskId).executeTakeFirst();
  if (!row) throw notFound("Tarea");
  return row;
}

/**
 * La tarea bloqueada hasta el final de la transacción, o `null`. Antes, su elemento y su vivienda
 * con `FOR KEY SHARE`: la intervención los pide igualmente por su clave ajena, y pedirlos después
 * se cruzaría con quien retira un elemento o archiva una vivienda y luego toca sus tareas.
 */
export async function findLockedTask(tx: TenantDb, taskId: string): Promise<TaskRow | null> {
  const facts = await tx.selectFrom("maintenance_task").select(["assetId", "propertyId"]).where("id", "=", taskId).executeTakeFirst();
  if (!facts) return null;
  if (facts.assetId !== null) await tx.selectFrom("maintenance_asset").select("id").where("id", "=", facts.assetId).forKeyShare().execute();
  await tx.selectFrom("maintenance_property").select("id").where("id", "=", facts.propertyId).forKeyShare().execute();
  return (await taskQuery(tx).where("id", "=", taskId).forUpdate().executeTakeFirst()) ?? null;
}

export async function lockTask(tx: TenantDb, taskId: string): Promise<TaskRow> {
  const row = await findLockedTask(tx, taskId);
  if (!row) throw notFound("Tarea");
  return row;
}

/** Varias tareas bloqueadas, siempre en el mismo orden. */
export async function lockTasks(tx: TenantDb, taskIds: readonly string[]): Promise<TaskRow[]> {
  if (taskIds.length === 0) return [];
  return taskQuery(tx).where("id", "in", [...taskIds]).orderBy("id").forUpdate().execute();
}

/** Asignados fijos de cada tarea. `activeOnly`: sin quien ya ha salido del hogar (su evento puede estar sin entregar). */
export async function fixedAssignees(db: TenantDb, taskIds: readonly string[], options: { activeOnly?: boolean } = {}): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  if (taskIds.length === 0) return found;
  let query = db
    .selectFrom("maintenance_task_assignee")
    .innerJoin("core_member", "core_member.id", "maintenance_task_assignee.memberId")
    .select(["maintenance_task_assignee.taskId", "maintenance_task_assignee.memberId"])
    .where("maintenance_task_assignee.taskId", "in", [...taskIds]);
  if (options.activeOnly) query = query.where("core_member.status", "=", "ACTIVE");
  const rows = await query.orderBy("core_member.joinedAt").orderBy("core_member.id").execute();
  for (const row of rows) found.set(row.taskId, [...(found.get(row.taskId) ?? []), row.memberId]);
  return found;
}

/**
 * Miembros activos del hogar, o 422 en `field` (también si son de otro hogar). La fila del hogar,
 * `FOR KEY SHARE`: una baja simultánea espera o ya se ve, y nadie queda asignado después de irse.
 */
export async function assertActiveMembers(tx: TenantDb, memberIds: readonly string[], field: string): Promise<void> {
  await tx.selectFrom("core_household").select("id").forKeyShare().execute();
  const rows = await tx.selectFrom("core_member").select("id").where("id", "in", [...memberIds]).where("status", "=", "ACTIVE").execute();
  if (rows.length !== new Set(memberIds).size) throw invalid(field, "Solo se puede asignar a miembros activos del hogar");
}
