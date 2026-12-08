// Analizadores de tipos de PostgreSQL del `Pool` de fogarr. Son POR POOL (opción `types`),
// no globales: no cambian el comportamiento de `pg` para otras bibliotecas del proceso.
//
//   DATE (1082)     → cadena "YYYY-MM-DD". Una fecha civil no es un instante (regla 5 de
//                     AGENTS.md); el analizador por defecto la convertiría en un `Date` a
//                     medianoche LOCAL y podría desplazar el día.
//   INT8 (20)       → `number`, con error si no es un entero seguro. `count(*)` y la suma de
//                     una columna `INTEGER` devuelven `bigint`, que `pg` entrega como cadena
//                     por defecto: `"6000" + 1` sería `"60001"`. Los importes son céntimos
//                     enteros y caben de sobra en 2^53; si algo no cabe, falla en vez de
//                     perder precisión.
//   NUMERIC (1700)  → se queda como CADENA (comportamiento por defecto de `pg`): es exacto y
//                     nunca pasa por `float`. La suma de una columna `BIGINT` y `avg()`
//                     devuelven `numeric`: para dinero usa `sumInt()` de `./aggregates`.
//
// Las matrices `date[]` y `bigint[]` NO se tratan (no hay ninguna columna así): llegarían con
// el analizador por defecto de `pg`. `kysely-codegen` genera los tipos con las mismas
// decisiones (`scripts/db-types.ts`).
import pg from "pg";

export const PG_OID = { INT8: 20, DATE: 1082, NUMERIC: 1700 } as const;

/** `bigint` de PostgreSQL → `number`; lanza si se sale del rango de enteros seguros. */
export function parseInt8(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`bigint fuera del rango de enteros seguros de JavaScript: ${value}`);
  }
  return parsed;
}

const identity = (value: string): string => value;

/** Opción `types` del `Pool`. Solo cambia el formato de texto (el que usa `pg`). */
export const pgTypes: pg.CustomTypesConfig = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    if (format !== "binary") {
      if (oid === PG_OID.DATE) return identity;
      if (oid === PG_OID.INT8) return parseInt8;
    }
    // La sobrecarga de `pg` distingue texto y binario; aquí se delega tal cual.
    return pg.types.getTypeParser(oid, format as "text");
  },
} as pg.CustomTypesConfig;
