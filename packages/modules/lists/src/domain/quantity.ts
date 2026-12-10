/**
 * Cantidad de un elemento (docs/spec/03-listas.md, RF-LIS-08): decimal positivo con hasta 3
 * decimales y como mucho 100 000. Viaja como TEXTO decimal canónico («1.5», «2»): nunca como
 * número de coma flotante, que convertiría «0.1» en 0.1000000000000000055…
 */

export const QUANTITY_MAX = 100_000;
export const QUANTITY_DECIMALS = 3;

const DECIMAL = /^(\d{1,6})(?:[.,](\d{1,3}))?$/;

/**
 * Lee una cantidad escrita por una persona («1,5», «1.5», «2») o enviada como número (1.5).
 * Devuelve el texto canónico («1.5»; sin ceros sobrantes) o `null` si no es válida: vacía,
 * cero, negativa, con más de 3 decimales o por encima de 100 000.
 */
export function parseQuantity(input: string | number): string | null {
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    // Un número con más de 3 decimales no se redondea en silencio: se rechaza.
    text = String(input);
    if (/e/i.test(text)) return null;
  } else {
    text = input.trim();
  }
  const match = DECIMAL.exec(text);
  if (!match) return null;
  const integer = match[1] ?? "0";
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  const thousandths = Number(integer) * 1000 + Number(fraction.padEnd(QUANTITY_DECIMALS, "0") || "0");
  if (thousandths <= 0 || thousandths > QUANTITY_MAX * 1000) return null;
  return formatThousandths(thousandths);
}

/** Texto canónico a partir de milésimas enteras: 1500 → «1.5», 2000 → «2». */
export function formatThousandths(thousandths: number): string {
  const integer = Math.trunc(thousandths / 1000);
  const fraction = String(thousandths % 1000).padStart(3, "0").replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : String(integer);
}

/** Forma canónica de lo que devuelve la base de datos (`NUMERIC(10,3)` llega como «1.500»). */
export function quantityFromDb(value: string | number | null): string | null {
  if (value === null) return null;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match) return null;
  const fraction = (match[2] ?? "").slice(0, QUANTITY_DECIMALS).padEnd(QUANTITY_DECIMALS, "0");
  return formatThousandths(Number(match[1]) * 1000 + Number(fraction));
}
