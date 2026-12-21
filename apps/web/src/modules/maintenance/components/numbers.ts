// Números tecleados con decimales que la API guarda como enteros: importes, consumos y potencias.
import { toCents } from "@fogarr/core/lib/money";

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

/** Milésimas de lo tecleado (hasta 3 decimales, con coma o punto): kWh y m³ → milésimas; kW → vatios. */
export function parseThousandths(text: string, max = MAX_INT): number | null {
  const match = /^(\d{1,10})(?:[.,](\d{1,3}))?$/.exec(text.trim());
  if (!match) return null;
  const value = Number(match[1]) * 1_000 + Number((match[2] ?? "").padEnd(3, "0"));
  return value <= max ? value : null;
}

/** Sin ceros sobrantes: 4600 → «4,6». */
export function thousandthsText(value: number | null | undefined, decimal: string): string {
  if (value === null || value === undefined) return "";
  const fraction = String(value % 1_000).padStart(3, "0").replace(/0+$/, "");
  return `${Math.trunc(value / 1_000)}${fraction ? decimal + fraction : ""}`;
}
