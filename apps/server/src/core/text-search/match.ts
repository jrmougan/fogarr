import { sql, type ExpressionBuilder, type ReferenceExpression, type RawBuilder, type SqlBool, type Expression } from "kysely";
import { normalizeText } from "@fogarr/core/lib/text";
import type { SearchQuery } from "@/core/kernel";

// Comparación de textos de la búsqueda (RF-NUC-120), sin extensiones de PostgreSQL ni índice
// aparte: `normalize(…, NFD)` separa las tildes de su letra y se quitan, igual que hace
// `normalizeText` en JavaScript. Una columna que YA se guarda normalizada (`searchText`,
// `descriptionSearch`) se pasa con `stored` y se ahorra el trabajo.

/** Diacríticos que quita `normalizeText`: los combinables y los que van sueltos (^ ` ¨ ¯ ´ · ¸). */
const MARKS = "[\u0300-\u036f\u005e\u0060\u00a8\u00af\u00b4\u00b7\u00b8]";
/** Palabras que se miran como mucho: una frase larga no multiplica el trabajo sin fin. */
const MAX_WORDS = 8;

/** Prepara lo que ha escrito la persona. */
export function toSearchQuery(raw: string): SearchQuery {
  const text = normalizeText(raw);
  return { text, words: [...new Set(text.split(" "))].filter((word) => word.length > 0).slice(0, MAX_WORDS) };
}

/** ¿Contiene este texto todas las palabras? Para lo que solo se puede comparar en memoria. */
export function textMatches(value: string, query: SearchQuery): boolean {
  const text = normalizeText(value);
  return query.words.length > 0 && query.words.every((word) => text.includes(word));
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);

type Columns<DB, TB extends keyof DB> = ReadonlyArray<ReferenceExpression<DB, TB>>;

export interface SearchColumns<DB, TB extends keyof DB> {
  /** Columnas con el texto tal como se escribió. */
  raw?: Columns<DB, TB>;
  /** Columnas que ya guardan el texto normalizado. */
  stored?: Columns<DB, TB>;
}

const normalized = <DB, TB extends keyof DB>(eb: ExpressionBuilder<DB, TB>, column: ReferenceExpression<DB, TB>): RawBuilder<string> =>
  sql<string>`regexp_replace(lower(normalize(coalesce(${eb.ref(column as never)}, ''), NFD)), ${MARKS}, '', 'g')`;

/**
 * Condición: cada palabra buscada está en ALGUNA de las columnas. Los comodines se buscan
 * literales. Sin palabras no encuentra nada (en vez de todo).
 */
export function matchesSearch<DB, TB extends keyof DB>(eb: ExpressionBuilder<DB, TB>, columns: SearchColumns<DB, TB>, query: SearchQuery): Expression<SqlBool> {
  if (query.words.length === 0) return eb.val(false) as unknown as Expression<SqlBool>;
  const texts = [...(columns.raw ?? []).map((column) => normalized(eb, column)), ...(columns.stored ?? []).map((column) => sql<string>`coalesce(${eb.ref(column as never)}, '')`)];
  return eb.and(
    query.words.map((word) => {
      const pattern = `%${escapeLike(word)}%`;
      return eb.or(texts.map((text) => sql<SqlBool>`${text} like ${pattern}`));
    }),
  );
}

/** Orden: 0 si la columna EMPIEZA por lo buscado, 1 si no. Se usa en `orderBy` antes que lo demás. */
export function startsWithRank<DB, TB extends keyof DB>(eb: ExpressionBuilder<DB, TB>, column: ReferenceExpression<DB, TB>, query: SearchQuery): RawBuilder<number> {
  return sql<number>`case when ${normalized(eb, column)} like ${`${escapeLike(query.text)}%`} then 0 else 1 end`;
}
