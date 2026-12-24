import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";
import { toPage, type TenantDb } from "@/core/db";
import { assertContact } from "@/core/contacts";
import { emit, type EmitOptions } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelForFrom } from "@/core/reminders";
import { removeRotationFrom } from "@/core/rotations";
import { sourceOf } from "./common";
import { invalid, taskAlreadyActive, taskNotActive } from "./errors";
import { assertRoom, usableAsset, usableProperty } from "./property-refs";
import { forgetAssigned, resolveAssignment } from "./task-assignment";
import { absorbCoreClosing, isClosed } from "./task-closing";
import { insertTask, withStepIds } from "./task-create";
import { loadTask, lockTask, recurrenceOf, TASK_COLUMNS, taskQuery, taskRef, type TaskRow } from "./task-records";
import { currentReminder, syncRows } from "./task-reminders";
import { rotationsOf, toSummaries, toTask } from "./task-views";
import { templatesByKey, templateTexts } from "./template-records";

// Tareas de mantenimiento (RF-MAN-18 a RF-MAN-31): alta, consulta y borrado, y mover la fecha,
// pausar y reanudar. Editarlas está en `task-update.ts`; completarlas y saltarlas, en
// `task-occurrences.service.ts`. Toda escritura deja el recordatorio como debe estar en su misma
// transacción.

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

export { updateTask } from "./task-update";

/** Con `limit` ya convertido a número por el contrato. */
type ListInput = Omit<In["tasks"]["list"], "limit"> & { limit?: number | undefined };

/** Tareas que ve el filtro «de este miembro»: suyas, por turnos si le toca ahora, o de cualquiera. */
async function turnTaskIds(ctx: HouseholdContext, memberId: string): Promise<string[]> {
  const rows = await ctx.db.selectFrom("maintenance_task").select(["id", "assigneeMode"]).where("assigneeMode", "=", "ROTATION").where("status", "<>", "ARCHIVED").execute();
  const rotations = await rotationsOf(ctx, rows);
  // Un turno sin nadie que pueda tenerlo es una tarea sin asignar.
  return rows.filter((row) => (rotations.get(row.id)?.todayMemberId ?? memberId) === memberId).map((row) => row.id);
}

/**
 * Por fecha prevista, y al final las que no tienen (en pausa o terminadas). El cursor es el `id` de
 * la última: no usa `keysetPage` porque la fecha puede ser nula. Las de una vivienda archivada solo
 * salen si se pide esa vivienda.
 */
export async function listTasks(ctx: HouseholdContext, input: ListInput, _t: Translate): Promise<Out["tasks"]["list"]> {
  requirePermission(ctx, "maintenance.task.read");
  const status = input.status ?? "ACTIVE";
  let query = taskQuery(ctx.db);
  query = status === "ALL" ? query.where("status", "<>", "ARCHIVED") : query.where("status", "=", status);
  if (input.propertyId !== undefined) query = query.where("propertyId", "=", input.propertyId);
  else query = query.where("propertyId", "in", (eb) => eb.selectFrom("maintenance_property").select("id").where("archivedAt", "is", null));
  if (input.assetId !== undefined) query = query.where("assetId", "=", input.assetId);
  const { roomId, dueBefore, cursor } = input;
  if (roomId !== undefined) {
    // La tarea de un elemento está donde esté el elemento, salvo que diga otra estancia.
    query = query.where((eb) =>
      eb.or([eb("roomId", "=", roomId), eb.and([eb("roomId", "is", null), eb("assetId", "in", eb.selectFrom("maintenance_asset").select("id").where("roomId", "=", roomId))])]),
    );
  }
  if (dueBefore !== undefined) query = query.where("nextDueDate", "<=", dueBefore);
  if (input.priority !== undefined) query = query.where("priority", "=", input.priority);
  if (input.assigneeMemberId !== undefined) {
    const memberId = input.assigneeMemberId === "me" ? ctx.member.id : input.assigneeMemberId;
    const turns = await turnTaskIds(ctx, memberId);
    query = query.where((eb) =>
      eb.or([
        eb("assigneeMode", "=", "ANYONE"),
        eb.and([eb("assigneeMode", "=", "FIXED"), eb("id", "in", eb.selectFrom("maintenance_task_assignee").select("taskId").where("memberId", "=", memberId))]),
        ...(turns.length > 0 ? [eb("id", "in", turns)] : []),
      ]),
    );
  }
  if (cursor !== undefined) {
    const last = await ctx.db.selectFrom("maintenance_task").select(["id", "nextDueDate"]).where("id", "=", cursor).executeTakeFirst();
    if (!last) return { items: [], nextCursor: null };
    const { nextDueDate } = last;
    query = query.where((eb) =>
      nextDueDate === null
        ? eb.and([eb("nextDueDate", "is", null), eb("id", ">", last.id)])
        : eb.or([eb("nextDueDate", ">", nextDueDate), eb.and([eb("nextDueDate", "=", nextDueDate), eb("id", ">", last.id)]), eb("nextDueDate", "is", null)]),
    );
  }
  const rows = await query
    .orderBy("nextDueDate", (order) => order.asc().nullsLast())
    .orderBy("id")
    .limit((input.limit ?? DEFAULT_PAGE_LIMIT) + 1)
    .execute();
  const page = toPage(rows, input, (row) => row);
  return { items: await toSummaries(ctx, page.items), nextCursor: page.nextCursor };
}

export async function getTask(ctx: HouseholdContext, input: In["tasks"]["get"], _t: Translate): Promise<Out["tasks"]["get"]> {
  requirePermission(ctx, "maintenance.task.read");
  return toTask(ctx, await loadTask(ctx.db, input.taskId));
}

/**
 * Crea una tarea, en blanco o desde plantilla: de la plantilla se COPIAN los valores que no se
 * envían, con sus textos ya traducidos, y desde entonces es independiente (RF-MAN-23 c).
 */
export async function createTask(ctx: HouseholdContext, input: In["tasks"]["create"], t: Translate): Promise<Out["tasks"]["create"]> {
  requirePermission(ctx, "maintenance.task.create");
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const template = input.templateKey === undefined ? null : ((await templatesByKey(tx, [input.templateKey])).get(input.templateKey) ?? null);
    if (input.templateKey !== undefined && template === null) throw invalid("templateKey", "La plantilla no existe");
    const texts = template ? templateTexts(template, t) : null;
    const title = input.title ?? texts?.title;
    if (title === undefined) throw invalid("title", "La tarea necesita un título");

    const asset = input.assetId ? await usableAsset(ctx, tx, input.assetId) : null;
    const property = await usableProperty(ctx, tx, input.propertyId ?? asset?.propertyId);
    if (asset && asset.propertyId !== property.id) throw invalid("assetId", "El elemento no es de esa vivienda");
    if (input.roomId) await assertRoom(tx, input.roomId, property.id);
    if (input.contactId) await assertContact(inTx, input.contactId);
    const recurrence = input.recurrence === undefined ? (template ? recurrenceOf(template) : null) : input.recurrence;

    const row = await insertTask(ctx, tx, {
      title,
      propertyId: property.id,
      assetId: asset?.id ?? null,
      roomId: input.roomId ?? null,
      templateKey: template?.key ?? null,
      description: input.description === undefined ? (texts?.description ?? null) : input.description,
      checklist: withStepIds(input.checklist ?? texts?.checklist ?? []),
      supplies: input.supplies ?? texts?.supplies ?? [],
      recurrence,
      dueDate: input.dueDate,
      leadTimes: input.leadTimes ?? [],
      priority: input.priority ?? "NORMAL",
      estimatedMinutes: input.estimatedMinutes === undefined ? (template?.estimatedMinutes ?? null) : input.estimatedMinutes,
      requiresProfessional: input.requiresProfessional ?? template?.requiresProfessional ?? false,
      contactId: input.contactId ?? null,
      assignment: await resolveAssignment(tx, input, recurrence !== null),
    });
    return toTask(inTx, row);
  });
}

type Verb = "rescheduled" | "paused" | "resumed";

/** Cambia una tarea bloqueada, sincroniza su recordatorio y anota `maintenance.task.updated`. */
async function change(ctx: HouseholdContext, tx: TenantDb, row: TaskRow, verb: Verb, values: Partial<Pick<TaskRow, "status" | "nextDueDate" | "anchorDate" | "seriesDate">>) {
  const changed = await tx
    .updateTable("maintenance_task")
    .set({ ...values, updatedAt: ctx.now })
    .where("id", "=", row.id)
    .returning(TASK_COLUMNS)
    .executeTakeFirstOrThrow();
  await syncRows(sourceOf(ctx, tx), [changed]);
  const options: EmitOptions = { ref: taskRef(row.id), summaryKey: `maintenance.activity.task.${verb}`, summaryParams: { title: row.title }, changes: { nextDueDate: { from: row.nextDueDate, to: changed.nextDueDate } } };
  await emit(ctx, "maintenance.task.updated", { taskId: row.id }, { ...options, tx });
  return toTask({ ...ctx, db: tx }, changed);
}

/** Cambia SOLO la fecha prevista: la serie de un calendario fijo sigue en su sitio (RF-MAN-21 b). */
export async function rescheduleTask(ctx: HouseholdContext, input: In["tasks"]["reschedule"], _t: Translate): Promise<Out["tasks"]["reschedule"]> {
  requirePermission(ctx, "maintenance.task.update");
  return ctx.db.transaction(async (tx) => {
    const row = await lockTask(tx, input.taskId);
    if (row.status !== "ACTIVE") throw taskNotActive();
    if (row.nextDueDate === input.dueDate) return toTask({ ...ctx, db: tx }, row);
    // Marcada en el núcleo hace un instante, con su evento por llegar: ya no hay qué posponer.
    if (isClosed(await currentReminder(sourceOf(ctx, tx), row))) throw taskNotActive();
    return change(ctx, tx, row, "rescheduled", { nextDueDate: input.dueDate });
  });
}

export async function pauseTask(ctx: HouseholdContext, input: In["tasks"]["pause"], _t: Translate): Promise<Out["tasks"]["pause"]> {
  requirePermission(ctx, "maintenance.task.update");
  return ctx.db.transaction(async (tx) => {
    const locked = await lockTask(tx, input.taskId);
    if (locked.status !== "ACTIVE") throw taskNotActive();
    // Si el núcleo ya la marcó como hecha, primero se anota: en pausa, su evento no haría nada.
    const source = sourceOf(ctx, tx);
    const record = await currentReminder(source, locked);
    const row = isClosed(record) ? await absorbCoreClosing(source, locked, record) : locked;
    if (row.status !== "ACTIVE") return toTask({ ...ctx, db: tx }, row);
    return change(ctx, tx, row, "paused", { status: "PAUSED", nextDueDate: null });
  });
}

/** Reanuda una tarea en pausa o ya terminada. La fecha nueva empieza una serie nueva; el turno no se mueve. */
export async function resumeTask(ctx: HouseholdContext, input: In["tasks"]["resume"], _t: Translate): Promise<Out["tasks"]["resume"]> {
  requirePermission(ctx, "maintenance.task.update");
  return ctx.db.transaction(async (tx) => {
    const row = await lockTask(tx, input.taskId);
    if (row.status === "ACTIVE") throw taskAlreadyActive();
    await usableProperty(ctx, tx, row.propertyId);
    if (row.assetId !== null) await usableAsset(ctx, tx, row.assetId);
    return change(ctx, tx, row, "resumed", { status: "ACTIVE", nextDueDate: input.dueDate, anchorDate: input.dueDate, seriesDate: input.dueDate });
  });
}

/** Borra la tarea con sus asignados, su turno y sus recordatorios. Sus intervenciones se conservan. */
export async function removeTask(ctx: HouseholdContext, input: In["tasks"]["remove"], _t: Translate): Promise<Out["tasks"]["remove"]> {
  requirePermission(ctx, "maintenance.task.delete");
  return ctx.db.transaction(async (tx) => {
    const row = await lockTask(tx, input.taskId);
    const source = sourceOf(ctx, tx);
    await cancelForFrom(source, taskRef(row.id));
    await removeRotationFrom(source, taskRef(row.id));
    await forgetAssigned(tx, row.id);
    await tx.deleteFrom("maintenance_task").where("id", "=", row.id).execute();
    await emit(ctx, "maintenance.task.deleted", { taskId: row.id }, { tx, ref: taskRef(row.id), summaryParams: { title: row.title } });
    return { id: row.id, deleted: true as const };
  });
}

