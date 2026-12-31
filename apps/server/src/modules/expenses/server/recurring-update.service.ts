import { NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { isPlainDate, todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { editedAnchor, resumeDate } from "@fogarr/module-expenses/domain/recurring";
import type { RecurringSeries, RecurringUpdateInput } from "@fogarr/module-expenses/domain/types";
import { instantFromDb, type TenantDb } from "@/core/db";
import { emit, type ActivityChanges } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, goneCategory, requireActiveHousehold } from "./errors";
import { lockActiveMembers } from "./locks";
import { validSeriesContent, validSeriesTexts } from "./recurring-recreate.service";
import { findSeriesParts, insertSeriesParts, loadSeries, lockSeriesRow, nextVersion, seriesRef, type SeriesContent, type SeriesRow } from "./recurring.service";

// Editar, pausar y reanudar una serie (docs/spec/02-gastos.md, RF-GAS-52). Solo cambia lo que la
// serie aún no ha creado: los gastos ya creados y sus asientos no se tocan.

/**
 * Bloquea la serie, viva, y ejecuta `run` en la misma transacción. El hogar y los miembros van
 * antes que la serie, como en el trabajo que crea las ocurrencias: o él espera y la encuentra ya
 * cambiada, o aquí se lee la fecha que él dejó.
 */
async function withLiveSeries(ctx: HouseholdContext, seriesId: string, run: (tx: TenantDb, row: SeriesRow) => Promise<void>): Promise<RecurringSeries> {
  return ctx.db.transaction(async (tx) => {
    await lockActiveMembers(tx);
    const row = await lockSeriesRow(tx, seriesId);
    if (!row) throw new NotFoundError("Serie no encontrada");
    if (row.status === "ENDED") throw new PolicyError("SERIES_ENDED", "La serie ya está terminada");
    await run(tx, row);
    const [series] = await loadSeries(ctx, tx, [seriesId]);
    if (!series) throw new Error("La serie recién escrita no aparece");
    return series;
  });
}

/** Sin marca de fallo: el trabajo la vuelve a intentar y, si falla otra vez, avisa otra vez (RF-GAS-51 CA13). */
const NO_FAILURE = { failureCode: null, failedAt: null, failureNotifiedAt: null } as const;

/** Última fecha en la que puede haber gasto; nunca anterior a la próxima (para eso, terminar la serie). */
function validEndDate(value: string | null | undefined, nextRunDate: PlainDate): PlainDate | null {
  if (value === undefined || value === null) return null;
  if (!isPlainDate(value) || value < nextRunDate) throw new ExpenseInputError("INVALID_END_DATE", "La fecha de fin no puede ser anterior a la próxima fecha de la serie");
  return value;
}

/** ¿Reparte la serie igual que ahora? Con «todos» no guarda partes. */
async function sameSplit(tx: TenantDb, row: SeriesRow, content: SeriesContent): Promise<boolean> {
  if (row.allParticipants !== content.allParticipants || row.splitStrategy !== content.splitStrategy) return false;
  if (row.allParticipants) return true;
  // Con importes fijos, lo tecleado es la propia parte (una serie nacida de un ticket no lo guarda).
  const key = (parts: ReadonlyArray<{ memberId: string; amountCents: number | null; inputValue: number | null }>) =>
    JSON.stringify(parts.map((part) => [part.memberId, part.amountCents, content.splitStrategy === "CUSTOM" ? null : part.inputValue]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)));
  return key(await findSeriesParts(tx, [row.id])) === key(content.parts);
}

/**
 * Cambia el contenido, la regla y la fecha de fin de una serie (`contract.expenses.recurring.update`).
 * La próxima fecha NO se mueve: con otra regla, se cuenta desde ella. Si la serie ha cambiado desde
 * que se cargó, 409 `SERIES_CONFLICT`; si no cambia nada, no se escribe ni se anota nada.
 */
export async function updateSeries(ctx: HouseholdContext, input: RecurringUpdateInput & { seriesId: string }): Promise<RecurringSeries> {
  requirePermission(ctx, "expenses.recurring.manage");
  requireActiveHousehold(ctx);
  const { rule, ...texts } = validSeriesTexts(ctx, input);

  return withLiveSeries(ctx, input.seriesId, async (tx, row) => {
    if (new Date(input.expectedUpdatedAt).getTime() !== row.updatedAt.getTime()) {
      throw new PolicyError("SERIES_CONFLICT", "La serie ha cambiado desde que se cargó", { updatedAt: instantFromDb(row.updatedAt) });
    }
    const endDate = validEndDate(input.endDate, row.nextRunDate);
    const content = await validSeriesContent(ctx, tx, input, texts, row);
    const splitStrategy = content.splitStrategy as SeriesRow["splitStrategy"];

    const anchor = editedAnchor(row, rule);
    const changes: ActivityChanges = {};
    const track = (field: string, from: unknown, to: unknown) => {
      if (from !== to) changes[field] = { from, to };
    };
    track("description", row.description, content.description);
    track("amountCents", row.amountCents, content.amountCents);
    track("categoryId", row.categoryId, content.categoryId);
    track("paidByMemberId", row.paidByMemberId, content.paidByMemberId);
    track("splitStrategy", row.splitStrategy, splitStrategy);
    track("unit", row.unit, rule.unit);
    track("every", row.every, rule.every);
    track("endDate", row.endDate, endDate);
    const splitChanged = !(await sameSplit(tx, row, content));
    const tagsChanged = JSON.stringify([...content.tagIds].sort()) !== JSON.stringify([...row.tagIds].sort());
    if (Object.keys(changes).length === 0 && !splitChanged && !tagsChanged && content.notes === row.notes) return;

    await tx
      .updateTable("expenses_recurring_series")
      .set({
        description: content.description,
        amountCents: content.amountCents,
        categoryId: content.categoryId,
        paidByMemberId: content.paidByMemberId,
        splitStrategy,
        allParticipants: content.allParticipants,
        notes: content.notes,
        tagIds: [...content.tagIds],
        ...rule,
        ...anchor,
        ...(anchor.startDate === row.startDate ? {} : { firstDate: row.firstDate ?? row.startDate }),
        endDate,
        ...NO_FAILURE,
        updatedAt: nextVersion(row.updatedAt, ctx.now),
      })
      .where("id", "=", row.id)
      .execute()
      .catch(goneCategory);
    if (splitChanged) {
      await tx.deleteFrom("expenses_recurring_split").where("seriesId", "=", row.id).execute();
      if (!content.allParticipants) await insertSeriesParts(tx, row.id, content.parts, ctx.now);
    }
    await emit(ctx, "expenses.recurringSeries.updated", { seriesId: row.id }, { tx, ref: seriesRef(row.id), summaryParams: { description: content.description }, changes });
  });
}

/**
 * Pausa una serie (`contract.expenses.recurring.pause`): lo que toque mientras tanto no se crea ni se
 * recupera (CA1). Es una acción de intención: repetirla no falla ni deja rastro.
 */
export async function pauseSeries(ctx: HouseholdContext, input: { seriesId: string }): Promise<RecurringSeries> {
  requirePermission(ctx, "expenses.recurring.manage");
  requireActiveHousehold(ctx);
  return withLiveSeries(ctx, input.seriesId, async (tx, row) => {
    if (row.status === "PAUSED") return;
    await tx
      .updateTable("expenses_recurring_series")
      .set({ status: "PAUSED", ...NO_FAILURE, updatedAt: nextVersion(row.updatedAt, ctx.now) })
      .where("id", "=", row.id)
      .execute();
    await emit(
      ctx,
      "expenses.recurringSeries.updated",
      { seriesId: row.id },
      { tx, ref: seriesRef(row.id), summaryKey: "expenses.activity.recurringSeries.paused", summaryParams: { description: row.description }, changes: { status: { from: "ACTIVE", to: "PAUSED" } } },
    );
  });
}

/**
 * Reanuda una serie pausada (`contract.expenses.recurring.resume`) en su primera fecha de hoy en
 * adelante. Si su fecha de fin ya no deja ninguna, 409 `SERIES_PAST_END`: hay que cambiarla antes.
 * También es de intención.
 */
export async function resumeSeries(ctx: HouseholdContext, input: { seriesId: string }): Promise<RecurringSeries> {
  requirePermission(ctx, "expenses.recurring.manage");
  requireActiveHousehold(ctx);
  return withLiveSeries(ctx, input.seriesId, async (tx, row) => {
    if (row.status === "ACTIVE") return;
    // La que aún crea killbill también avanza: cada importación vuelve a poner su fecha, y sin otra importación
    // (`--finalize --skip-import`) no se crearía lo que tocó durante la pausa.
    const nextRunDate = resumeDate(row, todayIn(ctx.household.timezone, ctx.now));
    if (nextRunDate === null) throw new PolicyError("SERIES_PAST_END", "La fecha de fin de la serie ya ha pasado");
    const changes: ActivityChanges = { status: { from: "PAUSED", to: "ACTIVE" } };
    if (nextRunDate !== row.nextRunDate) changes["nextRunDate"] = { from: row.nextRunDate, to: nextRunDate };
    await tx
      .updateTable("expenses_recurring_series")
      .set({ status: "ACTIVE", nextRunDate, updatedAt: nextVersion(row.updatedAt, ctx.now) })
      .where("id", "=", row.id)
      .execute();
    await emit(
      ctx,
      "expenses.recurringSeries.updated",
      { seriesId: row.id },
      { tx, ref: seriesRef(row.id), summaryKey: "expenses.activity.recurringSeries.resumed", summaryParams: { description: row.description }, changes },
    );
  });
}
