import { addToPlainDate, type PlainDate } from "@fogarr/core/lib/dates";
import type { PetRestockMode } from "./enums";

// Cuándo se acaba un suministro (docs/spec/04-mascotas.md, RF-MAS-92). Pura: la usan el servidor y los formularios.

export interface SupplyRule {
  restockMode: PetRestockMode;
  packageQuantity: number | null;
  dailyConsumption: number | null;
  restockIntervalDays: number | null;
}
export interface PurchaseFact {
  purchasedOn: PlainDate;
  packages: number;
}

/** Último día que se puede calcular; más allá, no hay aviso. */
const MAX_DAYS = 36_500;

/** Los días que dura una compra; `null` si no se puede saber o es más de lo que se puede calcular. */
export function daysCovered(rule: SupplyRule, packages: number): number | null {
  if (rule.restockMode === "FIXED_INTERVAL") return rule.restockIntervalDays;
  if (rule.restockMode !== "ESTIMATED" || rule.packageQuantity === null || rule.dailyConsumption === null || rule.dailyConsumption <= 0) return null;
  const days = Math.floor((packages * rule.packageQuantity) / rule.dailyConsumption);
  return days > MAX_DAYS ? null : days;
}

function runOut(mode: PetRestockMode, previousRunOut: PlainDate | null, purchasedOn: PlainDate, days: number | null): PlainDate | null {
  if (days === null || mode === "MANUAL") return null;
  return addToPlainDate(mode === "ESTIMATED" && previousRunOut !== null && previousRunOut > purchasedOn ? previousRunOut : purchasedOn, { days });
}

/** Con la compra nueva, cuándo se acabará: en `ESTIMATED`, lo que quedaba se gasta antes. */
export const runOutAfter = (rule: SupplyRule, previousRunOut: PlainDate | null, purchase: PurchaseFact): PlainDate | null =>
  runOut(rule.restockMode, previousRunOut, purchase.purchasedOn, daysCovered(rule, purchase.packages));

/** Una compra apuntada, con los días que cubría según la regla de entonces. */
export interface RecordedPurchase {
  purchasedOn: PlainDate;
  coverageDays: number | null;
}

/**
 * Desde todas sus compras, en cualquier orden. Cada una vale lo que se guardó con ella: recalcular las antiguas con
 * el envase o el consumo de hoy sumaría, una vez por compra, comida que ya se gastó.
 */
export function forecast(mode: PetRestockMode, purchases: readonly RecordedPurchase[]): { lastPurchasedOn: PlainDate | null; estimatedRunOutDate: PlainDate | null } {
  const ordered = [...purchases].sort((a, b) => (a.purchasedOn < b.purchasedOn ? -1 : a.purchasedOn > b.purchasedOn ? 1 : 0));
  let date: PlainDate | null = null;
  for (const purchase of ordered) date = runOut(mode, date, purchase.purchasedOn, purchase.coverageDays);
  return { lastPurchasedOn: ordered.at(-1)?.purchasedOn ?? null, estimatedRunOutDate: date };
}

/** El día del aviso. */
export const restockDay = (runOut: PlainDate | null, leadDays: number): PlainDate | null => (runOut === null ? null : addToPlainDate(runOut, { days: -leadDays }));
