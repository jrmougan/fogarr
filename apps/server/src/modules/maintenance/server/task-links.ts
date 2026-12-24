import type { TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { isOverdue } from "@fogarr/module-maintenance/domain/schedule";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { cancelForFrom } from "@/core/reminders";
import { removeRotationFrom } from "@/core/rotations";
import { holdContacts, sourceOf, todayOf, type MaintenanceSource } from "./common";
import { invalid } from "./errors";
import { absorbCoreClosing, isClosed } from "./task-closing";
import { insertTask } from "./task-create";
import { checklistOf, fixedAssignees, lockTasks, recurrenceOf, TASK_COLUMNS, taskQuery, taskRef, type TaskRow } from "./task-records";
import { syncRows } from "./task-reminders";
import { rotationsOf, toSummaries } from "./task-views";
import { templatesByKey, templateTexts } from "./template-records";

// Lo que el inventario y la portada piden a las tareas. Todo lo que escribe recibe la transacción de
// quien llama, y se llama ANTES de tocar recordatorios de garantías (orden de bloqueo de
// `task-records.ts`: las tareas, antes que las series del núcleo).

/** Deja el recordatorio de esas tareas (o de todas) como debe estar: solo activas en vivienda sin archivar. */
export async function syncTaskReminders(source: MaintenanceSource, taskIds: readonly string[] | "all"): Promise<void> {
  await source.db.transaction(async (tx) => {
    if (taskIds === "all") await holdContacts(tx);
    const ids = taskIds === "all" ? (await tx.selectFrom("maintenance_task").select("id").execute()).map((row) => row.id) : taskIds;
    await syncRows({ ...source, db: tx }, await lockTasks(tx, ids));
  });
}

const idsWhere = async (db: TenantDb, column: "propertyId" | "assetId", value: string): Promise<string[]> =>
  (await db.selectFrom("maintenance_task").select("id").where(column, "=", value).execute()).map((row) => row.id);

/** Vuelve a sincronizar las tareas de una vivienda (al archivarla o recuperarla). */
export async function syncTasksOfProperty(source: MaintenanceSource, propertyId: string): Promise<void> {
  await syncTaskReminders(source, await idsWhere(source.db, "propertyId", propertyId));
}

/**
 * Bloquea las tareas de un elemento y anota las que el núcleo ya marcó y cuyo evento no ha llegado.
 * Devuelve las que siguen activas. Quien después vaya a tocar series del núcleo (garantías, tareas
 * nuevas) la llama ANTES: es el orden de bloqueo de `task-records.ts`.
 */
export async function settleTasksOfAsset(ctx: HouseholdContext, tx: TenantDb, assetId: string): Promise<TaskRow[]> {
  const source = sourceOf(ctx, tx);
  const active = (await lockTasks(tx, await idsWhere(tx, "assetId", assetId))).filter((row) => row.status === "ACTIVE");
  const records = await syncRows(source, active);
  const settled: TaskRow[] = [];
  for (const row of active) {
    const record = records.get(row.id);
    settled.push(record && isClosed(record) ? await absorbCoreClosing(source, row, record) : row);
  }
  return settled.filter((row) => row.status === "ACTIVE");
}

/** Pausa las tareas activas de un elemento que se retira. */
export async function pauseTasksOfAsset(ctx: HouseholdContext, tx: TenantDb, assetId: string): Promise<void> {
  const pausable = (await settleTasksOfAsset(ctx, tx, assetId)).map((row) => row.id);
  if (pausable.length === 0) return;
  const paused = await tx.updateTable("maintenance_task").set({ status: "PAUSED", nextDueDate: null, updatedAt: ctx.now }).where("id", "in", pausable).returning(TASK_COLUMNS).execute();
  await syncRows(sourceOf(ctx, tx), paused);
}

/** Lleva las tareas de un elemento a otra vivienda; sus estancias quedan vacías. */
export async function moveTasksOfAsset(ctx: HouseholdContext, tx: TenantDb, assetId: string, propertyId: string): Promise<void> {
  const rows = await lockTasks(tx, await idsWhere(tx, "assetId", assetId));
  if (rows.length === 0) return;
  const moved = await tx
    .updateTable("maintenance_task")
    .set({ propertyId, roomId: null, updatedAt: ctx.now })
    .where("id", "in", rows.map((row) => row.id))
    .returning(TASK_COLUMNS)
    .execute();
  await syncRows(sourceOf(ctx, tx), moved);
}

/** Cancela recordatorios y turnos de las tareas de un elemento, antes de borrarlo. */
export async function releaseTasksOfAsset(ctx: HouseholdContext, tx: TenantDb, assetId: string): Promise<void> {
  const source = sourceOf(ctx, tx);
  for (const row of await lockTasks(tx, await idsWhere(tx, "assetId", assetId))) {
    await cancelForFrom(source, taskRef(row.id));
    await removeRotationFrom(source, taskRef(row.id));
  }
}

/**
 * Copia al elemento nuevo las tareas periódicas activas del viejo (RF-MAN-11 c), con su fecha, su
 * serie, sus asignados y sus turnos. Llamar ANTES de `pauseTasksOfAsset`.
 */
export async function copyRecurringTasks(ctx: HouseholdContext, tx: TenantDb, fromAssetId: string, toAssetId: string): Promise<void> {
  const target = await tx.selectFrom("maintenance_asset").select(["id", "propertyId"]).where("id", "=", toAssetId).executeTakeFirstOrThrow();
  const rows = (await settleTasksOfAsset(ctx, tx, fromAssetId)).filter((row) => row.recurrenceUnit !== null);
  const fixed = await fixedAssignees(tx, rows.map((row) => row.id), { activeOnly: true });
  const rotations = await rotationsOf({ db: tx, now: ctx.now }, rows);
  for (const row of rows) {
    const { nextDueDate, anchorDate, seriesDate } = row;
    if (nextDueDate === null || anchorDate === null || seriesDate === null) continue;
    await insertTask(ctx, tx, {
      title: row.title,
      propertyId: target.propertyId,
      assetId: target.id,
      roomId: target.propertyId === row.propertyId ? row.roomId : null,
      templateKey: row.templateKey,
      description: row.description,
      checklist: checklistOf(row),
      supplies: row.supplies,
      recurrence: recurrenceOf(row),
      dueDate: nextDueDate,
      anchorDate,
      seriesDate,
      leadTimes: row.leadTimes,
      priority: row.priority,
      estimatedMinutes: row.estimatedMinutes,
      requiresProfessional: row.requiresProfessional,
      contactId: row.contactId,
      assignment: copiedAssignment(row, fixed.get(row.id) ?? [], rotations.get(row.id)),
    });
  }
}

/** Empieza por a quien le toca ahora en la vieja: el turno no se pierde al cambiar de aparato. */
function copiedAssignment(row: TaskRow, fixed: string[], rotation: { memberIds: string[]; currentMemberId: string | null } | undefined) {
  if (row.assigneeMode === "ROTATION" && rotation && rotation.memberIds.length > 0) {
    const start = Math.max(0, rotation.currentMemberId === null ? 0 : rotation.memberIds.indexOf(rotation.currentMemberId));
    return { mode: "ROTATION" as const, fixed: [], rotation: [...rotation.memberIds.slice(start), ...rotation.memberIds.slice(0, start)] };
  }
  return row.assigneeMode === "FIXED" && fixed.length > 0 ? { mode: "FIXED" as const, fixed, rotation: null } : { mode: "ANYONE" as const, fixed: [], rotation: null };
}

/** Crea tareas desde plantillas para un elemento recién dado de alta (RF-MAN-24 b). */
export async function scheduleTemplates(
  ctx: HouseholdContext,
  tx: TenantDb,
  asset: { id: string; propertyId: string; roomId: string | null },
  templates: ReadonlyArray<{ templateKey: string; dueDate: string }>,
  t: Translate,
): Promise<void> {
  const found = await templatesByKey(tx, templates.map((item) => item.templateKey));
  for (const { templateKey, dueDate } of templates) {
    const template = found.get(templateKey);
    if (!template) throw invalid("scheduledTemplates", "La plantilla no existe");
    await insertTask(ctx, tx, {
      ...templateTexts(template, t),
      propertyId: asset.propertyId,
      assetId: asset.id,
      // Sin estancia propia: está donde esté el elemento, también cuando se mueva.
      roomId: null,
      templateKey,
      recurrence: recurrenceOf(template),
      dueDate,
      leadTimes: [],
      priority: "NORMAL",
      estimatedMinutes: template.estimatedMinutes,
      requiresProfessional: template.requiresProfessional,
      contactId: null,
      assignment: { mode: "ANYONE", fixed: [], rotation: null },
    });
  }
}

/** Tareas activas y en pausa de un elemento, para su ficha. */
export async function tasksOfAsset(ctx: HouseholdContext, assetId: string): Promise<TaskSummary[]> {
  if (!ctx.can("maintenance.task.read")) return [];
  const rows = await taskQuery(ctx.db)
    .where("assetId", "=", assetId)
    .where("status", "in", ["ACTIVE", "PAUSED"])
    .orderBy("nextDueDate", (order) => order.asc().nullsLast())
    .orderBy("id")
    .execute();
  return toSummaries(ctx, rows);
}

/** La próxima tarea activa de cada elemento, en una consulta. */
export async function nextTasksOfAssets(ctx: HouseholdContext, assetIds: readonly string[]): Promise<Map<string, { id: string; title: string; dueDate: string; overdue: boolean }>> {
  const next = new Map<string, { id: string; title: string; dueDate: string; overdue: boolean }>();
  if (assetIds.length === 0 || !ctx.can("maintenance.task.read")) return next;
  const today = todayOf(ctx);
  const rows = await ctx.db
    .selectFrom("maintenance_task")
    .distinctOn("assetId")
    .select(["id", "title", "assetId", "nextDueDate"])
    .where("assetId", "in", [...assetIds])
    .where("status", "=", "ACTIVE")
    .where("nextDueDate", "is not", null)
    .orderBy("assetId")
    .orderBy("nextDueDate")
    .orderBy("id")
    .execute();
  for (const row of rows) {
    if (row.assetId !== null && row.nextDueDate !== null) next.set(row.assetId, { id: row.id, title: row.title, dueDate: row.nextDueDate, overdue: isOverdue(row.nextDueDate, today) });
  }
  return next;
}

/**
 * Tareas activas (viviendas sin archivar) previstas entre dos días, por fecha: para la portada. `from`
 * omitido: sin límite por abajo. `urgentFirst`: las de prioridad alta, delante.
 */
export async function dueTasks(ctx: HouseholdContext, filter: { propertyId?: string; from?: string; to: string; limit: number; urgentFirst?: boolean }): Promise<{ items: TaskSummary[]; total: number }> {
  const { propertyId, from, to, limit } = filter;
  let ids = ctx.db
    .selectFrom("maintenance_task")
    .innerJoin("maintenance_property", "maintenance_property.id", "maintenance_task.propertyId")
    .where("maintenance_property.archivedAt", "is", null)
    .where("maintenance_task.status", "=", "ACTIVE")
    .where("maintenance_task.nextDueDate", "<=", to);
  if (propertyId !== undefined) ids = ids.where("maintenance_task.propertyId", "=", propertyId);
  if (from !== undefined) ids = ids.where("maintenance_task.nextDueDate", ">=", from);
  const { total } = await ids.select((eb) => eb.fn.countAll<string>().as("total")).executeTakeFirstOrThrow();
  if (Number(total) === 0 || limit === 0) return { items: [], total: Number(total) };
  if (filter.urgentFirst) ids = ids.orderBy((eb) => eb.case().when("maintenance_task.priority", "=", "HIGH").then(0).else(1).end());
  const page = await ids.select("maintenance_task.id").orderBy("maintenance_task.nextDueDate").orderBy("maintenance_task.id").limit(limit).execute();
  const rows = await taskQuery(ctx.db).where("id", "in", page.map((row) => row.id)).execute();
  const items = new Map((await toSummaries(ctx, rows)).map((item) => [item.id, item]));
  // En el orden de la página, que es el de la consulta de arriba.
  return { items: page.flatMap(({ id }) => items.get(id) ?? []), total: Number(total) };
}
