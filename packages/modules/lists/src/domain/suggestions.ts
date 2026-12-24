import { normalizeItemName } from "./normalize";
import { FREQUENT_LIMIT, SUGGESTIONS_LIMIT, type Suggestion } from "./types";

// Artículos frecuentes y sugerencias (docs/spec/03-listas.md, RF-LIS-20). Puro: elige lo mismo en
// el servidor y, sin conexión, en la aplicación sobre su copia del historial.

/** Lo que hace falta de un artículo recordado. */
export interface HistoryEntry {
  id: string;
  normalizedName: string;
  displayName: string;
  aisleKey: string | null;
  unit: string | null;
  lastQuantity: string | null;
  useCount: number;
  lastUsedAt: string;
  isHidden: boolean;
}

const byUse = (a: HistoryEntry, b: HistoryEntry) =>
  b.useCount - a.useCount || (a.lastUsedAt === b.lastUsedAt ? 0 : a.lastUsedAt < b.lastUsedAt ? 1 : -1) || (a.normalizedName < b.normalizedName ? -1 : a.normalizedName > b.normalizedName ? 1 : 0);

/** ¿Empieza alguna palabra del nombre por lo escrito? «le» → «Leche» y «Café con leche», no «Chocolate»; «cola» → «Coca-Cola». */
export function startsAWord(text: string, typed: string): boolean {
  const [name, wanted] = [normalizeItemName(text), normalizeItemName(typed)];
  for (let at = name.indexOf(wanted); at !== -1; at = name.indexOf(wanted, at + 1)) {
    if (at === 0 || !/[\p{L}\p{N}]/u.test(name[at - 1] ?? "")) return true;
  }
  return false;
}

/**
 * Con texto, lo que casa por principio de palabra (CA1); sin él, lo más usado (CA2). Fuera lo que
 * se pidió no sugerir (CA5) y lo que ya está pendiente en la lista abierta (`pendingNames`).
 */
export function pickSuggestions(history: readonly HistoryEntry[], options: { query?: string | undefined; pendingNames?: readonly string[]; limit?: number | undefined }): Suggestion[] {
  const wanted = normalizeItemName(options.query ?? "");
  const pending = new Set((options.pendingNames ?? []).map(normalizeItemName));
  return history
    .filter((entry) => !entry.isHidden && !pending.has(entry.normalizedName) && (wanted === "" || startsAWord(entry.normalizedName, wanted)))
    .sort(byUse)
    .slice(0, options.limit ?? (wanted === "" ? FREQUENT_LIMIT : SUGGESTIONS_LIMIT))
    .map(({ id, displayName, aisleKey, unit, lastQuantity }) => ({ id, name: displayName, aisleKey, unit, lastQuantity }));
}
