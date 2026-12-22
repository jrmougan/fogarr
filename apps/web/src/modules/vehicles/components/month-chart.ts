import type { PlainDate } from "@fogarr/core/lib/dates";

// Importes por mes, listos para pintar: la API solo manda los meses con algo.

export interface MonthTotal {
  /** «2026-11», o «2026» si van por años. */
  key: string;
  cents: number;
}

const nextMonth = (month: string): string => {
  const [year = 0, number = 0] = month.split("-").map(Number);
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
};

/** Con los meses vacíos a cero, desde el principio del periodo (o el primero con algo) hasta el final, sin pasar de hoy. */
export function fillMonths(months: readonly MonthTotal[], from: string | null, to: string | null, today: PlainDate): MonthTotal[] {
  const first = months[0]?.key;
  const last = months.at(-1)?.key;
  if (first === undefined || last === undefined) return [];
  const start = from !== null && from.slice(0, 7) < first ? from.slice(0, 7) : first;
  const limit = (to !== null && to < today ? to : today).slice(0, 7);
  const end = limit > last ? limit : last;
  const totals = new Map(months.map(({ key, cents }) => [key, cents]));
  const filled: MonthTotal[] = [];
  for (let month = start; month <= end; month = nextMonth(month)) filled.push({ key: month, cents: totals.get(month) ?? 0 });
  return filled;
}

export function byYear(months: readonly MonthTotal[]): MonthTotal[] {
  const years = new Map<string, number>();
  for (const { key, cents } of months) years.set(key.slice(0, 4), (years.get(key.slice(0, 4)) ?? 0) + cents);
  return [...years].map(([key, cents]) => ({ key, cents }));
}

/** Por encima, la gráfica empieza por años. */
export const MAX_MONTH_BARS = 24;
