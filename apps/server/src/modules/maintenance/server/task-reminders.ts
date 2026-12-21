import type { MaintenanceSettings } from "@fogarr/module-maintenance/domain/types";
import type { TenantDb } from "@/core/db";
import { syncFrom, upsertFrom, type ReminderInput, type ReminderRecord } from "@/core/reminders";
import { getRotationsFrom } from "@/core/rotations";
import type { MaintenanceSource } from "./common";
import { readSettings } from "./settings.service";
import { fixedAssignees, taskRef, type TaskRow } from "./task-records";

// El recordatorio de una tarea es la PROYECCIÓN de su ocurrencia actual (apartado 8.3): sin
// repetición, con la clave `maintenance:task:<id>:<occurrenceSeq>`. La fecha manda en la tarea.

export const TASK_REMINDER_KIND = "maintenance.task";
const KEY_PREFIX = "maintenance:task:";

export const taskReminderKey = (taskId: string, occurrenceSeq: number): string => `${KEY_PREFIX}${taskId}:${occurrenceSeq}`;

export function parseTaskReminderKey(dedupeKey: string | null | undefined): { taskId: string; occurrenceSeq: number } | null {
  const match = /^maintenance:task:([^:]+):(\d+)$/.exec(dedupeKey ?? "");
  return match ? { taskId: match[1] as string, occurrenceSeq: Number(match[2]) } : null;
}

/** Lo que hace falta para declarar los recordatorios de varias tareas, leído de una vez. */
interface ReminderFacts {
  settings: MaintenanceSettings;
  assignees: ReadonlyMap<string, string[]>;
  rotations: ReadonlyMap<string, string>;
  archivedProperties: ReadonlySet<string>;
}

async function loadFacts(source: MaintenanceSource, rows: readonly TaskRow[]): Promise<ReminderFacts> {
  const { db } = source;
  const rotating = rows.filter((row) => row.assigneeMode === "ROTATION").map((row) => taskRef(row.id));
  const rotations = rotating.length > 0 ? await getRotationsFrom(source, rotating) : [];
  const archived = await db
    .selectFrom("maintenance_property")
    .select("id")
    .where("id", "in", [...new Set(rows.map((row) => row.propertyId))])
    .where("archivedAt", "is not", null)
    .execute();
  return {
    settings: await readSettings({ db }, db),
    assignees: await fixedAssignees(db, rows.filter((row) => row.assigneeMode === "FIXED").map((row) => row.id), { activeOnly: true }),
    rotations: new Map(rotations.map((rotation) => [rotation.ref.entityId, rotation.id])),
    archivedProperties: new Set(archived.map((row) => row.id)),
  };
}

function reminderOf(row: TaskRow, dueDate: string, facts: ReminderFacts): ReminderInput {
  const rotationId = row.assigneeMode === "ROTATION" ? facts.rotations.get(row.id) : undefined;
  return {
    ref: taskRef(row.id),
    kind: TASK_REMINDER_KIND,
    dedupeKey: taskReminderKey(row.id, row.occurrenceSeq),
    title: row.title,
    dueDate,
    leadTimes: row.leadTimes.length > 0 ? row.leadTimes : facts.settings.taskLeadTimes,
    ...(rotationId === undefined ? { assigneeMemberIds: facts.assignees.get(row.id) ?? [] } : { rotationId }),
  };
}

/**
 * Deja el recordatorio de cada tarea (ya bloqueadas) como debe estar: uno, el de la ocurrencia
 * actual, si está activa y su vivienda sin archivar; si no, ninguno pendiente. Sin cambios no
 * escribe nada. Devuelve el de cada tarea activa: si el núcleo ya lo cerró, llega cerrado.
 */
export async function syncRows(source: MaintenanceSource, rows: readonly TaskRow[]): Promise<Map<string, ReminderRecord>> {
  const records = new Map<string, ReminderRecord>();
  if (rows.length === 0) return records;
  const facts = await loadFacts(source, rows);
  for (const row of rows) {
    const { nextDueDate } = row;
    const wanted = row.status === "ACTIVE" && nextDueDate !== null && !facts.archivedProperties.has(row.propertyId) ? [reminderOf(row, nextDueDate, facts)] : [];
    const [record] = await syncFrom(source, taskRef(row.id), wanted);
    if (record) records.set(row.id, record);
  }
  return records;
}

/**
 * El recordatorio de la ocurrencia actual de una tarea activa y bloqueada, creándolo si falta (con
 * la vivienda archivada está cancelado): al cerrar la ocurrencia hay que cerrarlo, porque es lo que
 * mueve el turno. Si el núcleo ya lo cerró y su evento está por llegar, viene `DONE` o `SKIPPED`.
 */
export async function currentReminder(source: MaintenanceSource, row: TaskRow): Promise<ReminderRecord> {
  if (row.nextDueDate === null) throw new Error("currentReminder: la tarea no tiene fecha");
  return upsertFrom(source, reminderOf(row, row.nextDueDate, await loadFacts(source, [row])));
}

export const householdTimezone = async (db: TenantDb): Promise<string> => (await db.selectFrom("core_household").select("timezone").executeTakeFirstOrThrow()).timezone;
