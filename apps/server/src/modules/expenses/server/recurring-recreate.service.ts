import { NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { isWithinBounds, recreateStartBounds, replacementAnchorDay, resumeDate } from "@fogarr/module-expenses/domain/recurring";
import { computeSplit, defaultSplit, type SplitInput } from "@fogarr/module-expenses/domain/splits";
import type { RecurringRecreateInput, RecurringRecreateOutput } from "@fogarr/module-expenses/domain/types";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, fromDomain, requireActiveHousehold } from "./errors";
import { validAmount, validCategory, validDescription, validNotes, validPayer, validTags } from "./expenses.service";
import { lockActiveMembers } from "./locks";
import { loadMembers, loadProfiles } from "./members";
import { createReplacementSeries, endSeriesIn, loadSeries, lockSeriesRow, validRecurrence, type SeriesContent } from "./recurring.service";
import { readSettings } from "./settings.service";

// «Terminar y crear otra igual» (docs/spec/02-gastos.md, RF-GAS-51 CA12; decisión D9): se
// termina la serie y se crea otra con el contenido corregido, en UNA transacción. Para cambiarla
// sin terminarla, `recurring-update.service.ts`; las dos validan lo mismo. La nueva no crea
// gasto al nacer: empieza en la próxima fecha pendiente de la antigua (o después), que es la
// primera que la antigua NO ha creado, y sus ocurrencias las crea el trabajo. Así ninguna fecha
// programada tiene dos gastos.

type SeriesInput = Omit<RecurringRecreateInput, "startDate">;
type SeriesTexts = Pick<SeriesContent, "description" | "amountCents" | "notes">;

/** Lo que se puede validar de una serie sin leer nada: su regla y sus textos. */
export function validSeriesTexts(ctx: HouseholdContext, input: SeriesInput): SeriesTexts & { rule: ReturnType<typeof validRecurrence> } {
  const rule = validRecurrence(ctx, { unit: input.unit, ...(input.every === undefined ? {} : { every: input.every }) });
  const texts = { description: validDescription(input.description), amountCents: validAmount(input.amountCents), notes: validNotes(input.notes) };
  if (input.split?.strategy === "ITEMIZED") throw new ExpenseInputError("SPLIT_INVALID", "Una serie no reparte por líneas del ticket");
  return { rule, ...texts };
}

/**
 * El resto del contenido, con los miembros ya bloqueados (`lockActiveMembers`). `current`: la serie que se edita; si ya
 * se repartía entre «todos», conserva su estrategia aunque la predeterminada del hogar sea ahora otra.
 */
export async function validSeriesContent(ctx: HouseholdContext, tx: TenantDb, input: SeriesInput, texts: SeriesTexts, current?: { allParticipants: boolean; splitStrategy: string }): Promise<SeriesContent> {
  const members = await loadMembers(tx);
  const active = members.filter((member) => member.active).map((member) => member.id);
  const paidByMemberId = validPayer(members, input.paidByMemberId ?? ctx.member.id);
  const categoryId = await validCategory(tx, input.categoryId);
  const tagIds = await validTags(tx, input.tagIds ?? []);
  // El reparto se valida con los miembros de hoy, como lo hará el trabajo en cada fecha.
  // Sin lista («todos»), basta con que alguien entre en el reparto predeterminado.
  const split = input.split ?? null;
  const strategy = split ? split.strategy : current?.allParticipants ? current.splitStrategy : (await readSettings(ctx, tx)).defaultSplitStrategy;
  const profiles = split ? [] : await loadProfiles(tx, members);
  const parts = fromDomain(() =>
    computeSplit(texts.amountCents, split ? { strategy: split.strategy as SplitInput["strategy"], participants: split.participants } : defaultSplit(strategy === "SHARES" ? "SHARES" : "EQUAL", profiles), active),
  );
  return { ...texts, categoryId, paidByMemberId, splitStrategy: strategy, parts, tagIds, allParticipants: split === null };
}

/**
 * Termina `seriesId` y crea la que la sustituye. La fila de la antigua se bloquea antes de
 * leer su `nextRunDate`: el trabajo, que reclama cada ocurrencia con una actualización
 * condicional sobre esa fila, o espera y ya la encuentra terminada, o ya la avanzó y aquí se
 * lee la fecha avanzada. Una serie terminada responde 409 `SERIES_ENDED` (también el segundo
 * envío de una doble pulsación: nunca nacen dos sustitutas).
 */
export async function recreateSeries(ctx: HouseholdContext, input: RecurringRecreateInput & { seriesId: string }): Promise<RecurringRecreateOutput> {
  requirePermission(ctx, "expenses.recurring.manage");
  requirePermission(ctx, "expenses.expense.create");
  requireActiveHousehold(ctx);
  const { rule, ...texts } = validSeriesTexts(ctx, input);

  return ctx.db.transaction(async (tx) => {
    // Mismo orden que el alta y la edición: primero el hogar y los miembros, después la serie.
    await lockActiveMembers(tx);
    const old = await lockSeriesRow(tx, input.seriesId);
    if (!old) throw new NotFoundError("Serie no encontrada");
    if (old.status === "ENDED") throw new PolicyError("SERIES_ENDED", "La serie ya está terminada");
    // killbill seguiría creando los de esta y fogarr crearía los de la nueva: cada gasto, dos veces.
    if (old.awaitsImport) throw new PolicyError("SERIES_AWAITS_IMPORT", "La serie la crea killbill hasta el cambio definitivo");

    const today = todayIn(ctx.household.timezone, ctx.now);
    // Lo que tocó durante una pausa no se recupera (RF-GAS-52 CA1), salvo que se pida esa fecha.
    const pending = old.status === "PAUSED" ? resumeDate({ ...old, endDate: null }, today) : old.nextRunDate;
    const startDate = (input.startDate ?? pending ?? old.nextRunDate) as PlainDate;
    if (!isWithinBounds(startDate, recreateStartBounds(old.nextRunDate, today, pending))) {
      throw new ExpenseInputError("INVALID_START_DATE", "La primera fecha no puede ser anterior a la próxima fecha pendiente de la serie ni pasar de un año");
    }

    const content = await validSeriesContent(ctx, tx, input, texts);
    await endSeriesIn(ctx, tx, old.id);
    const createdId = await createReplacementSeries(ctx, tx, content, rule, {
      startDate,
      anchorDay: replacementAnchorDay(old, rule.unit, startDate),
      // «Otra igual» acaba cuando iba a acabar la antigua, si aún cabe alguna fecha.
      endDate: old.endDate !== null && old.endDate >= startDate ? old.endDate : null,
    });
    const loaded = await loadSeries(ctx, tx, [old.id, createdId]);
    const ended = loaded.find((series) => series.id === old.id);
    const created = loaded.find((series) => series.id === createdId);
    if (!ended || !created) throw new Error("Las series recién escritas no aparecen");
    return { ended, created };
  });
}
