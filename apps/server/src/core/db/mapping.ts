import type { Page } from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";

/** Columna `@db.Date` → fecha civil "YYYY-MM-DD" (Prisma la entrega como medianoche UTC). */
export function plainDateFromDb(value: Date): string;
export function plainDateFromDb(value: Date | null): string | null;
export function plainDateFromDb(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

/** Fecha civil "YYYY-MM-DD" → valor para una columna `@db.Date`. */
export function plainDateToDb(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function instantFromDb(value: Date): string;
export function instantFromDb(value: Date | null): string | null;
export function instantFromDb(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/** Argumentos Prisma de paginación por cursor: se pide una fila de más para saber si hay más. */
export function cursorArgs(query: { cursor?: string | undefined; limit?: number | undefined }) {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  return {
    take: limit + 1,
    ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
  };
}

/** Convierte las filas pedidas con `cursorArgs` en `{ items, nextCursor }`. */
export function toPage<TRow extends { id: string }, TItem>(
  rows: TRow[],
  query: { limit?: number | undefined },
  map: (row: TRow) => TItem,
): Page<TItem> {
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const pageRows = rows.slice(0, limit);
  const last = pageRows.at(-1);
  return {
    items: pageRows.map(map),
    nextCursor: rows.length > limit && last ? last.id : null,
  };
}
