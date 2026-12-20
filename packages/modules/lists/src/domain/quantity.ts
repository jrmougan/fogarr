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

/** Lo que queda de la cantidad libre de una propuesta: cantidad, unidad y nota de un elemento. */
export interface ProposedQuantity {
  quantity: string | null;
  unit: string | null;
  note: string | null;
}

/** Separador entre la cantidad que no cabe como número y la nota que ya traía la propuesta. */
export const PROPOSED_QUANTITY_SEPARATOR = " · ";

/** Un número entero (no el principio de uno más largo) y lo que le sigue. */
const NUMBER_AND_REST = /^(\d{1,6}(?:[.,]\d{1,3})?)(?![\d.,])\s*(\S.*)$/u;

const length = (text: string) => Array.from(text).length;

/**
 * La cantidad de una propuesta de otro módulo es texto libre («2», «2 sacos», «un par»;
 * docs/spec/03-listas.md, RF-LIS-36 CA3), pero un elemento solo admite un número y la unidad
 * aparte (RF-LIS-08). En este orden: un número válido es la cantidad; «número + resto», si el
 * número vale y el resto cabe como unidad (y el tipo la admite), cantidad y unidad; si no, la
 * cantidad no se pierde: va a la nota, delante de la que hubiera. `null` si así no cabe en la nota.
 */
export function splitProposedQuantity(
  quantity: string | null | undefined,
  note: string | null | undefined,
  allows: { quantity: boolean; unit: boolean; unitMax: number; noteMax: number },
): ProposedQuantity | null {
  const text = quantity?.trim() ?? "";
  const cleanNote = note?.trim() ? note.trim() : null;
  if (text === "") return { quantity: null, unit: null, note: cleanNote };
  if (allows.quantity) {
    const exact = parseQuantity(text);
    if (exact !== null) return { quantity: exact, unit: null, note: cleanNote };
    const match = NUMBER_AND_REST.exec(text);
    const number = match?.[1] === undefined ? null : parseQuantity(match[1]);
    const unit = match?.[2]?.trim() ?? "";
    if (number !== null && allows.unit && unit !== "" && length(unit) <= allows.unitMax) return { quantity: number, unit, note: cleanNote };
  }
  const combined = cleanNote === null ? text : `${text}${PROPOSED_QUANTITY_SEPARATOR}${cleanNote}`;
  return length(combined) <= allows.noteMax ? { quantity: null, unit: null, note: combined } : null;
}
