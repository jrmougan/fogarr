// Lo propio de las series recurrentes al repetir la importación (07, apartado 8.3). Puro. Hasta el cambio
// definitivo sus gastos solo los crea killbill; las versiones anteriores a la 55 de la API también los creaban en
// fogarr, y puede quedar alguno.
import type { PlainDate } from "@fogarr/core/lib/dates";
import { addToPlainDate } from "@fogarr/core/lib/dates";
import { nextOccurrenceAfter, type ExpenseRecurringUnit } from "@fogarr/module-expenses/domain/recurring";
import type { Row } from "./plan";

/** El reparto de una serie en una sola cadena, para compararlo con el importe. Con importes fijos, lo tecleado es la parte. */
export function seriesParts(series: Record<string, unknown>, parts: readonly Record<string, unknown>[]): string {
  return parts
    .map((part) => `${String(part["memberId"])}:${String(part["amountCents"])}${series["splitStrategy"] === "CUSTOM" ? "" : `:${String(part["inputValue"])}`}`)
    .sort()
    .join(",");
}

type Rule = { unit: ExpenseRecurringUnit; every: number; startDate: PlainDate; anchorDay: number | null; endDate: PlainDate | null };

/**
 * Próxima fecha de una serie: la primera que no tiene ya su gasto, para que al activarla no falte ni sobre ninguno.
 * Con la regla de killbill, desde la suya (`killbill`). Con otra puesta en fogarr (`own`), desde la de fogarr,
 * pero después del último gasto que ha creado killbill, que es un periodo suyo antes de su próxima fecha. Si las dos
 * son mensuales (o anuales), en otro mes (u otro año): killbill pasa del 31 de enero al 3 de marzo, y marzo ya está.
 * Nulo si con su fecha de fin ya no queda ninguna.
 */
export function pendingDate(rule: Rule, killbill: { unit: ExpenseRecurringUnit; nextRunDate: PlainDate }, own: PlainDate | null, taken: ReadonlySet<string>): PlainDate | null {
  let date: PlainDate | null = own ?? killbill.nextRunDate;
  if (own !== null) {
    const back = killbill.unit === "WEEK" ? { weeks: -1 } : killbill.unit === "MONTH" ? { months: -1 } : { years: -1 };
    const last = addToPlainDate(killbill.nextRunDate, back);
    if (date <= last) date = nextOccurrenceAfter(rule, last);
    // El último de verdad, si lo hay: entre el 31 de enero y el 3 de marzo no existe el «3 de febrero».
    const created = [...taken].filter((day) => day < killbill.nextRunDate).sort().at(-1) as PlainDate | undefined ?? last;
    const period = (day: PlainDate) => day.slice(0, rule.unit === "YEAR" ? 4 : 7);
    while (date !== null && rule.unit !== "WEEK" && rule.unit === killbill.unit && period(date) <= period(created)) date = nextOccurrenceAfter(rule, date);
  }
  while (date !== null && taken.has(date)) date = nextOccurrenceAfter(rule, date);
  return date;
}

/**
 * Primera fecha de la regla de una serie de killbill. La de su plantilla, salvo que la próxima no caiga en su calendario
 * (killbill la vuelve a contar desde hoy al compartirla): entonces se cuenta desde la próxima y `firstDate` guarda la otra.
 */
export function anchorOf(rule: Omit<Rule, "endDate">, nextRunDate: PlainDate): { startDate: PlainDate; firstDate: PlainDate | null } {
  if (nextRunDate === rule.startDate || nextOccurrenceAfter({ ...rule, endDate: null }, addToPlainDate(nextRunDate, { days: -1 })) === nextRunDate) return { startDate: rule.startDate, firstDate: null };
  return { startDate: nextRunDate, firstDate: rule.startDate };
}

/** Un gasto de una serie que ya está en fogarr. */
export interface TargetOccurrence {
  id: string;
  householdId: string;
  seriesId: string;
  occurrenceDate: string;
  amountCents: number;
  paidByMemberId: string;
  /** Partes como en `shareKey`. */
  shares: string;
  /** Alguien lo ha editado, o le ha añadido una foto, un documento, un coste o un tutor. */
  touched: boolean;
}

export interface OccurrencePlan {
  /** Los creó fogarr y killbill trae el mismo: se quedan con el de killbill. `id`, el de fogarr. */
  replaced: Array<{ id: string; killbill: string; householdId: string }>;
  /** Mismo gasto con otro importe, o tocado en fogarr: lo decide una persona. */
  conflicts: Array<{ id: string; killbill: string; householdId: string; seriesId: string; date: string; reason: "distinto" | "tocado" | "ya no está en killbill" }>;
  /** Importados a los que otro importado quita la fecha. */
  released: string[];
  /** Creados por fogarr en una serie importada, y killbill no los tiene. */
  extra: TargetOccurrence[];
}

export const shareKey = (parts: ReadonlyArray<{ memberId: unknown; amountCents: unknown }>): string =>
  parts.map((part) => `${String(part.memberId)}:${String(part.amountCents)}`).sort().join(",");

/**
 * Empareja los gastos de series que trae killbill con los que ya hay en fogarr para la misma fecha programada, que
 * es única. `imported`: gastos que trajo alguna importación.
 */
export function matchOccurrences(tables: { expenses_expense: readonly Row[]; expenses_split: readonly Row[]; expenses_recurring_series: readonly Row[] }, existing: readonly TargetOccurrence[], imported: ReadonlySet<string>): OccurrencePlan {
  const result: OccurrencePlan = { replaced: [], conflicts: [], released: [], extra: [] };
  const planned = new Set(tables.expenses_expense.map((row) => row.id));
  const series = new Set(tables.expenses_recurring_series.map((row) => row.id));
  const keyOf = (householdId: unknown, seriesId: unknown, date: unknown) => `${String(householdId)}|${String(seriesId)}|${String(date)}`;
  const incoming = new Map(tables.expenses_expense.filter((row) => row["occurrenceDate"] !== null).map((row) => [keyOf(row["householdId"], row["seriesId"], row["occurrenceDate"]), row]));
  const parts = new Map<string, Array<{ memberId: unknown; amountCents: unknown }>>();
  for (const row of tables.expenses_split) parts.set(String(row["expenseId"]), [...(parts.get(String(row["expenseId"])) ?? []), { memberId: row["memberId"], amountCents: row["amountCents"] }]);
  for (const item of existing) {
    const row = incoming.get(keyOf(item.householdId, item.seriesId, item.occurrenceDate));
    if (!row) {
      if (series.has(item.seriesId) && !planned.has(item.id) && !imported.has(item.id)) result.extra.push(item);
      continue;
    }
    if (row.id === item.id) continue;
    if (planned.has(item.id)) {
      result.released.push(item.id);
      continue;
    }
    const same = row["amountCents"] === item.amountCents && row["paidByMemberId"] === item.paidByMemberId && shareKey(parts.get(row.id) ?? []) === item.shares;
    const reason = imported.has(item.id) ? "ya no está en killbill" : item.touched ? "tocado" : same ? null : "distinto";
    if (reason === null) result.replaced.push({ id: item.id, killbill: row.id, householdId: item.householdId });
    else result.conflicts.push({ id: item.id, killbill: row.id, householdId: item.householdId, seriesId: item.seriesId, date: item.occurrenceDate, reason });
  }
  return result;
}
