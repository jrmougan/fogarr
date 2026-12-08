/** Utilidades puras de texto. */

/** Minúsculas, sin diacríticos y con los espacios colapsados: para comparar y buscar. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Recorta espacios y colapsa los interiores, conservando mayúsculas y tildes. */
export function cleanText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Trunca a `max` caracteres (contando grafemas simples) añadiendo «…» si recorta. */
export function truncate(value: string, max: number): string {
  if (max < 1) throw new RangeError("truncate: max debe ser >= 1");
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return `${chars.slice(0, max - 1).join("")}…`;
}
