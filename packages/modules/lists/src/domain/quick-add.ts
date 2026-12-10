import { cleanText, normalizeText } from "@fogarr/core/lib/text";
import { parseQuantity } from "./quantity";

/**
 * Captura rápida (docs/spec/03-listas.md, RF-LIS-07 CA2): reconoce cantidad y unidad al
 * principio («2 leche», «1,5 kg tomates», «500 g de queso») o al final («leche x2»,
 * «tomates 1,5 kg») y deja el nombre limpio. Si hay la menor ambigüedad, TODO el texto es el
 * nombre: «7up», «3 en 1», «Pilas AA 4» o «Leche 2» no tienen cantidad.
 */
export interface QuickAdd {
  name: string;
  /** Texto decimal canónico (`quantity.ts`) o `null`. */
  quantity: string | null;
  unit: string | null;
}

/**
 * Unidades que se reconocen (normalizadas). Lo que se guarda es lo que escribió la persona,
 * en minúsculas: «Kg» → «kg».
 */
const UNITS: ReadonlySet<string> = new Set([
  "kg", "kilo", "kilos", "g", "gr", "grs", "gramo", "gramos", "mg",
  "l", "lt", "litro", "litros", "ml", "cl", "dl",
  "ud", "uds", "u", "unidad", "unidades",
  "paquete", "paquetes", "bote", "botes", "lata", "latas", "botella", "botellas", "bolsa", "bolsas",
  "caja", "cajas", "docena", "docenas", "pack", "packs", "barra", "barras", "tarro", "tarros",
]);

/** Palabras que, justo detrás de un número sin unidad, indican que el número es parte del nombre («3 en 1»). */
const CONNECTIVES: ReadonlySet<string> = new Set(["en", "y", "o", "por", "para", "con", "a", "x", "de", "del", "al", "sin", "+", "-", "/"]);

const NUMBER = String.raw`(\d{1,6}(?:[.,]\d{1,3})?)`;

/** «2 leche», «2x leche», «1,5 kg tomates», «1,5kg de tomates». */
const LEADING = new RegExp(String.raw`^${NUMBER}\s*(?:x\s+)?(?:([\p{L}]+)\.?\s+)?(.+)$`, "u");
/** «leche x2», «leche x 2». */
const TRAILING_TIMES = new RegExp(String.raw`^(.+?)\s+x\s*${NUMBER}$`, "iu");
/** «tomates 1,5 kg», «queso 500g». */
const TRAILING_UNIT = new RegExp(String.raw`^(.+?)\s+${NUMBER}\s*([\p{L}]+)\.?$`, "u");

const hasLetter = (text: string) => /\p{L}/u.test(text);

function result(name: string, quantity: string | null, unit: string | null): QuickAdd | null {
  const clean = cleanText(name);
  if (!hasLetter(clean) || quantity === null) return null;
  return { name: clean, quantity, unit };
}

function isUnit(word: string | undefined): word is string {
  return word !== undefined && UNITS.has(normalizeText(word));
}

function leading(text: string): QuickAdd | null {
  // El número debe ir seguido de un espacio o de una unidad: «7up» no tiene cantidad.
  const match = LEADING.exec(text);
  if (!match) return null;
  const [, number = "", maybeUnit, rest = ""] = match;
  // ¿Separado de lo que sigue? «7up»: el número va pegado a letras que no son una unidad.
  const afterNumber = text.slice(number.length);
  if (!/^\s/u.test(afterNumber) && !isUnit(maybeUnit) && !/^x\s/iu.test(afterNumber)) return null;
  const quantity = parseQuantity(number);
  if (isUnit(maybeUnit)) {
    // Tras la unidad se admite «de»: «1,5 kg de tomates».
    const name = rest.replace(/^(?:de|del)\s+/iu, "");
    return result(name, quantity, maybeUnit.toLowerCase());
  }
  const name = maybeUnit ? `${maybeUnit} ${rest}` : rest;
  const first = normalizeText(name).split(" ")[0] ?? "";
  // «2 kg» a secas: no queda nombre.
  if (CONNECTIVES.has(first) || /^\d/u.test(first) || isUnit(name.trim())) return null;
  return result(name, quantity, null);
}

function trailing(text: string): QuickAdd | null {
  const times = TRAILING_TIMES.exec(text);
  if (times) return result(times[1] ?? "", parseQuantity(times[2] ?? ""), null);
  const withUnit = TRAILING_UNIT.exec(text);
  if (withUnit && isUnit(withUnit[3])) return result(withUnit[1] ?? "", parseQuantity(withUnit[2] ?? ""), withUnit[3].toLowerCase());
  return null;
}

export function parseQuickAdd(input: string): QuickAdd {
  const text = cleanText(input);
  const parsed = leading(text) ?? trailing(text);
  return parsed ?? { name: text, quantity: null, unit: null };
}

/**
 * La captura rápida de una lista de ese tipo (tabla 1.5): en un tipo sin cantidad no se
 * interpreta nada, y en uno sin unidad una cantidad con unidad tampoco («2 kg ropa» en una
 * maleta es un nombre).
 */
export function parseQuickAddFor(capabilities: { quantity: boolean; unit: boolean }, input: string): QuickAdd {
  const parsed = parseQuickAdd(input);
  if (parsed.quantity === null) return parsed;
  if (!capabilities.quantity || (!capabilities.unit && parsed.unit !== null)) return { name: cleanText(input), quantity: null, unit: null };
  return parsed;
}
