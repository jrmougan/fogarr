import type { AnalyticsFilters } from "@fogarr/module-expenses/client/use-analytics";
import { ANALYTICS_DEFAULT_MONTHS } from "@fogarr/module-expenses/domain/analytics";
import { addMonths, isMonth, type Month } from "@fogarr/module-expenses/domain/budgets";

// Periodo y persona de la analítica en la URL (RF-GAS-55 CA2). «Últimos N meses» se guarda como tal, no
// con sus meses: un enlace guardado sigue siendo «los últimos». Sin nada, los 6 últimos y la parte de quien mira.

/** Periodos que se ofrecen con un toque, en meses que acaban en el mes en curso. */
export const ANALYTICS_PRESETS = [3, ANALYTICS_DEFAULT_MONTHS, 12] as const;

export interface AnalyticsSearch {
  /** Últimos N meses, si no son los de por defecto. */
  months?: number;
  /** Meses elegidos, `YYYY-MM`: los dos o ninguno. */
  from?: string;
  to?: string;
  member?: string;
}

/** Lo que llega en la URL: lo que no se entiende se ignora. Si el rango cabe o no, lo dice el servidor. */
export function parseAnalyticsSearch(search: Record<string, unknown>): AnalyticsSearch {
  const { months, from, to, member } = search;
  const person = typeof member === "string" && member !== "" && member.length <= 64 ? { member } : {};
  if (typeof from === "string" && typeof to === "string" && isMonth(from) && isMonth(to)) return { from, to, ...person };
  const preset = ANALYTICS_PRESETS.find((value) => value === Number(months));
  return { ...(preset && preset !== ANALYTICS_DEFAULT_MONTHS ? { months: preset } : {}), ...person };
}

/** Lo que se pide al servidor. Por defecto no se envía nada: los 6 últimos meses los pone él. */
export function analyticsFilters(search: AnalyticsSearch, currentMonth: Month): AnalyticsFilters {
  const range = search.from && search.to ? { from: search.from, to: search.to } : search.months ? { from: addMonths(currentMonth, 1 - search.months), to: currentMonth } : {};
  return { ...range, ...(search.member ? { memberId: search.member } : {}) };
}
