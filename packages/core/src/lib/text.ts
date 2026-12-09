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

const EMOJI_SEQUENCE =
  /^(?:[\u{1F1E6}-\u{1F1FF}]{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|[\u{E0020}-\u{E007F}]|\u200D\p{Extended_Pictographic})*)$/u;

/**
 * ¿Es UN emoji? Un pictograma (con sus modificadores de tono, variantes y uniones: 👩🏽‍🚀,
 * 🏳️‍🌈) o una bandera. Texto, direcciones, identificadores o varios emojis seguidos no lo son.
 */
export function isSingleEmoji(value: string): boolean {
  return value.length <= 32 && EMOJI_SEQUENCE.test(value);
}
