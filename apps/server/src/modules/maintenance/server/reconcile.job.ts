import { cancelForFrom, completeFrom, pendingOfType, skipFrom } from "@/core/reminders";
import { forEachHousehold } from "@/core/jobs";
import type { TenantDb } from "@/core/db";
import type { JobHandler } from "@/core/kernel";
import { holdContacts, type MaintenanceSource } from "./common";
import { releaseDeparted } from "./member-events";
import { syncContractReminders } from "./contract-records";
import { syncAppointments } from "./issue-records";
import { absorbCoreClosing, isClosed } from "./task-closing";
import { lockTasks, taskRef, type TaskRow } from "./task-records";
import { parseTaskReminderKey, syncRows, TASK_REMINDER_KIND } from "./task-reminders";
import { syncWarrantyReminders } from "./warranty-reminders";

// Trabajo diario `maintenance.reminders.reconcile` (apartado 9.3; 8.3, reglas 7 y 8): red de
// seguridad por si un recordatorio no quedó como debía (el módulo estuvo desactivado, se restauró
// una copia, una entrega de evento agotó sus reintentos). Idempotente: si todo está bien no
// escribe nada, así que no repite avisos.

/** Tareas por transacción: el trabajo no bloquea a la vez todas las del hogar. */
const BATCH = 50;

const TASKS = { moduleId: "maintenance", entityType: "task" } as const;

/**
 * Pendientes de ocurrencias ya cerradas: se completan u omiten, según se cerró cada una, para que
 * el turno avance también entonces (al cancelarlos no lo haría).
 */
async function settleClosed(source: MaintenanceSource, rows: readonly TaskRow[]): Promise<void> {
  const current = new Map(rows.map((row) => [row.id, row.occurrenceSeq]));
  const pending = await pendingOfType(source.db, TASKS, rows.map((row) => row.id));
  for (const reminder of pending) {
    const target = reminder.kind === TASK_REMINDER_KIND ? parseTaskReminderKey(reminder.dedupeKey) : null;
    if (!target || target.occurrenceSeq >= (current.get(target.taskId) ?? 0)) continue;
    const done = await source.db
      .selectFrom("maintenance_intervention")
      .select("performedOn")
      .where("taskId", "=", target.taskId)
      .where("taskOccurrenceSeq", "=", target.occurrenceSeq)
      .executeTakeFirst();
    await (done ? completeFrom(source, reminder.id, { completedOn: done.performedOn }) : skipFrom(source, reminder.id));
  }
}

/** Elementos y viviendas antes que las tareas, como `findLockedTask`: cerrar una anota su intervención. */
async function lockPlaces(tx: TenantDb, taskIds: readonly string[]): Promise<void> {
  const places = await tx.selectFrom("maintenance_task").select(["assetId", "propertyId"]).where("id", "in", [...taskIds]).execute();
  const assetIds = [...new Set(places.flatMap((place) => place.assetId ?? []))];
  const propertyIds = [...new Set(places.map((place) => place.propertyId))];
  if (assetIds.length > 0) await tx.selectFrom("maintenance_asset").select("id").where("id", "in", assetIds).orderBy("id").forKeyShare().execute();
  if (propertyIds.length > 0) await tx.selectFrom("maintenance_property").select("id").where("id", "in", propertyIds).orderBy("id").forKeyShare().execute();
}

async function reconcileTasks(source: MaintenanceSource, taskIds: readonly string[]): Promise<void> {
  await source.db.transaction(async (tx) => {
    const inTx = { ...source, db: tx };
    await holdContacts(tx);
    await lockPlaces(tx, taskIds);
    const rows = await lockTasks(tx, taskIds);
    if (rows.length === 0) return;
    await settleClosed(inTx, rows);
    const records = await syncRows(inTx, rows);
    // El núcleo lo cerró y el evento nunca llegó: la ocurrencia se cierra ahora.
    for (const row of rows) {
      const record = records.get(row.id);
      if (record && isClosed(record)) await absorbCoreClosing(inTx, row, record);
    }
  });
}

/** Todo lo de un hogar. Lo usa también quien quiera forzarlo sin esperar al trabajo. */
export async function reconcileHousehold(source: MaintenanceSource): Promise<void> {
  await releaseDeparted(source);
  const tasks = await source.db.selectFrom("maintenance_task").select("id").orderBy("id").execute();
  for (let index = 0; index < tasks.length; index += BATCH) {
    await reconcileTasks(
      source,
      tasks.slice(index, index + BATCH).map((task) => task.id),
    );
  }
  // Los de una tarea que ya no existe.
  const known = new Set(tasks.map((task) => task.id));
  const orphans = new Set((await pendingOfType(source.db, TASKS)).map((reminder) => reminder.ref?.entityId as string).filter((id) => !known.has(id)));
  for (const id of orphans) {
    // Creada mientras tanto: existe y no sobra.
    const exists = await source.db.selectFrom("maintenance_task").select("id").where("id", "=", id).executeTakeFirst();
    if (!exists) await cancelForFrom(source, taskRef(id));
  }
  await syncWarrantyReminders(source, "all");
  await syncAppointments(source, "all");
  await syncContractReminders(source, "all");
}

export const reconcileReminders: JobHandler = async (_payload, run) => {
  await forEachHousehold("maintenance", { now: run.now, ...(run.signal ? { signal: run.signal } : {}) }, reconcileHousehold);
};
