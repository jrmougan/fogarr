import type { PetSupplyUnit } from "../domain/types";

// Cantidades de los suministros: lo tecleado ↔ los enteros de la API. Un saco de 12 kg se
// escribe y se lee en kilos, aunque se guarde en gramos. Sin interfaz.

export const PACKAGE_UNITS = ["KILOGRAM", "GRAM", "LITER", "MILLILITER", "UNIT"] as const;
export type PackageUnit = (typeof PACKAGE_UNITS)[number];

const STORED: Record<PackageUnit, { unit: PetSupplyUnit; thousands: boolean }> = {
  KILOGRAM: { unit: "GRAM", thousands: true },
  GRAM: { unit: "GRAM", thousands: false },
  LITER: { unit: "MILLILITER", thousands: true },
  MILLILITER: { unit: "MILLILITER", thousands: false },
  UNIT: { unit: "UNIT", thousands: false },
};
export const storedUnit = (unit: PackageUnit): PetSupplyUnit => STORED[unit].unit;

const MAX_PACKAGE = 100_000_000;
export const MAX_DAILY = 10_000_000;

/** Entero de `min` a `max`, sin separadores ni decimales. */
export function parseWhole(text: string, min: number, max: number): number | null {
  const value = /^\d{1,9}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
  return value >= min && value <= max ? value : null;
}

/** El tamaño del envase, en la unidad guardada; los kilos y los litros admiten tres decimales. */
export function parsePackage(text: string, unit: PackageUnit): number | null {
  if (!STORED[unit].thousands) return parseWhole(text, 1, MAX_PACKAGE);
  const match = /^(\d{1,6})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]) * 1_000 + Number((match[2] ?? "").padEnd(3, "0"));
  return value >= 1 && value <= MAX_PACKAGE ? value : null;
}

/** Cómo se rellena el campo con lo guardado: 12000 g → «12» y kilos; 350 g → «350» y gramos. */
export function packageDraft(quantity: number | null, unit: string, decimal: string): { packageText: string; packageUnit: PackageUnit } {
  const big = quantity === null || quantity >= 1_000;
  const packageUnit: PackageUnit = unit === "GRAM" ? (big ? "KILOGRAM" : "GRAM") : unit === "MILLILITER" ? (big ? "LITER" : "MILLILITER") : "UNIT";
  if (quantity === null) return { packageText: "", packageUnit };
  return { packageText: STORED[packageUnit].thousands ? String(quantity / 1_000).replace(".", decimal) : String(quantity), packageUnit };
}

/** «12 kg», «350 g», «1,5 l»; `null` si se cuenta por unidades (o la unidad es de un servidor más nuevo). */
export function formatAmount(quantity: number, unit: string, locale: string): string | null {
  const symbols = unit === "GRAM" ? (["g", "kg"] as const) : unit === "MILLILITER" ? (["ml", "l"] as const) : null;
  if (symbols === null) return null;
  const big = quantity >= 1_000;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(big ? quantity / 1_000 : quantity)} ${symbols[big ? 1 : 0]}`;
}
