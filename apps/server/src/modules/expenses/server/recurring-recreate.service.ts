import { NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { todayIn, type PlainDate } from "@fogarr/core/lib/dates";
import { isWithinBounds, recreateStartBounds, replacementAnchorDay } from "@fogarr/module-expenses/domain/recurring";
import { computeSplit, defaultSplit, type SplitInput } from "@fogarr/module-expenses/domain/splits";
import type { RecurringRecreateInput, RecurringRecreateOutput } from "@fogarr/module-expenses/domain/types";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, fromDomain, requireActiveHousehold } from "./errors";
import { validAmount, validCategory, validDescription, validNotes, validPayer, validTags } from "./expenses.service";
import { lockActiveMembers } from "./locks";
import { loadMembers, loadProfiles } from "./members";
import { createReplacementSeries, endSeriesIn, loadSeries, validRecurrence } from "./recurring.service";
import { readSettings } from "./settings.service";

// «Terminar y crear otra igual» (docs/spec/02-gastos.md, RF-GAS-51 CA12; decisión D9). Una
// serie no se edita en el MVP (RF-GAS-52, v1): se termina y se crea otra con el contenido
// corregido, en UNA transacción. La nueva no crea gasto al nacer: empieza en la próxima fecha
// pendiente de la antigua (o después), que es la primera que la antigua NO ha creado, y sus
// ocurrencias las crea el trabajo. Así ninguna fecha programada tiene dos gastos.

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
  const rule = validRecurrence(ctx, { unit: input.unit, ...(input.every === undefined ? {} : { every: input.every }) });
  const description = validDescription(input.description);
  const amountCents = validAmount(input.amountCents);
  const notes = validNotes(input.notes);
  if (input.split?.strategy === "ITEMIZED") throw new ExpenseInputError("SPLIT_INVALID", "Una serie no reparte por líneas del ticket");

  return ctx.db.transaction(async (tx) => {
    // Mismo orden que el alta y la edición: primero el hogar y los miembros, después la serie.
    await lockActiveMembers(tx);
    const old = await tx.selectFrom("expenses_recurring_series").select(["id", "status", "unit", "every", "startDate", "anchorDay", "endDate", "nextRunDate"]).where("id", "=", input.seriesId).forUpdate().executeTakeFirst();
    if (!old) throw new NotFoundError("Serie no encontrada");
    if (old.status === "ENDED") throw new PolicyError("SERIES_ENDED", "La serie ya está terminada");

    const bounds = recreateStartBounds(old.nextRunDate, todayIn(ctx.household.timezone, ctx.now));
    const startDate = (input.startDate ?? old.nextRunDate) as PlainDate;
    if (!isWithinBounds(startDate, bounds)) {
      throw new ExpenseInputError("INVALID_START_DATE", "La primera fecha no puede ser anterior a la próxima fecha pendiente de la serie ni pasar de un año");
    }

    const members = await loadMembers(tx);
    const active = members.filter((member) => member.active).map((member) => member.id);
    const paidByMemberId = validPayer(members, input.paidByMemberId ?? ctx.member.id);
    const categoryId = await validCategory(tx, input.categoryId);
    const tagIds = await validTags(tx, input.tagIds ?? []);
    // El reparto se valida con los miembros de hoy, como lo hará el trabajo en cada fecha.
    // Sin lista («todos»), basta con que alguien entre en el reparto predeterminado.
    const split = input.split ?? null;
    const strategy = split ? split.strategy : (await readSettings(ctx, tx)).defaultSplitStrategy;
    const profiles = split ? [] : await loadProfiles(tx, members);
    const parts = fromDomain(() =>
      computeSplit(amountCents, split ? { strategy: split.strategy as SplitInput["strategy"], participants: split.participants } : defaultSplit(strategy === "SHARES" ? "SHARES" : "EQUAL", profiles), active),
    );

    await endSeriesIn(ctx, tx, old.id);
    const createdId = await createReplacementSeries(ctx, tx, { description, amountCents, categoryId, paidByMemberId, splitStrategy: strategy, parts, notes, tagIds, allParticipants: split === null }, rule, {
      startDate,
      anchorDay: replacementAnchorDay(old, rule.unit, startDate),
    });
    const loaded = await loadSeries(ctx, tx, [old.id, createdId]);
    const ended = loaded.find((series) => series.id === old.id);
    const created = loaded.find((series) => series.id === createdId);
    if (!ended || !created) throw new Error("Las series recién escritas no aparecen");
    return { ended, created };
  });
}
