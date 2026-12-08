import { sql, type Expression, type ExpressionBuilder, type SelectQueryBuilder, type SqlBool } from "kysely";
import type { Page } from "@fogarr/core/contract";
import { DEFAULT_PAGE_LIMIT } from "@fogarr/core/contract";

// Las fechas civiles (`DATE`) llegan ya como "YYYY-MM-DD" (`pg-types.ts`) y se escriben
// igual: no necesitan conversión. Los instantes (`TIMESTAMPTZ`) llegan como `Date`.

export function instantFromDb(value: Date): string;
export function instantFromDb(value: Date | null): string | null;
export function instantFromDb(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/** Forma laxa de la base de datos: `keysetPage` es genérica y nombra tabla y columnas en ejecución. */
type AnyDatabase = Record<string, Record<string, unknown>>;

export interface KeysetOrder<C extends string> {
  column: C;
  direction: "asc" | "desc";
}

/**
 * Paginación por cursor (conjunto de claves) sobre UNA tabla. El cursor es el `id` de la
 * última fila de la página anterior; la página siguiente empieza justo después de esa fila
 * en el orden pedido. Se pide una fila de más para saber si hay más (`toPage`).
 *
 * - `orderBy` debe terminar en `id` (desempate único) y usar solo columnas NOT NULL.
 * - La tabla no puede llevar alias en `qb`.
 * - Los valores de orden de la fila del cursor se leen con subconsultas del constructor, de
 *   modo que con `ctx.db` también quedan acotadas: un cursor de otro hogar no encuentra fila
 *   y la página sale vacía.
 */
export function keysetPage<DB, TB extends keyof DB & string, O>(
  qb: SelectQueryBuilder<DB, TB, O>,
  options: {
    table: TB;
    orderBy: readonly KeysetOrder<keyof DB[TB] & string>[];
    query: { cursor?: string | undefined; limit?: number | undefined };
  },
): SelectQueryBuilder<DB, TB, O> {
  const { table, orderBy, query } = options;
  if (orderBy.at(-1)?.column !== "id") throw new Error("keysetPage: el orden debe terminar en la columna id");
  const column = (name: string) => sql.ref(`${table}.${name}`);

  let page = qb;
  const cursor = query.cursor;
  if (cursor) {
    page = page.where((eb) => {
      const subqueries = eb as unknown as ExpressionBuilder<AnyDatabase, string>;
      // Valor de una columna de orden en la fila del cursor.
      const atCursor = (name: string): Expression<unknown> =>
        subqueries.selectFrom(table as string).select(sql.ref(name).as("value")).where(sql.ref("id"), "=", cursor);
      // (a, b, id) «después de» el cursor: a > ca OR (a = ca AND b > cb) OR (a = ca AND b = cb AND id > cid)
      const branches = orderBy.map((order, index): Expression<SqlBool> => {
        const equals = orderBy.slice(0, index).map((previous) => eb(column(previous.column), "=", atCursor(previous.column)));
        const after = eb(column(order.column), order.direction === "asc" ? ">" : "<", atCursor(order.column));
        return eb.and([...equals, after]);
      });
      return eb.or(branches);
    });
  }
  for (const order of orderBy) page = page.orderBy(column(order.column), order.direction);
  return page.limit((query.limit ?? DEFAULT_PAGE_LIMIT) + 1);
}

/** Convierte las filas pedidas con `keysetPage` en `{ items, nextCursor }`. */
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

/**
 * Valor para una columna `jsonb`: SIEMPRE texto JSON. `pg` serializa por su cuenta los
 * objetos, pero convierte las matrices de JavaScript en matrices de PostgreSQL y manda las
 * cadenas tal cual, y ambos casos fallan o guardan otra cosa.
 */
export function jsonb(value: unknown): string {
  return JSON.stringify(value);
}
