import { fromCents, toCents } from "@fogarr/core/lib/money";
import { ITEM_PRICE_MAX_CENTS } from "@fogarr/module-lists/domain/types";

// Precio estimado de un deseo (RF-LIS-25): lo tecleado ↔ los céntimos de la API.

/** Vacío es «sin precio»; lo que no es un importe entre 0 y el máximo, `invalid`. */
export function parsePrice(text: string): { kind: "set"; cents: number | null } | { kind: "invalid" } {
  if (text.trim() === "") return { kind: "set", cents: null };
  try {
    const cents = toCents(text);
    return cents >= 0 && cents <= ITEM_PRICE_MAX_CENTS ? { kind: "set", cents } : { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  }
}

/** El campo relleno con un precio guardado, con el separador decimal del idioma: 1250 → «12,50». */
export function priceText(cents: number | null | undefined, locale: string): string {
  if (cents === null || cents === undefined) return "";
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, useGrouping: false }).format(fromCents(cents));
}
