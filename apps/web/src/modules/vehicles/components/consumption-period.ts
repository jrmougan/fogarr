import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/** Rangos de las estadísticas de consumo (RF-VEH-11 a). */
export const CONSUMPTION_PERIODS = ["quarter", "year", "thisYear", "all"] as const;
export type ConsumptionPeriod = (typeof CONSUMPTION_PERIODS)[number];

export function consumptionRange(period: ConsumptionPeriod, today: PlainDate): { from?: string; to?: string } {
  if (period === "all") return {};
  if (period === "thisYear") return { from: `${today.slice(0, 4)}-01-01`, to: today };
  return { from: addToPlainDate(today, period === "quarter" ? { months: -3, days: 1 } : { years: -1, days: 1 }), to: today };
}
