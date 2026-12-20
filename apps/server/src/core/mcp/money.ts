import { formatMoney } from "@fogarr/core/lib/money";

/**
 * Añade a cada importe en céntimos su texto legible: `amountCents: 1250` pasa a ir acompañado de
 * `amountFormatted: "12,50 €"`. Vale para cualquier campo numérico `…Cents` de la salida de una
 * herramienta, a cualquier profundidad: ninguna herramienta formatea importes por su cuenta y
 * el agente no tiene que dividir.
 */
export function withReadableMoney(value: unknown, currency: string, locale: string): unknown {
  if (Array.isArray(value)) return value.map((item) => withReadableMoney(item, currency, locale));
  if (value === null || typeof value !== "object" || value instanceof Date) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = withReadableMoney(item, currency, locale);
    if (key.endsWith("Cents") && typeof item === "number" && Number.isSafeInteger(item)) {
      result[`${key.slice(0, -"Cents".length)}Formatted`] = formatMoney(item, currency, locale);
    }
  }
  return result;
}
