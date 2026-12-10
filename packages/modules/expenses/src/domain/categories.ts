// Reglas puras de categorías y etiquetas (docs/spec/02-gastos.md, RF-GAS-44 a RF-GAS-47).
import { cleanText, isSingleEmoji, normalizeText } from "@fogarr/core/lib/text";

/** Claves de las categorías de sistema (RF-GAS-44 CA1). Reservadas: una personalizada no puede crearse con ellas. */
export const SYSTEM_CATEGORY_KEYS = [
  "shopping",
  "food",
  "rent",
  "utilities",
  "transport",
  "entertainment",
  "health",
  "pets",
  "vehicle",
  "home",
  "other",
] as const;

/** Categoría que recibe un gasto creado sin categoría (RF-GAS-01 CA1). */
export const DEFAULT_CATEGORY_KEY = "other";

/**
 * Paleta cerrada de 20 colores de categoría, en minúsculas (RF-GAS-45 CA1): la de killbill
 * (`src/lib/category-colors.ts`), en su orden, para que las categorías personalizadas
 * migradas conserven su color. Incluye los 11 de las categorías de sistema: las 8 de killbill
 * y, para `pets`, `vehicle` y `home`, tres de los de la paleta (`#eab308`, `#0ea5e9`, `#84cc16`).
 */
export const CATEGORY_COLORS = [
  "#f472b6",
  "#fb923c",
  "#60a5fa",
  "#facc15",
  "#4ade80",
  "#c084fc",
  "#f87171",
  "#9ca3af",
  "#8b5cf6",
  "#06b6d4",
  "#10b981",
  "#ef4444",
  "#ec4899",
  "#3b82f6",
  "#84cc16",
  "#14b8a6",
  "#f43f5e",
  "#eab308",
  "#a855f7",
  "#0ea5e9",
] as const;

/**
 * Registro cerrado de iconos de categoría (nombres de lucide; RF-GAS-45 CA1). Incluye los
 * de las categorías de sistema y todos los del registro de killbill
 * (`src/lib/category-icons.ts`), para que las categorías migradas conserven su icono. La web
 * y la aplicación deben saber pintar todos.
 */
export const CATEGORY_ICONS = [
  "Receipt",
  "ShoppingBag",
  "ShoppingCart",
  "Coffee",
  "Utensils",
  "Home",
  "Lightbulb",
  "Zap",
  "Droplets",
  "Flame",
  "Wifi",
  "Smartphone",
  "TramFront",
  "Bus",
  "Bike",
  "Car",
  "Fuel",
  "Plane",
  "Clapperboard",
  "Music",
  "Gamepad2",
  "Book",
  "Heart",
  "Pill",
  "Dumbbell",
  "PawPrint",
  "Wrench",
  "Hammer",
  "Sofa",
  "Shirt",
  "Gift",
  "Baby",
  "GraduationCap",
  "Briefcase",
  "Landmark",
  "Wallet",
  "Scissors",
  "Sparkles",
  "Tag",
  "Package",
  "Pizza",
  "Wine",
  "Droplet",
  "Film",
  "Tv",
  "Ticket",
  "HeartPulse",
  "Stethoscope",
  "CreditCard",
  "Coins",
  "PiggyBank",
  "MoreHorizontal",
] as const;

export const CATEGORY_NAME_MAX = 40;
export const CATEGORY_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const KEY_MAX = 40;
/** Clave de una categoría cuyo nombre no deja ningún carácter utilizable (solo símbolos). */
const FALLBACK_KEY = "categoria";

export type CategoryErrorCode = "INVALID_LABEL" | "INVALID_KEY" | "RESERVED_KEY" | "INVALID_EMOJI" | "INVALID_ICON" | "INVALID_COLOR";

export class CategoryError extends Error {
  readonly code: CategoryErrorCode;

  constructor(code: CategoryErrorCode, message: string) {
    super(message);
    this.name = "CategoryError";
    this.code = code;
  }
}

/**
 * Clave de una categoría a partir de su nombre: minúsculas, sin diacríticos, lo que no sea
 * letra o cifra pasa a `-`. «Niños y cole» → `ninos-y-cole`. Cumple `CATEGORY_KEY_PATTERN`.
 */
export function categoryKeyFromName(name: string): string {
  const key = normalizeText(name)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, KEY_MAX)
    .replace(/-+$/g, "");
  return key.length > 0 ? key : FALLBACK_KEY;
}

export function isReservedCategoryKey(key: string): boolean {
  return (SYSTEM_CATEGORY_KEYS as readonly string[]).includes(key);
}

export interface CategoryAppearance {
  name: string;
  emoji: string;
  icon: string;
  hex: string;
}

/**
 * Valida y normaliza el aspecto de una categoría personalizada (RF-GAS-45 CA1): nombre de 1
 * a 40 caracteres, emoji de exactamente un grafema, icono del registro cerrado y color de
 * la paleta cerrada, guardado en minúsculas. Lanza `CategoryError` con su código.
 */
export function normalizeCategoryAppearance(input: CategoryAppearance): CategoryAppearance {
  const name = cleanText(input.name);
  if (name.length < 1 || Array.from(name).length > CATEGORY_NAME_MAX) throw new CategoryError("INVALID_LABEL", "El nombre debe tener entre 1 y 40 caracteres");
  const emoji = input.emoji.trim();
  if (!isSingleEmoji(emoji)) throw new CategoryError("INVALID_EMOJI", "El emoji debe ser exactamente uno");
  if (!(CATEGORY_ICONS as readonly string[]).includes(input.icon)) throw new CategoryError("INVALID_ICON", "Icono no admitido");
  const hex = input.hex.trim().toLowerCase();
  if (!(CATEGORY_COLORS as readonly string[]).includes(hex)) throw new CategoryError("INVALID_COLOR", "Color fuera de la paleta");
  return { name, emoji, icon: input.icon, hex };
}

/**
 * Clave de una categoría nueva: la del nombre, que no puede ser una reservada (RF-GAS-45
 * CA2). Que no esté ya en el hogar lo comprueba el servicio (`DUPLICATE_KEY`).
 */
export function newCategoryKey(name: string): string {
  const key = categoryKeyFromName(name);
  if (!CATEGORY_KEY_PATTERN.test(key)) throw new CategoryError("INVALID_KEY", "No se puede generar una clave a partir de ese nombre");
  if (isReservedCategoryKey(key)) throw new CategoryError("RESERVED_KEY", "Esa clave es de una categoría de sistema");
  return key;
}

/**
 * Clave de la copia de una categoría (RF-GAS-45 CA4): `<key>-copia`, y si ya existe,
 * `<key>-copia-2`, `-copia-3`… La base se recorta para que la clave no pase de 40.
 */
export function duplicateCategoryKey(key: string, taken: ReadonlySet<string>): string {
  for (let attempt = 1; ; attempt += 1) {
    const suffix = attempt === 1 ? "-copia" : `-copia-${attempt}`;
    const candidate = `${key.slice(0, KEY_MAX - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!taken.has(candidate) && !isReservedCategoryKey(candidate)) return candidate;
  }
}

/** Lo mínimo de una categoría para resolver el conjunto efectivo. */
export interface CategoryLike {
  key: string;
  isSystem: boolean;
  sortOrder: number;
}

/**
 * Conjunto efectivo de un hogar (RF-GAS-44): sistema ∪ personalizadas; una personalizada con
 * la misma `key` sustituye a la de sistema; orden `(sortOrder, key)`.
 */
export function effectiveCategories<T extends CategoryLike>(categories: readonly T[]): T[] {
  const customKeys = new Set(categories.filter((category) => !category.isSystem).map((category) => category.key));
  return categories
    .filter((category) => !category.isSystem || !customKeys.has(category.key))
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

// ---------------------------------------------------------------------------------------
// Etiquetas (RF-GAS-47)

export const TAG_NAME_MAX = 40;
export const DEFAULT_TAG_COLOR = "#8b5cf6";
export const TAG_COLOR_PATTERN = /^#[0-9a-f]{6}$/;

/** Nombre de etiqueta tal como se guarda: espacios recortados y colapsados. */
export function cleanTagName(name: string): string {
  return cleanText(name);
}

/** Forma con la que se compara la unicidad en el hogar: sin distinguir mayúsculas (RF-GAS-47 CA1). */
export function normalizeTagName(name: string): string {
  return cleanText(name).normalize("NFC").toLowerCase();
}

// ---------------------------------------------------------------------------------------
// Búsqueda

/** Forma en la que se guarda y se busca la descripción de un gasto: sin mayúsculas ni acentos (RF-GAS-07). */
export function searchText(value: string): string {
  return normalizeText(value);
}
