import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/** Periodos rápidos del listado (RF-GAS-07): semana móvil, mes en curso y año en curso. */
export const EXPENSE_PERIODS = ["week", "month", "year"] as const;
export type ExpensePeriod = (typeof EXPENSE_PERIODS)[number];

/**
 * Rango de fechas civiles, ambos extremos incluidos, de un periodo rápido respecto a «hoy»
 * (en la zona del hogar; lo pasa quien llama). Semana móvil: los siete días que acaban hoy.
 * Mes y año: el mes y el año naturales en curso, completos.
 */
export function periodRange(period: ExpensePeriod, today: PlainDate): { from: PlainDate; to: PlainDate } {
  if (period === "week") return { from: addToPlainDate(today, { days: -6 }), to: today };
  const year = today.slice(0, 4);
  if (period === "year") return { from: `${year}-01-01` as PlainDate, to: `${year}-12-31` as PlainDate };
  const first = `${today.slice(0, 7)}-01` as PlainDate;
  return { from: first, to: addToPlainDate(addToPlainDate(first, { months: 1 }), { days: -1 }) };
}

/** El periodo rápido al que corresponde un rango, si es exactamente uno de ellos. */
export function periodOf(range: { from?: string | undefined; to?: string | undefined }, today: PlainDate): ExpensePeriod | null {
  return EXPENSE_PERIODS.find((period) => {
    const expected = periodRange(period, today);
    return expected.from === range.from && expected.to === range.to;
  }) ?? null;
}
