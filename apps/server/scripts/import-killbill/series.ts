// Lo propio de las series recurrentes al repetir la importación (07, apartado 8.3). Puro. El trabajo de fogarr
// también crea sus gastos mientras killbill sigue vivo: adelanta la próxima fecha, que no es un cambio de
// nadie, y puede haber creado el mismo gasto que killbill.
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

/**
 * Próxima fecha de una serie cuya regla es de killbill: nunca hacia atrás, o fogarr volvería a crear lo ya
 * creado (también lo que alguien borró) o lo saltado en una pausa. Con la misma regla, la de fogarr tal cual, con su
 * día de anclaje (killbill lo pierde al pasar por un mes corto); con otra, la primera de la nueva a partir de ella.
 * Cambia `row`.
 */
export function keepProgress(row: Row, current: Record<string, unknown>): void {
  const reached = String(current["nextRunDate"]) as PlainDate;
  if (reached <= String(row["nextRunDate"])) return;
  if (["unit", "every", "startDate"].every((column) => row[column] === current[column])) {
    row["nextRunDate"] = reached;
    row["anchorDay"] = current["anchorDay"];
    return;
  }
  const rule = { unit: row["unit"] as ExpenseRecurringUnit, every: Number(row["every"]), startDate: String(row["startDate"]) as PlainDate, anchorDay: row["anchorDay"] as number | null };
  row["nextRunDate"] = nextOccurrenceAfter(rule, addToPlainDate(reached, { days: -1 })) ?? reached;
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
  replaced: Array<{ id: string; killbill: string }>;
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
    if (reason === null) result.replaced.push({ id: item.id, killbill: row.id });
    else result.conflicts.push({ id: item.id, killbill: row.id, householdId: item.householdId, seriesId: item.seriesId, date: item.occurrenceDate, reason });
  }
  return result;
}
