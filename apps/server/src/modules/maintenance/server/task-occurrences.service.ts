import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { maintenanceContract } from "@fogarr/module-maintenance/contract";
import type { TaskSummary } from "@fogarr/module-maintenance/domain/types";
import { assertContact } from "@/core/contacts";
import type { TenantDb } from "@/core/db";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { completeFrom, skipFrom } from "@/core/reminders";
import { sourceOf, todayOf, type MaintenanceSource } from "./common";
import { invalid, occurrenceAlreadyClosed, taskNotActive } from "./errors";
import { interventionDetail, performedDay, recordInterventionWithCost } from "./intervention-records";
import { closeOccurrence, emitCompleted, emitSkipped } from "./task-closing";
import { checklistOf, lockTask, type TaskRow } from "./task-records";
import { currentReminder, syncRows } from "./task-reminders";
import { toSummaries, toTask } from "./task-views";

// Completar y saltar la ocurrencia que se vio (RF-MAN-20 y RF-MAN-21; apartado 8.3, regla 2).

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

/** Qué pasó con una ocurrencia ya cerrada: con intervención, se completó; sin ella, se saltó. */
async function outcomeOf(tx: TenantDb, taskId: string, occurrenceSeq: number) {
  const row = await tx
    .selectFrom("maintenance_intervention")
    .select(["id", "performedOn", "performedByMemberId", "createdByMemberId"])
    .where("taskId", "=", taskId)
    .where("taskOccurrenceSeq", "=", occurrenceSeq)
    .executeTakeFirst();
  return { intervention: row ?? null, data: { outcome: row ? ("COMPLETED" as const) : ("SKIPPED" as const), interventionId: row?.id ?? null, performedOn: row?.performedOn ?? null, performedByMemberId: row?.performedByMemberId ?? null } };
}

/** La ocurrencia no puede ser una que la tarea aún no ha tenido, y la actual tiene que estar activa. */
function assertCurrent(row: TaskRow, occurrenceSeq: number): void {
  if (occurrenceSeq > row.occurrenceSeq) throw invalid("occurrenceSeq", "La tarea no ha llegado a esa ocurrencia");
  if (row.status !== "ACTIVE") throw taskNotActive();
}

/**
 * Cierra el recordatorio de la ocurrencia que se acaba de cerrar, que es lo ÚNICO que mueve el
 * turno. Si el núcleo ya lo había cerrado igual (su evento está por llegar y no hará nada), vale;
 * si lo cerró de la otra forma, esa ganó: 409 y se deshace todo.
 */
async function closeReminder(source: MaintenanceSource, row: TaskRow, kind: "complete" | "skip", on: string): Promise<void> {
  const record = await currentReminder(source, row);
  if (record.status === "PENDING") {
    await (kind === "complete" ? completeFrom(source, record.id, { completedOn: on }) : skipFrom(source, record.id));
  } else if (record.status !== (kind === "complete" ? "DONE" : "SKIPPED")) {
    throw occurrenceAlreadyClosed({ outcome: record.status === "DONE" ? "COMPLETED" : "SKIPPED", interventionId: null, performedOn: record.completedOn, performedByMemberId: record.completedByMemberId });
  }
}

export async function completeTask(ctx: HouseholdContext, input: In["tasks"]["complete"], t: Translate): Promise<Out["tasks"]["complete"]> {
  requirePermission(ctx, "maintenance.task.complete");
  if (input.cost) requirePermission(ctx, "maintenance.intervention.readCosts");
  const performedOn = performedDay(ctx, input.performedOn ?? todayOf(ctx));
  const performedByMemberId = input.performedByMemberId === undefined ? ctx.member.id : input.performedByMemberId;
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    const source = sourceOf(ctx, tx);
    // Dos personas a la vez: la segunda espera aquí y ve la ocurrencia ya cerrada.
    const row = await lockTask(tx, input.taskId);
    if (input.occurrenceSeq < row.occurrenceSeq) {
      const { intervention, data } = await outcomeOf(tx, row.id, input.occurrenceSeq);
      // El reintento de quien ya la completó ese día: lo mismo que la primera vez.
      if (!intervention || intervention.createdByMemberId !== ctx.member.id || intervention.performedOn !== performedOn) throw occurrenceAlreadyClosed(data);
      return { intervention: await withoutCost(inTx, intervention.id, t), task: await summaryOf(inTx, row), expenseNotCreated: null };
    }
    assertCurrent(row, input.occurrenceSeq);
    if (input.contactId !== undefined) await assertContact(inTx, input.contactId);

    const closed = await closeOccurrence(source, row, { kind: "complete", on: performedOn });
    // Los pasos que la tarea ya no tiene (se editó después de verla) no se guardan, ni impiden completar.
    const marked = new Set(input.checklistDone ?? []);
    const { id: interventionId, cost } = await recordInterventionWithCost(
      ctx,
      tx,
      {
        kind: "TASK_COMPLETION",
        title: row.title,
        propertyId: row.propertyId,
        assetId: row.assetId,
        taskId: row.id,
        taskOccurrenceSeq: row.occurrenceSeq,
        performedOn,
        performedByMemberId,
        contactId: input.contactId ?? null,
        notes: input.notes ?? null,
        checklistDone: checklistOf(row).filter((step) => marked.has(step.id)),
        durationMinutes: input.durationMinutes ?? null,
        ...(input.invoiceAttachmentIds ? { invoiceAttachmentIds: input.invoiceAttachmentIds } : {}),
        ...(input.photoAttachmentIds ? { photoAttachmentIds: input.photoAttachmentIds } : {}),
        ...(input.cost ? { cost: input.cost } : {}),
      },
      t,
    );
    await closeReminder(source, row, "complete", performedOn);
    await syncRows(source, [closed]);
    await emitCompleted(source, closed, { interventionId, performedOn, performedByMemberId });
    // El coste recién registrado trae el aviso de por qué no se creó su gasto (RF-NUC-129).
    return { intervention: await withoutCost(inTx, interventionId, t), task: await summaryOf(inTx, closed), expenseNotCreated: cost?.warning?.reason ?? null };
  });
}

export async function skipTask(ctx: HouseholdContext, input: In["tasks"]["skip"], _t: Translate): Promise<Out["tasks"]["skip"]> {
  requirePermission(ctx, "maintenance.task.complete");
  return ctx.db.transaction(async (tx) => {
    const source = sourceOf(ctx, tx);
    const row = await lockTask(tx, input.taskId);
    if (input.occurrenceSeq < row.occurrenceSeq) throw occurrenceAlreadyClosed((await outcomeOf(tx, row.id, input.occurrenceSeq)).data);
    assertCurrent(row, input.occurrenceSeq);
    const today = todayOf(ctx);
    const closed = await closeOccurrence(source, row, { kind: "skip", on: today });
    await closeReminder(source, row, "skip", today);
    await syncRows(source, [closed]);
    await emitSkipped(source, closed, row.occurrenceSeq, input.reason);
    return toTask({ ...ctx, db: tx }, closed);
  });
}

const summaryOf = async (ctx: HouseholdContext, row: TaskRow) => (await toSummaries(ctx, [row]))[0] as TaskSummary;

/** La respuesta de completar se guarda para repetirla: no lleva el coste entero (ver el contrato). */
async function withoutCost(ctx: HouseholdContext, id: string, t: Translate) {
  const { cost: _cost, ...intervention } = await interventionDetail(ctx, id, t);
  return intervention;
}
