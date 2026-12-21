import { toCents } from "@fogarr/core/lib/money";
import { energyUnit } from "../domain/energy";
import type { ConsumptionFormat } from "../domain/settings";
import { MAX_ODOMETER_KM } from "../domain/types";

// Números de los formularios de «Vehículos»: lo tecleado ↔ los enteros de la API, y cómo se enseñan.
// Sin interfaz: lo usan la web y la aplicación.

/** Tope de las columnas `INTEGER`. */
const MAX_INT = 2_147_483_647;

/** Importe tecleado, en céntimos; `null` si no es un importe de 0 o más. */
export function parseCents(text: string, max = MAX_INT): number | null {
  try {
    const cents = toCents(text);
    return cents >= 0 && cents <= max ? cents : null;
  } catch {
    return null;
  }
}
export const centsText = (cents: number | null | undefined, decimal: string): string => (cents === null || cents === undefined ? "" : `${Math.trunc(cents / 100)}${decimal}${String(cents % 100).padStart(2, "0")}`);

/** Milésimas de lo tecleado (hasta 3 decimales, con coma o punto): litros → mL, €/L → milésimas. */
export function parseThousandths(text: string, max = MAX_INT): number | null {
  const match = /^(\d{1,10})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]) * 1_000 + Number((match[2] ?? "").padEnd(3, "0"));
  return value <= max ? value : null;
}
/** Sin ceros sobrantes: 38400 → «38,4». */
export function thousandthsText(value: number | null | undefined, decimal: string): string {
  if (value === null || value === undefined) return "";
  const fraction = String(value % 1_000).padStart(3, "0").replace(/0+$/, "");
  return `${Math.trunc(value / 1_000)}${fraction ? decimal + fraction : ""}`;
}

/** Entero de `min` a `max`, sin separadores. */
export function parseInteger(text: string, min = 0, max = MAX_INT): number | null {
  const value = /^\d{1,10}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
  return value >= min && value <= max ? value : null;
}
/** Kilómetros: admite separador de millares («61.200», «61 200»), nunca decimales. */
export function parseKm(text: string, max = MAX_ODOMETER_KM): number | null {
  const trimmed = text.trim();
  const plain = /^\d{1,3}(?:[.,\s]\d{3})+$/.test(trimmed) ? trimmed.replace(/\D/g, "") : trimmed;
  return parseInteger(plain, 0, max);
}

/** «61.200 km» (con separador también en los miles: en español, `Intl` no lo pone hasta 10.000). */
export const formatKm = (km: number, locale: string): string => `${new Intl.NumberFormat(locale, { useGrouping: "always" } as Intl.NumberFormatOptions).format(km)} km`;
/** «38,4 L»; con una energía que este cliente no conoce, solo el número. */
export function formatQuantity(quantityMilli: number, energyKind: string, locale: string): string {
  const unit = energyUnit(energyKind);
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(quantityMilli / 1_000);
  return unit ? `${amount} ${unit}` : amount;
}
/** «1,459 €/L». */
export function formatUnitPrice(unitPriceMillis: number, energyKind: string, currency: string, locale: string): string {
  const unit = energyUnit(energyKind);
  const price = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(unitPriceMillis / 1_000);
  return unit ? `${price}/${unit}` : price;
}
/** «6,4 L/100 km» o «15,6 km/L», según los ajustes del hogar (RF-VEH-10). */
export function formatConsumption(milliPer100Km: number, energyKind: string, format: ConsumptionFormat, locale: string): string {
  const unit = energyUnit(energyKind) ?? "";
  const number = (value: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(value);
  if (format === "KM_PER_UNIT" && milliPer100Km > 0) return `${number(100_000 / milliPer100Km)} km/${unit}`;
  return `${number(milliPer100Km / 1_000)} ${unit}/100 km`;
}
