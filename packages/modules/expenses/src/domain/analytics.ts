// Analítica de gastos (docs/spec/02-gastos.md, RF-GAS-55). Puro: el servidor agrega en la base
// de datos por DÍA (y por categoría) y aquí se pliega a meses. Todo en céntimos enteros; un
// mes es el mes civil de la fecha del gasto, igual que en el listado y en los presupuestos.
import { normalizeText } from "@fogarr/core/lib/text";
import { addMonths, isMonth, monthOf, type Month } from "./budgets";

/** Meses que muestra la analítica por defecto: el mes en curso y los cinco anteriores. */
export const ANALYTICS_DEFAULT_MONTHS = 6;
/** Rango más largo que se puede pedir. */
export const ANALYTICS_MAX_MONTHS = 24;
export const ANALYTICS_TOP_EXPENSES = 5;
export const TOP_PRODUCTS_LIMIT = 15;
export const TOP_PRODUCTS_DEFAULT_MONTHS = 3;
export const TOP_PRODUCTS_MAX_MONTHS = 12;

/** Los meses de `from` a `to`, ambos incluidos; vacío si `to` es anterior. */
export function monthsBetween(from: Month, to: Month): Month[] {
  if (!isMonth(from) || !isMonth(to)) throw new RangeError("monthsBetween: mes no válido");
  const months: Month[] = [];
  for (let month = from; month <= to && months.length <= 1200; month = addMonths(month, 1)) months.push(month);
  return months;
}

/**
 * Rango de la analítica: sin fechas, los `ANALYTICS_DEFAULT_MONTHS` que acaban en el mes en
 * curso; con una sola, el otro extremo se deduce. `null` si el rango está al revés o pasa de
 * `ANALYTICS_MAX_MONTHS`.
 */
export function analyticsRange(currentMonth: Month, from?: string, to?: string): { from: Month; to: Month } | null {
  if ((from !== undefined && !isMonth(from)) || (to !== undefined && !isMonth(to))) return null;
  // Fuera de aquí, sumar meses se sale de lo que admite una fecha civil.
  if ([from, to].some((month) => month !== undefined && (month < "1900-01" || month > "2999-12"))) return null;
  const end = to ?? (from !== undefined && from > currentMonth ? addMonths(from, ANALYTICS_DEFAULT_MONTHS - 1) : currentMonth);
  const start = from ?? addMonths(end, -(ANALYTICS_DEFAULT_MONTHS - 1));
  if (start > end || monthsBetween(start, end).length > ANALYTICS_MAX_MONTHS) return null;
  return { from: start, to: end };
}

/** Media redondeada al céntimo (la mitad, hacia arriba), con enteros. */
export function averageCents(totalCents: number, count: number): number {
  if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(count) || count <= 0) return 0;
  return Math.floor((2 * totalCents + count) / (2 * count));
}

/** Variación en tanto por ciento entero respecto a un valor anterior; `null` si no había nada con qué comparar. */
export function percentChange(currentCents: number, previousCents: number): number | null {
  if (previousCents <= 0) return null;
  const delta = currentCents - previousCents;
  const magnitude = Math.floor((2 * 100 * Math.abs(delta) + previousCents) / (2 * previousCents));
  return delta < 0 ? -magnitude : magnitude;
}

/** Lo gastado un día en una categoría: importe total de sus gastos y cuántos son. */
export interface DailyTotal {
  date: string;
  categoryId: string;
  totalCents: number;
  count: number;
}

/** La parte de UN miembro en los gastos de un día y una categoría. */
export interface DailyShare {
  date: string;
  categoryId: string;
  shareCents: number;
}

export interface MonthTotals {
  month: Month;
  totalCents: number;
  /** Parte del miembro: 0 en los gastos en los que no tiene parte (RF-GAS-55 CA1). */
  shareCents: number;
  count: number;
}

export interface CategoryTotals {
  categoryId: string;
  totalCents: number;
  shareCents: number;
  count: number;
}

export interface SpendingSummary {
  /** Un elemento por mes del rango, también los que no tienen gastos. */
  months: MonthTotals[];
  /** Categorías con gasto en el rango, de mayor a menor importe total. */
  categories: CategoryTotals[];
  totalCents: number;
  shareCents: number;
  count: number;
}

const byAmount = (a: CategoryTotals, b: CategoryTotals) => b.totalCents - a.totalCents || b.count - a.count || (a.categoryId < b.categoryId ? -1 : a.categoryId > b.categoryId ? 1 : 0);

/**
 * Pliega los totales diarios a meses y a categorías. Lo que cae fuera de `months` se ignora
 * (el servidor pide un mes de más para la comparación con el mes anterior).
 */
export function summarizeSpending(months: readonly Month[], totals: readonly DailyTotal[], shares: readonly DailyShare[]): SpendingSummary {
  const byMonth = new Map<Month, MonthTotals>(months.map((month) => [month, { month, totalCents: 0, shareCents: 0, count: 0 }]));
  const byCategory = new Map<string, CategoryTotals>();
  const category = (categoryId: string) => {
    let row = byCategory.get(categoryId);
    if (!row) byCategory.set(categoryId, (row = { categoryId, totalCents: 0, shareCents: 0, count: 0 }));
    return row;
  };
  let totalCents = 0;
  let shareCents = 0;
  let count = 0;
  for (const total of totals) {
    const month = byMonth.get(monthOf(total.date));
    if (!month) continue;
    month.totalCents += total.totalCents;
    month.count += total.count;
    const row = category(total.categoryId);
    row.totalCents += total.totalCents;
    row.count += total.count;
    totalCents += total.totalCents;
    count += total.count;
  }
  for (const share of shares) {
    const month = byMonth.get(monthOf(share.date));
    if (!month) continue;
    month.shareCents += share.shareCents;
    category(share.categoryId).shareCents += share.shareCents;
    shareCents += share.shareCents;
  }
  return { months: [...byMonth.values()], categories: [...byCategory.values()].sort(byAmount), totalCents, shareCents, count };
}

export interface MonthSummary {
  month: Month;
  totalCents: number;
  shareCents: number;
  count: number;
  /** Categoría con más gasto ese mes; `null` sin gastos. */
  topCategoryId: string | null;
  /** Total del mes anterior, para la variación del widget (RF-GAS-56). */
  previousTotalCents: number;
}

/** Resumen de UN mes («Resumen del mes», RF-GAS-56): total, categoría principal y el total del mes anterior. */
export function summarizeMonth(month: Month, totals: readonly DailyTotal[], shares: readonly DailyShare[]): MonthSummary {
  const previous = addMonths(month, -1);
  const own = summarizeSpending([month], totals, shares);
  const before = summarizeSpending([previous], totals, []);
  return { month, totalCents: own.totalCents, shareCents: own.shareCents, count: own.count, topCategoryId: own.categories[0]?.categoryId ?? null, previousTotalCents: before.totalCents };
}

/**
 * Evolución del saldo de un miembro (RF-GAS-55 CA3): el saldo al cierre de cada mes,
 * ACUMULANDO las entradas del libro por fecha a partir del saldo de apertura (la suma de
 * todo lo anterior al rango). No se recalcula el saldo entero en cada punto.
 */
export function balanceSeries(months: readonly Month[], openingCents: number, entries: ReadonlyArray<{ date: string; amountCents: number }>): Array<{ month: Month; balanceCents: number }> {
  const movement = new Map<Month, number>();
  for (const entry of entries) {
    const month = monthOf(entry.date);
    movement.set(month, (movement.get(month) ?? 0) + entry.amountCents);
  }
  let balanceCents = openingCents;
  return months.map((month) => {
    balanceCents += movement.get(month) ?? 0;
    return { month, balanceCents };
  });
}

// ---------------------------------------------------------------------------------------
// Productos de los tickets

/** Líneas de ticket con la misma descripción exacta, ya sumadas en la base de datos. */
export interface ProductRow {
  description: string;
  totalCents: number;
  /** Unidades en milésimas (`NUMERIC(10,3)` × 1000). */
  quantityMilli: number;
  count: number;
}

export interface TopProduct {
  /** La forma más frecuente de escribirlo (a igualdad, la primera que llega). */
  description: string;
  totalCents: number;
  quantityMilli: number;
  /** Precio medio por unidad: total entre unidades, al céntimo. */
  averagePriceCents: number;
  count: number;
}

/**
 * Productos en los que más se ha gastado (RF-GAS-55): las líneas se agrupan por descripción
 * NORMALIZADA (sin mayúsculas, acentos ni espacios repetidos) y se ordenan por importe.
 */
export function topProducts(rows: readonly ProductRow[], limit: number = TOP_PRODUCTS_LIMIT): TopProduct[] {
  const groups = new Map<string, TopProduct & { bestCount: number }>();
  for (const row of rows) {
    const key = normalizeText(row.description);
    if (key === "") continue;
    const description = row.description.replace(/\s+/g, " ").trim();
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { description, totalCents: row.totalCents, quantityMilli: row.quantityMilli, averagePriceCents: 0, count: row.count, bestCount: row.count });
      continue;
    }
    group.totalCents += row.totalCents;
    group.quantityMilli += row.quantityMilli;
    group.count += row.count;
    if (row.count > group.bestCount) [group.description, group.bestCount] = [description, row.count];
  }
  return [...groups.values()]
    .sort((a, b) => b.totalCents - a.totalCents || b.count - a.count || (a.description < b.description ? -1 : 1))
    .slice(0, Math.max(0, limit))
    .map(({ bestCount: _bestCount, ...product }) => ({
      ...product,
      averagePriceCents: product.quantityMilli > 0 ? Number((BigInt(product.totalCents) * 2000n + BigInt(product.quantityMilli)) / (2n * BigInt(product.quantityMilli))) : 0,
    }));
}
