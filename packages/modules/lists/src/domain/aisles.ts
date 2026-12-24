import { isClientId } from "@fogarr/core/lib/ids";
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

/** ¿Es una clave del vocabulario de sistema? */
export function isSystemAisle(key: string): key is SystemAisleKey {
  return SYSTEM_KEYS.has(key);
}

// ---------------------------------------------------------------------------------------
// Pasillos de cada hogar (RF-LIS-27)

/** Límites de un pasillo propio y de sus palabras clave. */
export const AISLE_LABEL_MAX = 40;
export const AISLE_KEYWORD_MAX = 40;
export const MAX_AISLE_KEYWORDS = 50;
export const MAX_CUSTOM_AISLES = 30;

const CUSTOM_PREFIX = "c_";

/** Clave de un pasillo propio nuevo. La pone el cliente: repetir el alta no crea otro. */
export const customAisleKey = (clientId: string): string => `${CUSTOM_PREFIX}${clientId}`;

/** ¿Tiene la forma de la clave de un pasillo propio? Que exista en el hogar lo sabe el servidor. */
export function isCustomAisle(key: string): boolean {
  return key.length <= AISLE_KEY_MAX && key.startsWith(CUSTOM_PREFIX) && isClientId(key.slice(CUSTOM_PREFIX.length));
}

/** Lo que un hogar ha cambiado de un pasillo de sistema, o uno propio entero (`lists_aisle`). */
export interface AisleSetting {
  key: string;
  label: string | null;
  emoji: string | null;
  sortOrder: number;
  isHidden: boolean;
  keywords: readonly string[];
}

export interface EffectiveAisle extends AisleSetting {
  isSystem: boolean;
}

/**
 * Vocabulario del hogar, en su orden, con los ocultos incluidos: el de sistema con lo que el hogar
 * haya cambiado y, además, los propios (RF-LIS-27 CA1 y CA3).
 */
export function effectiveAisles(settings: readonly AisleSetting[]): EffectiveAisle[] {
  const byKey = new Map(settings.map((setting) => [setting.key, setting]));
  const system = SYSTEM_AISLES.map((aisle, index): EffectiveAisle & { rank: number } => {
    const own = byKey.get(aisle.key);
    return { key: aisle.key, label: null, emoji: own?.emoji ?? aisle.emoji, sortOrder: own?.sortOrder ?? aisle.sortOrder, isHidden: own?.isHidden ?? false, keywords: own?.keywords ?? [], isSystem: true, rank: index };
  });
  const custom = settings.filter((setting) => !isSystemAisle(setting.key)).map((setting) => ({ ...setting, isSystem: false, rank: SYSTEM_AISLES.length }));
  return [...system, ...custom]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ rank: _rank, ...aisle }) => aisle);
}

/** Posición de un pasillo en el orden de la vista; sin pasillo, o desconocido, al final. */
export function aisleOrder(key: string | null): number {
  if (key === null) return Number.MAX_SAFE_INTEGER;
  return SYSTEM_AISLES.find((aisle) => aisle.key === key)?.sortOrder ?? Number.MAX_SAFE_INTEGER - 1;
}

/**
 * Pasillo de la petición de alta (RF-LIS-14 CA1): `undefined` (no viene) → se autoasigna;
 * `null` o `""` → sin pasillo, sin autoasignar; una clave fuera del vocabulario → `invalid`.
 * `isKnown` dice qué claves tiene el hogar; sin él, solo las de sistema.
 */
export function normalizeAisle(value: string | null | undefined, isKnown: (key: string) => boolean = isSystemAisle): { kind: "auto" } | { kind: "set"; key: string | null } | { kind: "invalid" } {
  if (value === undefined) return { kind: "auto" };
  if (value === null || value.trim() === "") return { kind: "set", key: null };
  return isKnown(value) ? { kind: "set", key: value } : { kind: "invalid" };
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

function containsKeyword(nameWords: readonly string[], keyword: Pick<Keyword, "words">): boolean {
  for (let start = 0; start + keyword.words.length <= nameWords.length; start += 1) {
    if (keyword.words.every((part, offset) => keywordMatches(nameWords[start + offset] ?? "", part))) return true;
  }
  return false;
}

/** El pasillo del hogar cuya palabra clave propia casa: la más larga; a igual longitud, la del primero. */
function householdAisle(nameWords: readonly string[], household: ReadonlyArray<Pick<AisleSetting, "key" | "keywords">>): string | null {
  let best: { key: string; length: number } | null = null;
  for (const aisle of household) {
    for (const keyword of aisle.keywords) {
      const parts = words(keyword);
      const length = parts.join(" ").length;
      if (parts.length === 0 || (best && length <= best.length)) continue;
      if (containsKeyword(nameWords, { words: parts })) best = { key: aisle.key, length };
    }
  }
  return best?.key ?? null;
}

/**
 * Pasillo de un artículo por su nombre (RF-LIS-14 CA2): gana la palabra clave MÁS LARGA que
 * aparezca; a igual longitud, la primera según el orden de la tabla. Sin coincidencia,
 * `null` (nunca se fuerza `other`). «Tomate frito» → despensa.
 *
 * Las palabras clave que el hogar ha puesto a sus pasillos ganan siempre a las de sistema (RF-LIS-27).
 */
export function autoAssignAisle(name: string, household: ReadonlyArray<Pick<AisleSetting, "key" | "keywords">> = []): string | null {
  const nameWords = words(name);
  if (nameWords.length === 0) return null;
  const own = householdAisle(nameWords, household);
  if (own !== null) return own;
  let best: Keyword | null = null;
  for (const keyword of KEYWORDS) {
    if (best && (keyword.length < best.length || (keyword.length === best.length && keyword.rank > best.rank))) continue;
    if (containsKeyword(nameWords, keyword)) best = keyword;
  }
  return best?.aisle ?? null;
}
