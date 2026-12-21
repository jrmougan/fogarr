import type { ChecklistStep, MaintenancePriority, TaskRecurrence } from "@fogarr/module-maintenance/domain/types";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { sourceOf } from "./common";
import { notifyAssigned, saveAssignment, type Assignment } from "./task-assignment";
import { recurrenceColumns, TASK_COLUMNS, taskRef, type TaskRow } from "./task-records";
import { syncRows } from "./task-reminders";

export interface NewTask {
  title: string;
  propertyId: string;
  assetId: string | null;
  roomId: string | null;
  templateKey: string | null;
  description: string | null;
  checklist: ChecklistStep[];
  supplies: string[];
  recurrence: TaskRecurrence | null;
  dueDate: string;
  /** Solo al copiar una serie: su ancla y su fecha teórica. Por defecto, la primera fecha. */
  anchorDate?: string;
  seriesDate?: string;
  leadTimes: number[];
  priority: MaintenancePriority;
  estimatedMinutes: number | null;
  requiresProfessional: boolean;
  contactId: string | null;
  assignment: Assignment;
}

/** Pasos con identificador: el suyo si se envía y no se repite; uno nuevo si no. */
export function withStepIds(steps: ReadonlyArray<{ id?: string | undefined; text: string }>): ChecklistStep[] {
  const used = new Set<string>();
  return steps.map((step) => {
    const id = step.id !== undefined && !used.has(step.id) ? step.id : createId();
    used.add(id);
    return { id, text: step.text };
  });
}

/**
 * Inserta una tarea activa con sus asignados, su turno y su recordatorio, emite
 * `maintenance.task.created` y avisa a los asignados. Quien llama ya ha comprobado el permiso y
 * los datos (vivienda, elemento, estancia, contacto, miembros).
 */
export async function insertTask(ctx: HouseholdContext, tx: TenantDb, task: NewTask): Promise<TaskRow> {
  const { assignment, recurrence, dueDate, anchorDate, seriesDate, checklist, ...fields } = task;
  const row = await tx
    .insertInto("maintenance_task")
    .values({
      id: createId(),
      ...fields,
      ...recurrenceColumns(recurrence),
      checklist: jsonb(checklist),
      nextDueDate: dueDate,
      anchorDate: anchorDate ?? dueDate,
      seriesDate: seriesDate ?? dueDate,
      assigneeMode: assignment.mode,
      status: "ACTIVE",
      createdByMemberId: ctx.member.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .returning(TASK_COLUMNS)
    .executeTakeFirstOrThrow();
  const added = await saveAssignment(ctx, tx, row.id, assignment);
  await syncRows(sourceOf(ctx, tx), [row]);
  await emit(
    ctx,
    "maintenance.task.created",
    { taskId: row.id, nextDueDate: dueDate, ...(row.assetId === null ? {} : { assetId: row.assetId }) },
    { tx, ref: taskRef(row.id), summaryParams: { title: row.title } },
  );
  await notifyAssigned(ctx, tx, row, added);
  return row;
}
