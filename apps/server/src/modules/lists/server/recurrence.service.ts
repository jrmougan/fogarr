import { isDomainError, ValidationError } from "@fogarr/core/kernel";
import { comparePlainDate, todayIn, toPlainTime } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { nextRunAfter, nextRunWhenSaved, RECURRENCE_TIME } from "@fogarr/module-lists/domain/recurrence";
import type { Recurrence, RecurrenceInput, RecurrenceResult } from "@fogarr/module-lists/domain/types";
import { isVisibleToHousehold } from "@fogarr/module-lists/domain/visibility";
import { instantFromDb, type TenantDb } from "@/core/db";
import { emitFrom } from "@/core/events";
import { forEachHousehold, type HouseholdJobScope } from "@/core/jobs";
import { logger, type HouseholdContext, type JobHandler } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { recordChanges } from "@/core/sync";
import { listRef, loadListForRead, loadListForWrite } from "./access";
import { itemChanges, listChange, sectionChanges } from "./changes";
import { invalidInput, templateNotFound } from "./errors";
import { syncItemReminders } from "./item-reminders";
import { releaseAssignees } from "./items.service";
import { bumpRevision, type ListRow, type RecurrenceRow } from "./lists.repo";
import { notifyRecurrenceFull } from "./notices";
import { addTemplateItems } from "./templates.service";

// Listas recurrentes (docs/spec/03-listas.md, RF-LIS-22). La regla no se replica: guardarla no anota
// nada para la sincronización; ejecutarla cambia la lista, y eso sí. Orden de bloqueo:
// lista → plantilla → regla.

const toRecurrence = (row: RecurrenceRow): Recurrence => ({
  mode: row.mode,
  templateId: row.templateId,
  unit: row.unit,
  every: row.every,
  anchorDate: row.anchorDate,
  nextRunDate: row.nextRunDate,
  lastRunAt: instantFromDb(row.lastRunAt),
  isPaused: row.isPaused,
});

const findRule = (db: TenantDb, listId: string): Promise<RecurrenceRow | undefined> => db.selectFrom("lists_recurrence").selectAll().where("listId", "=", listId).executeTakeFirst();

export async function getRecurrence(ctx: HouseholdContext, input: { listId: string }): Promise<RecurrenceResult> {
  requirePermission(ctx, "lists.list.read");
  const list = await loadListForRead(ctx, input.listId);
  const row = await findRule(ctx.db, list.id);
  return { recurrence: row ? toRecurrence(row) : null };
}

/**
 * Fija la regla de una lista (CA1). Guardar otra vez la misma no mueve nada. La próxima fecha solo se
 * recalcula si cambia cada cuánto toca o al reanudar: pausar, o cambiar qué se hace, la conserva (CA4).
 */
export async function setRecurrence(ctx: HouseholdContext, input: RecurrenceInput & { listId: string }): Promise<RecurrenceResult> {
  requirePermission(ctx, "lists.recurrence.manage");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    const rule = {
      mode: input.mode,
      templateId: input.mode === "APPEND_TEMPLATE" ? await usableTemplate(tx, list, input.templateId ?? null) : null,
      unit: input.unit,
      every: input.every,
      anchorDate: input.anchorDate,
      isPaused: input.isPaused ?? false,
    };
    const current = await findRule(tx, list.id);
    if (current && (Object.keys(rule) as Array<keyof typeof rule>).every((field) => current[field] === rule[field])) return { recurrence: toRecurrence(current) };

    const isSameSchedule = current?.unit === rule.unit && current.every === rule.every && current.anchorDate === rule.anchorDate;
    const isResumed = current?.isPaused === true && !rule.isPaused;
    const { timezone } = ctx.household;
    const nextRunDate = current && isSameSchedule && !isResumed ? current.nextRunDate : nextRunWhenSaved(rule, todayIn(timezone, ctx.now), toPlainTime(ctx.now, timezone));
    const values = { ...rule, nextRunDate, updatedAt: ctx.now };
    const row = current
      ? await tx.updateTable("lists_recurrence").set(values).where("id", "=", current.id).returningAll().executeTakeFirstOrThrow()
      : await tx
          .insertInto("lists_recurrence")
          .values({ id: createId(), listId: list.id, ...values, createdByMemberId: ctx.member.id, createdAt: ctx.now })
          .returningAll()
          .executeTakeFirstOrThrow();
    return { recurrence: toRecurrence(row) };
  });
}

/** La plantilla de la regla, BLOQUEADA antes de escribirla: si la borran a la vez, o ya no está, o su borrado ve la regla y la pausa. */
async function usableTemplate(tx: TenantDb, list: ListRow, templateId: string | null): Promise<string> {
  if (templateId === null) throw new ValidationError("Falta la plantilla que se añade", { field: "templateId" });
  const template = await tx.selectFrom("lists_template").select(["id", "type"]).where("id", "=", templateId).forKeyShare().executeTakeFirst();
  if (!template) throw templateNotFound();
  if (template.type !== list.type) throw invalidInput("TEMPLATE_TYPE_MISMATCH", "La plantilla es de otro tipo de lista");
  return template.id;
}

/** La lista deja de repetirse. Si no se repetía, no cambia nada. */
export async function removeRecurrence(ctx: HouseholdContext, input: { listId: string }): Promise<RecurrenceResult> {
  requirePermission(ctx, "lists.recurrence.manage");
  return ctx.db.transaction(async (tx) => {
    const list = await loadListForWrite(ctx, tx, input.listId);
    await tx.deleteFrom("lists_recurrence").where("listId", "=", list.id).execute();
    return { recurrence: null };
  });
}

/** Al restaurar una lista archivada: lo que tocó mientras tanto no se ejecuta de golpe; se salta a la siguiente fecha. */
export async function skipMissedRuns(tx: TenantDb, now: Date, timeZone: string, listId: string): Promise<void> {
  const row = await findRule(tx, listId);
  if (!row || row.isPaused) return; // Al reanudarla se recalcula.
  const nextRunDate = nextRunWhenSaved(row, todayIn(timeZone, now), toPlainTime(now, timeZone));
  if (comparePlainDate(row.nextRunDate, nextRunDate) >= 0) return;
  await tx.updateTable("lists_recurrence").set({ nextRunDate, updatedAt: now }).where("id", "=", row.id).execute();
}

/**
 * Trabajo `lists.recurrence.run` (CA2, CA3): lo que toca desde las 06:00 de cada hogar. Cada lista va en
 * su transacción y falla por separado; la que falla deshace su reclamación y se reintenta en la siguiente
 * ejecución. En «Saldando cuentas» las listas siguen vivas (RF-LIS-32 CA2).
 */
export const runDueRecurrences: JobHandler = async (_payload, run) => {
  await forEachHousehold("lists", { now: run.now, signal: run.signal, statuses: ["ACTIVE", "SETTLING"] }, async (scope) => {
    const { timezone } = scope.household;
    if (toPlainTime(scope.now, timezone) < RECURRENCE_TIME) return;
    const today = todayIn(timezone, scope.now);
    const due = await scope.db
      .selectFrom("lists_recurrence")
      .innerJoin("lists_list", "lists_list.id", "lists_recurrence.listId")
      .select("lists_recurrence.listId")
      .where("lists_recurrence.isPaused", "=", false)
      .where("lists_recurrence.nextRunDate", "<=", today)
      .where("lists_list.archivedAt", "is", null)
      .orderBy("lists_recurrence.nextRunDate")
      .orderBy("lists_recurrence.id")
      .execute();
    for (const { listId } of due) {
      if (run.signal.aborted) return;
      try {
        await scope.db.transaction((tx) => runOne(scope, tx, listId, today));
      } catch (error) {
        logger.error({ householdId: scope.householdId, err: error }, "no se ha podido repetir una lista");
      }
    }
  });
};

async function runOne(scope: HouseholdJobScope, tx: TenantDb, listId: string, today: string): Promise<void> {
  const list = await tx.selectFrom("lists_list").selectAll().where("id", "=", listId).where("archivedAt", "is", null).forUpdate().executeTakeFirst();
  if (!list) return;
  // El hogar pudo archivarse o cerrarse para borrarse mientras se atendía a otras listas.
  const household = await tx.selectFrom("core_household").select("id").where("status", "in", ["ACTIVE", "SETTLING"]).where("removalDueAt", "is", null).forKeyShare().executeTakeFirst();
  const rule = household && (await findRule(tx, list.id));
  if (!rule || comparePlainDate(rule.nextRunDate, today) > 0) return;
  // Antes que la regla, como todos: si la están borrando, se espera aquí y la regla ya sale en pausa.
  if (rule.templateId !== null) await tx.selectFrom("lists_template").select("id").where("id", "=", rule.templateId).forKeyShare().execute();
  // Reclamar: solo una ejecución mueve la fecha, y tras una parada larga salta a la que aún no ha llegado.
  const claimed = await tx
    .updateTable("lists_recurrence")
    .set({ nextRunDate: nextRunAfter(rule, today), updatedAt: scope.now })
    .where("id", "=", rule.id)
    .where("isPaused", "=", false)
    .where("nextRunDate", "=", rule.nextRunDate)
    .returning(["id", "mode", "templateId"])
    .executeTakeFirst();
  if (!claimed) return;

  const source = { householdId: scope.householdId, db: tx, actor: scope.actor, now: scope.now };
  const done = claimed.mode === "RESET" ? { itemIds: await resetChecked(tx, scope.now, list), sectionIds: [] } : await appendTemplate(scope, tx, list, claimed.templateId);
  if (!done) {
    // `rule` es la de antes de mover la fecha: la del día en que no ha cabido.
    if (claimed.templateId !== null) await notifyRecurrenceFull({ ...source, actorMemberId: null }, list, rule, claimed.templateId);
    return;
  }
  await tx.updateTable("lists_recurrence").set({ lastRunAt: scope.now }).where("id", "=", claimed.id).execute();
  const { itemIds, sectionIds } = done;
  const affected = itemIds.length;
  if (affected === 0) return;

  const isReset = claimed.mode === "RESET";
  await bumpRevision(tx, list.id);
  await syncItemReminders(source, list, itemIds, { isUndone: isReset });
  await recordChanges(tx, scope, [listChange(list), ...itemChanges(itemIds, "UPSERT", list), ...sectionChanges(sectionIds, "UPSERT", list)]);
  if (isReset) await emitFrom(source, "lists.list.reset", { listId: list.id, reset: affected, source: "recurrence" });
  else for (const itemId of itemIds) await emitFrom(source, "lists.item.created", { listId: list.id, itemId });
  await emitFrom(
    source,
    "lists.recurrence.executed",
    { listId: list.id, mode: claimed.mode, affected },
    { ref: listRef(list.id), summaryKey: "lists.activity.recurrence.executed", summaryParams: { name: list.name, count: affected }, audit: isVisibleToHousehold(list) },
  );
}

/** Desmarca lo marcado (CA6: conserva a quién le toca, salvo que ya no esté en el hogar o no vea la lista; RF-LIS-15 CA2 y CA5). */
async function resetChecked(tx: TenantDb, now: Date, list: ListRow): Promise<string[]> {
  const rows = await tx
    .updateTable("lists_item")
    .set({ isChecked: false, checkedByMemberId: null, checkedAt: null, updatedAt: now })
    .where("listId", "=", list.id)
    .where("isChecked", "=", true)
    .returning("id")
    .execute();
  const itemIds = rows.map((row) => row.id);
  await releaseAssignees(tx, list, itemIds);
  return itemIds;
}

/** Los básicos que no estén pendientes. `null`: no caben en la lista, así que esta vez no se añade ninguno. */
async function appendTemplate(scope: HouseholdJobScope, tx: TenantDb, list: ListRow, templateId: string | null): Promise<{ itemIds: string[]; sectionIds: string[] } | null> {
  if (templateId === null) return null; // Sin plantilla, la regla está en pausa (`deleteTemplate`).
  try {
    return await addTemplateItems({ now: scope.now, memberId: null }, tx, list, templateId);
  } catch (error) {
    // Falla antes de escribir: la transacción sigue y la fecha avanza, o se reintentaría cada 15 minutos.
    if (isDomainError(error) && error.code === "ITEM_LIMIT_REACHED") return null;
    throw error;
  }
}
