import { COST_PERIODS, type CostPeriod } from "../components/cost-period";

// Parámetros de la URL de planes, intervenciones, inspecciones, seguros y costes. Lo que no vale se ignora.

type Raw = Record<string, unknown>;

/** `?plan=`: en los planes, el que se resalta (lo abre un aviso); en una intervención nueva, el que se cumple. */
export const parsePlanSearch = (raw: Raw): { plan?: string } => (typeof raw["plan"] === "string" && raw["plan"] !== "" && raw["plan"].length <= 64 ? { plan: raw["plan"] } : {});
/** `?edit=1`: la ficha se abre en edición. */
export const parseRecordSearch = (raw: Raw): { edit?: true } => (raw["edit"] === true || raw["edit"] === 1 || raw["edit"] === "1" ? { edit: true } : {});
export function parseCostsSearch(raw: Raw): { period?: CostPeriod } {
  const period = COST_PERIODS.find((value) => value === raw["period"]);
  return period ? { period } : {};
}
