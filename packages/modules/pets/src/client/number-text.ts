import type { PetWeightUnit } from "../domain/settings";
import { MAX_WEIGHT_GRAMS } from "../domain/types";

// Pesos de los formularios de «Mascotas»: lo tecleado, en la unidad del hogar, ↔ los gramos de la API.
// Sin interfaz: lo usan la web y la aplicación.

const GRAMS_PER_LB = 453.59237;

/** Peso tecleado (con coma o punto y hasta 3 decimales), en gramos; `null` si no es un peso mayor que 0. */
export function parseWeight(text: string, unit: PetWeightUnit): number | null {
  const match = /^(\d{1,7})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const thousandths = Number(match[1]) * 1_000 + Number((match[2] ?? "").padEnd(3, "0"));
  const grams = unit === "kg" ? thousandths : Math.round((thousandths * GRAMS_PER_LB) / 1_000);
  return grams >= 1 && grams <= MAX_WEIGHT_GRAMS ? grams : null;
}

/** El campo relleno con un peso guardado, sin ceros sobrantes: 7250 → «7,25». */
export function weightText(grams: number | null | undefined, unit: PetWeightUnit, decimal: string): string {
  if (grams === null || grams === undefined) return "";
  const value = unit === "kg" ? (grams / 1_000).toFixed(3) : (grams / GRAMS_PER_LB).toFixed(3);
  return value.replace(/\.?0+$/, "").replace(".", decimal);
}

/** «7,25 kg». `signed`, para una variación: «+0,3 kg». */
export function formatWeight(grams: number, unit: PetWeightUnit, locale: string, { signed = false } = {}): string {
  const value = unit === "kg" ? grams / 1_000 : grams / GRAMS_PER_LB;
  // Un pez no pesa «0 lb»: por debajo de una unidad caben los tres decimales.
  const digits = unit === "kg" || Math.abs(value) < 1 ? 3 : 2;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits, ...(signed ? { signDisplay: "exceptZero" as const } : {}) }).format(value)} ${unit}`;
}
