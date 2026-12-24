import { ITEM_URL_MAX } from "./types";

// Campos de deseo (docs/spec/03-listas.md, RF-LIS-25). Puro: el servidor valida con esto y los
// clientes lo repiten antes de pintar un enlace.

/**
 * Dirección web absoluta: sin espacios, caracteres de control, comillas, `\\` ni usuario y contraseña
 * (`https://tienda.es@otro.example` engaña sobre adónde lleva). A mano: `URL` no es la misma en
 * Node, en el navegador y en la aplicación.
 */
const WEB_URL = /^https?:\/\/[^\s/?#@\\"'<>\p{Cc}]+(?:[/?#][^\s\\"<>\p{Cc}]*)?$/iu;

/**
 * Enlace de un deseo: `null` o vacío lo quita; solo `http` y `https`, con servidor y hasta 2000
 * caracteres. Todo lo demás (`javascript:`, `data:`, una ruta) es `invalid`. El servidor nunca lo visita.
 */
export function normalizeItemUrl(value: string | null | undefined): { kind: "set"; url: string | null } | { kind: "invalid" } {
  const text = value?.trim() ?? "";
  if (text === "") return { kind: "set", url: null };
  return text.length <= ITEM_URL_MAX && WEB_URL.test(text) ? { kind: "set", url: text } : { kind: "invalid" };
}

/**
 * Lo que suman los precios estimados de lo PENDIENTE (CA1): cada elemento cuenta una vez, sin
 * multiplicar por su cantidad. `null` si ninguno tiene precio.
 */
export function estimatedTotalCents(items: ReadonlyArray<{ isChecked: boolean; estimatedPriceCents?: number | null | undefined }>): number | null {
  const prices = items.flatMap((item) => (item.isChecked || item.estimatedPriceCents === null || item.estimatedPriceCents === undefined ? [] : [item.estimatedPriceCents]));
  return prices.length === 0 ? null : prices.reduce((sum, cents) => sum + cents, 0);
}
