import type { InferContractRouterInputs, InferContractRouterOutputs } from "@orpc/contract";
import type { Reminder } from "@fogarr/core/contract";
import type { Chore, maintenanceContract } from "@fogarr/module-maintenance/contract";
import { CHORE_REMINDER_KIND, choreDedupeKey } from "@fogarr/module-maintenance/domain/chores";
import { ConflictError, DomainError, type EntityRef } from "@fogarr/core/kernel";
import { toPlainDate } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { cancelFor, lastDoneOfType, listReminders, lockPendingOf, pendingOfType, upsert, type ReminderRecord } from "@/core/reminders";
import { removeRotation, upsertRotation } from "@/core/rotations";
import { invalid, notFound } from "./errors";

// «Tareas del hogar» (RF-MAN-61 a RF-MAN-65): lo cotidiano (basura, limpieza, lavadoras). Cada una
// ES una serie de recordatorios del núcleo, sin tabla propia: aquí solo se declara. Marcarlas,
// omitirlas, mover el turno y saltar la que nadie hizo es del núcleo (`core.reminders.*` y su
// trabajo). Sin vivienda, elemento, historial ni coste. Con el hogar archivado están en pausa, como
// todo recordatorio, y no salen (RF-NUC-86).

type In = InferContractRouterInputs<typeof maintenanceContract>;
type Out = InferContractRouterOutputs<typeof maintenanceContract>;

/** Por hogar: así la lista cabe siempre en una página. */
export const MAX_CHORES = 100;
export const CHORE_TYPE = { moduleId: "maintenance", entityType: "chore" } as const;
const choreRef = (id: string): EntityRef => ({ ...CHORE_TYPE, entityId: id });

class ChoreLimitError extends DomainError {
  readonly status = 422;
  readonly code = "CHORE_LIMIT_REACHED";
}

async function toChores(ctx: HouseholdContext, reminders: readonly Reminder[]): Promise<Chore[]> {
  const withId = reminders.flatMap((reminder) => (reminder.ref ? [{ id: reminder.ref.entityId, reminder }] : []));
  const last = await lastDoneOfType(ctx.db, CHORE_TYPE, withId.map((item) => item.id));
  return withId.map(({ id, reminder }) => ({
    id,
    reminder,
    lastCompletedOn: last.get(id)?.completedOn ?? null,
    lastCompletedByMemberId: last.get(id)?.completedByMemberId ?? null,
    canUpdate: ctx.can("maintenance.chore.manage"),
  }));
}

/** Las pendientes, por vencimiento; con `until`, solo las que vencen ese día o antes. */
export async function pendingChores(ctx: HouseholdContext, t: Translate, filter: { until?: string; choreId?: string } = {}): Promise<Chore[]> {
  const { items } = await listReminders(ctx, { refModule: CHORE_TYPE.moduleId, refType: CHORE_TYPE.entityType, refId: filter.choreId, to: filter.until, limit: MAX_CHORES }, { translate: t });
  return toChores(ctx, items);
}

async function choreDetail(ctx: HouseholdContext, choreId: string, t: Translate): Promise<Chore> {
  const [chore] = await pendingChores(ctx, t, { choreId });
  if (!chore) throw notFound("Tarea del hogar");
  return chore;
}

export async function listChores(ctx: HouseholdContext, _input: unknown, t: Translate): Promise<Out["chores"]["list"]> {
  requirePermission(ctx, "maintenance.task.read");
  return { items: await pendingChores(ctx, t), nextCursor: null };
}

export async function getChore(ctx: HouseholdContext, input: In["chores"]["get"], t: Translate): Promise<Out["chores"]["get"]> {
  requirePermission(ctx, "maintenance.task.read");
  return choreDetail(ctx, input.choreId, t);
}

const instant = (value: string | undefined) => (value === undefined ? undefined : new Date(value));

type Rotation = NonNullable<In["chores"]["create"]["rotation"]>;

/** Declara el turno. `DAY` y `WEEK` parten por defecto del día en que vence. */
async function saveRotation(ctx: HouseholdContext, tx: TenantDb, ref: EntityRef, rotation: Rotation, due: { dueDate?: string | null | undefined; dueAt?: Date | null | undefined }): Promise<string> {
  const { mode, memberIds } = rotation;
  const dueDay = due.dueAt ? toPlainDate(due.dueAt, ctx.household.timezone) : (due.dueDate ?? undefined);
  const saved = await upsertRotation(ctx, ref, { mode, memberIds, anchorDate: mode === "OCCURRENCE" ? undefined : (rotation.anchorDate ?? dueDay) }, { tx });
  return saved.id;
}

/**
 * Crea una tarea del hogar. Con `options.id` (el que MCP deriva de su `idempotencyKey`), repetir el
 * alta devuelve la que ya se creó. Sin antelaciones, avisa solo el día (y la hora) en que toca.
 */
export async function createChore(ctx: HouseholdContext, input: In["chores"]["create"], t: Translate, options: { id?: string | undefined } = {}): Promise<Out["chores"]["create"]> {
  requirePermission(ctx, "maintenance.chore.manage");
  const id = options.id ?? createId();
  const ref = choreRef(id);
  return ctx.db.transaction(async (tx) => {
    const inTx = { ...ctx, db: tx };
    // Toma el turno de los recordatorios: dos altas a la vez no pasan las dos del límite.
    const existing = await lockPendingOf(tx, ref);
    if (existing) {
      if (existing.createdByMemberId !== ctx.member.id || existing.title !== input.title) throw new ConflictError("Ese identificador ya está en uso");
      return choreDetail(inTx, id, t);
    }
    if ((await pendingOfType(tx, CHORE_TYPE)).length >= MAX_CHORES) throw new ChoreLimitError("El hogar ha alcanzado el máximo de tareas del hogar", { limit: MAX_CHORES });
    const due = { dueDate: input.dueDate, dueAt: instant(input.dueAt) };
    if ((due.dueDate === undefined) === (due.dueAt === undefined)) throw invalid("dueDate", "Indica una fecha o una fecha y hora, no las dos");
    const rotationId = input.rotation ? await saveRotation(ctx, tx, ref, input.rotation, due) : undefined;
    await upsert(
      ctx,
      {
        ref,
        kind: CHORE_REMINDER_KIND,
        dedupeKey: choreDedupeKey(id),
        title: input.title,
        notes: input.notes ?? undefined,
        ...due,
        recurrence: input.recurrence,
        leadTimes: input.leadTimes ?? [],
        assigneeMemberIds: input.assigneeMemberIds,
        rotationId,
        missedPolicy: input.missedPolicy ?? "SKIP",
        showInCalendar: input.showInCalendar ?? false,
      },
      { tx },
    );
    await emit(ctx, "maintenance.chore.created", { choreId: id }, { tx, ref, summaryParams: { title: input.title } });
    return choreDetail(inTx, id, t);
  });
}

const sameDue = (record: ReminderRecord, due: { dueDate?: string | null | undefined; dueAt?: Date | null | undefined }) =>
  (due.dueDate ?? null) === record.dueDate && (due.dueAt?.getTime() ?? null) === (record.dueAt?.getTime() ?? null);

/**
 * Cambia lo enviado. Al quitar el turno, se queda como asignado quien lo tenía (o los que se
 * envíen), como en los recordatorios manuales. Poner turno quita a los asignados fijos.
 */
export async function updateChore(ctx: HouseholdContext, input: In["chores"]["update"], t: Translate): Promise<Out["chores"]["update"]> {
  requirePermission(ctx, "maintenance.chore.manage");
  const ref = choreRef(input.choreId);
  return ctx.db.transaction(async (tx) => {
    const current = await lockPendingOf(tx, ref);
    if (!current) throw notFound("Tarea del hogar");
    const moved = input.dueDate !== undefined || input.dueAt !== undefined;
    const due = moved ? { dueDate: input.dueDate, dueAt: instant(input.dueAt) } : { dueDate: current.dueDate ?? undefined, dueAt: current.dueAt ?? undefined };
    if ((due.dueDate === undefined) === (due.dueAt === undefined)) throw invalid("dueDate", "Indica una fecha o una fecha y hora, no las dos");

    let rotationId = current.rotationId ?? undefined;
    if (input.rotation === null && rotationId !== undefined) {
      await removeRotation(ctx, ref, { tx });
      rotationId = undefined;
    } else if (input.rotation) {
      rotationId = await saveRotation(ctx, tx, ref, input.rotation, due);
    }
    const title = input.title ?? current.title ?? "";
    const record = await upsert(
      ctx,
      {
        ref,
        kind: CHORE_REMINDER_KIND,
        dedupeKey: choreDedupeKey(input.choreId),
        title,
        notes: (input.notes === undefined ? current.notes : input.notes) ?? undefined,
        ...due,
        recurrence: input.recurrence ?? current.recurrence ?? undefined,
        leadTimes: input.leadTimes ?? current.leadTimes,
        assigneeMemberIds: input.assigneeMemberIds ?? (rotationId === undefined ? current.assigneeMemberIds : []),
        rotationId,
        missedPolicy: input.missedPolicy ?? current.missedPolicy,
        showInCalendar: input.showInCalendar ?? current.showInCalendar,
      },
      { tx },
    );
    // El núcleo no hace retroceder una serie a una vez ya cerrada: se dice, en vez de callarlo.
    if (moved && !sameDue(record, due)) throw invalid(input.dueAt === undefined ? "dueDate" : "dueAt", "La de ese día ya está hecha u omitida");
    await emit(ctx, "maintenance.chore.updated", { choreId: input.choreId }, { tx, ref, summaryParams: { title } });
    return choreDetail({ ...ctx, db: tx }, input.choreId, t);
  });
}

/** Deja de repetirla (RF-MAN-61): cancela lo pendiente y quita el turno; lo ya hecho sigue en el historial de recordatorios. */
export async function removeChore(ctx: HouseholdContext, input: In["chores"]["remove"], _t: Translate): Promise<Out["chores"]["remove"]> {
  requirePermission(ctx, "maintenance.chore.manage");
  const ref = choreRef(input.choreId);
  await ctx.db.transaction(async (tx) => {
    const current = await lockPendingOf(tx, ref);
    if (!current) throw notFound("Tarea del hogar");
    await cancelFor(ctx, ref, undefined, { tx });
    await removeRotation(ctx, ref, { tx });
    await emit(ctx, "maintenance.chore.deleted", { choreId: input.choreId }, { tx, ref, summaryParams: { title: current.title ?? "" } });
  });
  return { id: input.choreId, deleted: true };
}
