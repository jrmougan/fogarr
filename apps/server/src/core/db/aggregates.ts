import type { ExpressionBuilder, ExpressionWrapper, ReferenceExpression } from "kysely";

/**
 * Suma de una columna entera (céntimos, unidades…) como `number`:
 * `coalesce(sum(col), 0)::int8`. Sin filas devuelve 0, no `null`.
 *
 * Por qué existe: en PostgreSQL `sum(integer)` es `bigint` y `sum(bigint)` es `numeric`; el
 * tipo que se le ponga a `eb.fn.sum<number>()` es solo una afirmación. Aquí el resultado se
 * convierte SIEMPRE a `bigint` y el analizador del pool (`pg-types.ts`) lo entrega como
 * `number`, con error si no cabe en un entero seguro.
 */
export function sumInt<DB, TB extends keyof DB>(
  eb: ExpressionBuilder<DB, TB>,
  column: ReferenceExpression<DB, TB>,
): ExpressionWrapper<DB, TB, number> {
  return eb.cast<number>(eb.fn.coalesce(eb.fn.sum(column), eb.lit(0)), "int8");
}
