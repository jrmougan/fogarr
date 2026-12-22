import type { PlainDate } from "@fogarr/core/lib/dates";
import type { VehicleDetail } from "@fogarr/module-vehicles/domain/types";

/** Periodos del desglose de costes (RF-VEH-41 b): por defecto, los últimos doce meses. */
export const COST_PERIODS = ["year", "thisYear", "lastYear", "owned", "all"] as const;
export type CostPeriod = (typeof COST_PERIODS)[number];

/** Con fecha de compra; hasta la venta o la baja, si la hay. */
export type Ownership = Partial<Pick<VehicleDetail, "purchaseDate" | "disposalDate">>;

/** Lo que se pide a la API; sin fechas, el servidor pone los últimos doce meses. */
export function costRange(period: CostPeriod, today: PlainDate, { purchaseDate, disposalDate }: Ownership = {}): { from?: string; to?: string; all?: boolean } {
  if (period === "year") return {};
  if (period === "owned" && purchaseDate) return { from: purchaseDate, to: disposalDate ?? today };
  if (period === "all" || period === "owned") return { all: true };
  const year = Number(today.slice(0, 4)) - (period === "lastYear" ? 1 : 0);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}
