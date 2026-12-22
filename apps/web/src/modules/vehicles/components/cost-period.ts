import type { PlainDate } from "@fogarr/core/lib/dates";

/** Periodos del desglose de costes (RF-VEH-41 b): por defecto, los últimos doce meses. */
export const COST_PERIODS = ["year", "thisYear", "lastYear", "all"] as const;
export type CostPeriod = (typeof COST_PERIODS)[number];

/** Lo que se pide a la API; sin fechas, el servidor pone los últimos doce meses. */
export function costRange(period: CostPeriod, today: PlainDate): { from?: string; to?: string; all?: boolean } {
  if (period === "year") return {};
  if (period === "all") return { all: true };
  const year = Number(today.slice(0, 4)) - (period === "lastYear" ? 1 : 0);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}
