import { cleanText } from "@fogarr/core/lib/text";
import { AISLE_KEYWORD_MAX, MAX_AISLE_KEYWORDS } from "@fogarr/module-lists/domain/aisles";

/** Palabras clave tecleadas, separadas por comas o en líneas; `problem` si el servidor no las admitiría. */
export function parseKeywords(text: string): { keywords: string[]; problem: "tooMany" | "tooLong" | null } {
  const keywords = text.split(/[,;\n]/u).map(cleanText).filter(Boolean);
  const tooLong = keywords.some((keyword) => Array.from(keyword).length > AISLE_KEYWORD_MAX);
  return { keywords, problem: tooLong ? "tooLong" : keywords.length > MAX_AISLE_KEYWORDS ? "tooMany" : null };
}
