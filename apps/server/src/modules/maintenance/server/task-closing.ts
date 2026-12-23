import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { computeNextDueDate } from "@fogarr/module-maintenance/domain/schedule";
import { emitFrom } from "@/core/events";
import type { ReminderRecord } from "@/core/reminders";
import type { MaintenanceSource } from "./common";
import { recordInterventionFrom } from "./intervention-records";
import { forgetAssigned } from "./task-assignment";
import { recurrenceOf, TASK_COLUMNS, taskRef, type TaskRow } from "./task-records";
import { householdTimezone, syncRows } from "./task-reminders";

// Cerrar una ocurrencia (apartado 8.3, reglas 2 a 4). Lo comparten completar y saltar desde el
// módulo, el evento del núcleo y la reconciliación. La tarea llega SIEMPRE bloqueada.

export interface Closing {
  kind: "complete" | "skip";
  /** Día en que se hizo; al saltar, hoy. */
  on: PlainDate;
}

/**
 * Pasa la tarea a su ocurrencia siguiente o, si es puntual, a `DONE`. El `UPDATE` es condicional
 * (tarea, ocurrencia y activa): si otra escritura la cerró antes, no cierra la siguiente.
 */
export async function closeOccurrence(source: MaintenanceSource, row: TaskRow, closing: Closing): Promise<TaskRow> {
  const recurrence = recurrenceOf(row);
  const { nextDueDate, seriesDate, anchorDate } = row;
  if (nextDueDate === null || seriesDate === null || anchorDate === null) throw new Error("closeOccurrence: la tarea no tiene fecha");
  const next = recurrence === null ? null : computeNextDueDate(recurrence, { anchorDate, seriesDate, dueDate: nextDueDate }, closing);
  const closed = await source.db
    .updateTable("maintenance_task")
    .set({
      ...(next === null ? { status: "DONE" as const } : {}),
      nextDueDate: next,
      seriesDate: next,
      occurrenceSeq: row.occurrenceSeq + 1,
      // Una hecha con fecha pasada no retrasa la última vez.
      ...(closing.kind === "complete" && (row.lastCompletedOn === null || closing.on > row.lastCompletedOn) ? { lastCompletedOn: closing.on } : {}),
      updatedAt: source.now,
    })
    .where("id", "=", row.id)
    .where("occurrenceSeq", "=", row.occurrenceSeq)
    .where("status", "=", "ACTIVE")
    .returning(TASK_COLUMNS)
    .executeTakeFirst();
  if (!closed) throw new Error("closeOccurrence: la ocurrencia ya no es la actual");
  await forgetAssigned(source.db, row.id);
  return closed;
}

const nextOf = (row: TaskRow) => (row.nextDueDate === null ? {} : { nextDueDate: row.nextDueDate });

export const emitCompleted = (source: MaintenanceSource, row: TaskRow, done: { interventionId: string; performedOn: string; performedByMemberId: string | null }) =>
  emitFrom(
    source,
    "maintenance.task.completed",
    {
      taskId: row.id,
      interventionId: done.interventionId,
      performedOn: done.performedOn,
      ...(done.performedByMemberId === null ? {} : { performedByMemberId: done.performedByMemberId }),
      ...nextOf(row),
    },
    { ref: taskRef(row.id), summaryParams: { title: row.title } },
  );

/** `occurrenceSeq`: la que se saltó. El motivo, si lo hay, queda en la actividad. */
export const emitSkipped = (source: MaintenanceSource, row: TaskRow, occurrenceSeq: number, reason?: string) =>
  emitFrom(
    source,
    "maintenance.task.skipped",
    { taskId: row.id, occurrenceSeq, ...nextOf(row) },
    { ref: taskRef(row.id), summaryParams: { title: row.title }, ...(reason === undefined ? {} : { changes: { reason: { from: null, to: reason } } }) },
  );

/** Cómo cerró el núcleo un recordatorio, leído del propio recordatorio. */
export async function closingOf(source: MaintenanceSource, record: ReminderRecord): Promise<Closing> {
  const day = async () => todayIn(await householdTimezone(source.db), record.completedAt ?? source.now);
  return record.status === "DONE" ? { kind: "complete", on: record.completedOn ?? (await day()) } : { kind: "skip", on: await day() };
}

/**
 * La misma lógica cuando el recordatorio lo cerró el NÚCLEO (apartado 8.3, reglas 3 y 4): él ya
 * movió el turno, así que aquí no se vuelve a cerrar. `source.actor.memberId`, quien lo marcó.
 */
export async function closeFromCore(source: MaintenanceSource, row: TaskRow, closing: Closing): Promise<TaskRow> {
  const { memberId } = source.actor;
  const closed = await closeOccurrence(source, row, closing);
  if (closing.kind === "skip") {
    await emitSkipped(source, closed, row.occurrenceSeq);
  } else {
    const interventionId = await recordInterventionFrom(source, {
      kind: "TASK_COMPLETION",
      title: row.title,
      propertyId: row.propertyId,
      assetId: row.assetId,
      taskId: row.id,
      taskOccurrenceSeq: row.occurrenceSeq,
      performedOn: closing.on,
      performedByMemberId: memberId,
    });
    await emitCompleted(source, closed, { interventionId, performedOn: closing.on, performedByMemberId: memberId });
  }
  await syncRows(source, [closed]);
  return closed;
}

/** Como `closeFromCore`, a partir de un recordatorio que el núcleo ya cerró y cuyo evento no ha llegado. */
export async function absorbCoreClosing(source: MaintenanceSource, row: TaskRow, record: ReminderRecord): Promise<TaskRow> {
  const memberId = record.completedByMemberId;
  return closeFromCore({ ...source, actor: { kind: memberId === null ? "system" : "user", memberId } }, row, await closingOf(source, record));
}

export const isClosed = (record: ReminderRecord): boolean => record.status === "DONE" || record.status === "SKIPPED";
