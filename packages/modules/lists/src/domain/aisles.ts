import { normalizeText } from "@fogarr/core/lib/text";
import { AISLE_KEYWORDS_ES } from "./aisle-keywords.es";

/**
 * Vocabulario de sistema de los pasillos (docs/spec/03-listas.md, apartado 4.6): claves en
 * inglés, etiqueta traducida con `lists.aisle.<key>` y el orden de killbill. No es una tabla:
 * vive en el código compartido para que el servidor y los clientes agrupen igual.
 */
export const SYSTEM_AISLES = [
  { key: "produce", emoji: "🥦", sortOrder: 1 },
  { key: "dairy_eggs", emoji: "🥛", sortOrder: 2 },
  { key: "meat_fish", emoji: "🥩", sortOrder: 3 },
  { key: "bakery", emoji: "🥖", sortOrder: 4 },
  { key: "frozen", emoji: "🧊", sortOrder: 5 },
  { key: "pantry", emoji: "🥫", sortOrder: 6 },
  { key: "beverages", emoji: "🧃", sortOrder: 7 },
  { key: "household_hygiene", emoji: "🧼", sortOrder: 8 },
  { key: "other", emoji: "🛒", sortOrder: 99 },
] as const;

export type SystemAisleKey = (typeof SYSTEM_AISLES)[number]["key"];

/** Longitud máxima de una clave de pasillo (`lists_item.aisleKey`). */
export const AISLE_KEY_MAX = 40;

const SYSTEM_KEYS: ReadonlySet<string> = new Set(SYSTEM_AISLES.map((aisle) => aisle.key));

/** ¿Es una clave del vocabulario de sistema? (Los pasillos propios del hogar son v1, RF-LIS-27.) */
export function isSystemAisle(key: string): key is SystemAisleKey {
  return SYSTEM_KEYS.has(key);
}

/** Posición de un pasillo en el orden de la vista; sin pasillo, o desconocido, al final. */
export function aisleOrder(key: string | null): number {
  if (key === null) return Number.MAX_SAFE_INTEGER;
  return SYSTEM_AISLES.find((aisle) => aisle.key === key)?.sortOrder ?? Number.MAX_SAFE_INTEGER - 1;
}

/**
 * Pasillo de la petición de alta (RF-LIS-14 CA1): `undefined` (no viene) → se autoasigna;
 * `null` o `""` → sin pasillo, sin autoasignar; una clave fuera del vocabulario → `invalid`.
 */
export function normalizeAisle(value: string | null | undefined): { kind: "auto" } | { kind: "set"; key: string | null } | { kind: "invalid" } {
  if (value === undefined) return { kind: "auto" };
  if (value === null || value.trim() === "") return { kind: "set", key: null };
  return isSystemAisle(value) ? { kind: "set", key: value } : { kind: "invalid" };
}

// ---------------------------------------------------------------------------------------
// Autoasignación (RF-LIS-14 CA2 y CA3)

interface Keyword {
  aisle: SystemAisleKey;
  words: string[];
  length: number;
  /** Posición global: desempata a igual longitud (orden de los pasillos y de la tabla). */
  rank: number;
}

const words = (text: string): string[] => normalizeText(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Todas las palabras clave de todos los idiomas (CA6: se prueban a la vez, sea cual sea el idioma). */
const KEYWORDS: readonly Keyword[] = (() => {
  const sources = [AISLE_KEYWORDS_ES];
  const list: Keyword[] = [];
  for (const source of sources) {
    for (const aisle of SYSTEM_AISLES) {
      if (aisle.key === "other") continue;
      for (const keyword of source[aisle.key]) {
        const parts = words(keyword);
        if (parts.length > 0) list.push({ aisle: aisle.key, words: parts, length: parts.join(" ").length, rank: list.length });
      }
    }
  }
  return list;
})();

/** Plurales admitidos tras una palabra clave corta. */
const PLURAL_SUFFIXES = ["s", "es"];
/** Desde esta longitud, una palabra clave casa con cualquier palabra que empiece por ella. */
export const PREFIX_MIN_LENGTH = 5;

/**
 * ¿Casa la palabra del nombre con la de la palabra clave? Palabra completa, su plural o,
 * si la palabra clave tiene 5 letras o más, prefijo de palabra («tomate» → «tomates»,
 * «merluza» → «merluzas», «hamburguesa» → «hamburguesas»). Nunca subcadena: «pan» no está en «empanada», y las palabras
 * clave cortas («te», «sal», «pan», «ajo», «gel», «cola», «pera», «polo») no casan con
 * «tenedor», «salsa», «pantalón», «gelatina» o «colador».
 */
export function keywordMatches(word: string, keyword: string): boolean {
  if (word === keyword) return true;
  if (!word.startsWith(keyword)) return false;
  if (keyword.length >= PREFIX_MIN_LENGTH) return true;
  return PLURAL_SUFFIXES.includes(word.slice(keyword.length));
}

function containsKeyword(nameWords: readonly string[], keyword: Keyword): boolean {
  for (let start = 0; start + keyword.words.length <= nameWords.length; start += 1) {
    if (keyword.words.every((part, offset) => keywordMatches(nameWords[start + offset] ?? "", part))) return true;
  }
  return false;
}

/**
 * Pasillo de un artículo por su nombre (RF-LIS-14 CA2): gana la palabra clave MÁS LARGA que
 * aparezca; a igual longitud, la primera según el orden de la tabla. Sin coincidencia,
 * `null` (nunca se fuerza `other`). «Tomate frito» → despensa.
 */
export function autoAssignAisle(name: string): SystemAisleKey | null {
  const nameWords = words(name);
  if (nameWords.length === 0) return null;
  let best: Keyword | null = null;
  for (const keyword of KEYWORDS) {
    if (best && (keyword.length < best.length || (keyword.length === best.length && keyword.rank > best.rank))) continue;
    if (containsKeyword(nameWords, keyword)) best = keyword;
  }
  return best?.aisle ?? null;
}
