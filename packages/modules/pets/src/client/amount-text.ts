import { toCents } from "@fogarr/core/lib/money";

// Importes de los formularios de «Mascotas»: lo tecleado ↔ los céntimos de la API. Sin interfaz.

/** Tope de las columnas `INTEGER`: un capital asegurado pasa de lo que admite un gasto. */
const MAX_CENTS = 2_147_483_647;

/** Importe tecleado, en céntimos; `null` si no es un importe de 0 o más. */
export function parseAmount(text: string): number | null {
  try {
    const cents = toCents(text);
    return cents >= 0 && cents <= MAX_CENTS ? cents : null;
  } catch {
    return null;
  }
}

/** El campo relleno con un importe guardado: 1250 → «12,50». */
export const amountText = (cents: number | null | undefined, decimal: string): string => (cents === null || cents === undefined ? "" : `${Math.trunc(cents / 100)}${decimal}${String(cents % 100).padStart(2, "0")}`);
