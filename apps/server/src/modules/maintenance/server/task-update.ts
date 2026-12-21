import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { TaskRecurrence } from "@fogarr/module-maintenance/domain/types";
import { jsonb, type TenantDb } from "@/core/db";
import { assertContact } from "@/core/contacts";
import { emit, type ActivityChanges } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { sourceOf } from "./common";
import { invalid } from "./errors";
import { assertRoom, usableAsset, usableProperty } from "./property-refs";
import { notifyAssigned, resolveAssignment, saveAssignment, type Assignment } from "./task-assignment";
import { withStepIds } from "./task-create";
import { checklistOf, fixedAssignees, loadTask, lockTask, recurrenceColumns, recurrenceOf, TASK_COLUMNS, taskRef, type TaskRow } from "./task-records";
import { syncRows } from "./task-reminders";
import { rotationsOf, toTask } from "./task-views";

// Editar una tarea (RF-MAN-18, 19, 22, 27, 29 y 30). La fecha no se cambia aquí, sino con `reschedule`.

type In = InferContractRouterInputs<typeof maintenanceContract>["tasks"]["update"];
type Out = InferContractRouterOutputs<typeof maintenanceContract>["tasks"]["update"];

const key = (value: unknown) => JSON.stringify(value);
const recurrenceKey = (value: TaskRecurrence | null) => key(value && [value.unit, value.every, value.anchor]);

/**
 * Desde dónde cuenta la serie al cambiar la periodicidad: un calendario fijo sigue saliendo de la
 * fecha teórica actual, aunque esté pospuesta («cada octubre» no pasa a noviembre); si antes no lo
 * había, de la prevista.
 */
function rebase(row: TaskRow, next: TaskRecurrence | null): Partial<Pick<TaskRow, "anchorDate" | "seriesDate">> {
  if (row.status !== "ACTIVE" || next === null) return {};
  const base = row.recurrenceAnchor === "DUE" ? row.seriesDate : row.nextDueDate;
  return { anchorDate: base, seriesDate: base };
}

/** Vivienda, elemento y estancia que quedan. Solo se comprueba que admiten algo nuevo si cambian. */
async function placeOf(ctx: HouseholdContext, tx: TenantDb, row: TaskRow, input: In): Promise<Pick<TaskRow, "propertyId" | "assetId" | "roomId">> {
  const assetId = input.assetId === undefined ? row.assetId : input.assetId;
  const assetChanged = assetId !== null && assetId !== row.assetId;
  let assetProperty: string | null = null;
  if (assetId !== null) assetProperty = (await usableAsset(ctx, tx, assetId, { allowRetired: !assetChanged })).propertyId;
  const propertyId = input.propertyId ?? assetProperty ?? row.propertyId;
  if (propertyId !== row.propertyId) await usableProperty(ctx, tx, propertyId);
  if (assetProperty !== null && assetProperty !== propertyId) throw invalid(input.assetId === undefined ? "propertyId" : "assetId", "El elemento no es de esa vivienda");
  // La estancia es de la vivienda: al cambiar de vivienda se queda sin ella, salvo que se envíe otra.
  const roomId = input.roomId === undefined ? (propertyId === row.propertyId ? row.roomId : null) : input.roomId;
  if (roomId !== null && roomId !== row.roomId) await assertRoom(tx, roomId, propertyId);
  return { propertyId, assetId, roomId };
}

async function currentAssignment(ctx: HouseholdContext, tx: TenantDb, row: TaskRow): Promise<Assignment> {
  return {
    mode: row.assigneeMode,
    fixed: row.assigneeMode === "FIXED" ? ((await fixedAssignees(tx, [row.id])).get(row.id) ?? []) : [],
    rotation: (await rotationsOf({ db: tx, now: ctx.now }, [row])).get(row.id)?.memberIds ?? null,
  };
}

/** Campos que van a la actividad con su valor; de los textos largos, solo que han cambiado. */
const TRACKED = ["title", "propertyId", "assetId", "roomId", "priority", "estimatedMinutes", "requiresProfessional", "contactId", "recurrenceUnit", "recurrenceEvery", "recurrenceAnchor", "assigneeMode", "leadTimes"] as const;

function changesBetween(before: TaskRow, after: TaskRow, previous: Assignment, next: Assignment): ActivityChanges {
  const changes: ActivityChanges = {};
  for (const field of TRACKED) if (key(before[field]) !== key(after[field])) changes[field] = { from: before[field], to: after[field] };
  if (before.description !== after.description) changes["description"] = { from: null, to: null };
  if (key(before.supplies) !== key(after.supplies)) changes["supplyCount"] = { from: before.supplies.length, to: after.supplies.length };
  if (key(checklistOf(before)) !== key(checklistOf(after))) changes["checklistCount"] = { from: checklistOf(before).length, to: checklistOf(after).length };
  if (key([...previous.fixed].sort()) !== key([...next.fixed].sort())) changes["assigneeMemberIds"] = { from: previous.fixed, to: next.fixed };
  if (next.rotation !== null && key(previous.rotation) !== key(next.rotation)) changes["rotationMemberIds"] = { from: previous.rotation, to: next.rotation };
  return changes;
}

export async function updateTask(ctx: HouseholdContext, input: In, _t: Translate): Promise<Out> {
  requirePermission(ctx, "maintenance.task.update");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    // El elemento nuevo, antes que la tarea (orden de bloqueo de `task-records.ts`); tras un 404 de
    // la tarea, para no decir nada de un elemento a quien pregunta por una tarea que no existe.
    if (input.assetId) {
      await loadTask(tx, input.taskId);
      await usableAsset(ctx, tx, input.assetId, { allowRetired: true });
    }
    const row = await lockTask(tx, input.taskId);
    const place = await placeOf(ctx, tx, row, input);
    if (input.contactId && input.contactId !== row.contactId) await assertContact(inTx, input.contactId);
    const recurrence = input.recurrence === undefined ? recurrenceOf(row) : input.recurrence;
    const previous = await currentAssignment(ctx, tx, row);
    const next = await resolveAssignment(tx, input, recurrence !== null, previous);

    const updated: TaskRow = {
      ...row,
      ...place,
      title: input.title ?? row.title,
      description: input.description === undefined ? row.description : input.description,
      checklist: input.checklist === undefined ? row.checklist : withStepIds(input.checklist),
      supplies: input.supplies ?? row.supplies,
      ...recurrenceColumns(recurrence),
      ...(recurrenceKey(recurrence) === recurrenceKey(recurrenceOf(row)) ? {} : rebase(row, recurrence)),
      leadTimes: input.leadTimes ?? row.leadTimes,
      assigneeMode: next.mode,
      priority: input.priority ?? row.priority,
      estimatedMinutes: input.estimatedMinutes === undefined ? row.estimatedMinutes : input.estimatedMinutes,
      requiresProfessional: input.requiresProfessional ?? row.requiresProfessional,
      contactId: input.contactId === undefined ? row.contactId : input.contactId,
    };
    const changes = changesBetween(row, updated, previous, next);
    if (Object.keys(changes).length === 0) return toTask(inTx, row);

    const { id, checklist, createdAt: _createdAt, createdByMemberId: _author, ...columns } = updated;
    const saved = await tx
      .updateTable("maintenance_task")
      .set({ ...columns, checklist: jsonb(checklist), updatedAt: ctx.now })
      .where("id", "=", id)
      .returning(TASK_COLUMNS)
      .executeTakeFirstOrThrow();
    const added = await saveAssignment(ctx, tx, id, next, previous);
    await syncRows(sourceOf(ctx, tx), [saved]);
    await emit(ctx, "maintenance.task.updated", { taskId: id }, { tx, ref: taskRef(id), summaryParams: { title: saved.title }, changes });
    await notifyAssigned(ctx, tx, saved, added);
    return toTask(inTx, saved);
  });
}
