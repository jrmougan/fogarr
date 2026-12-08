// Casos que `scripts/check-raw-sql.ts` DEBE detectar (uno por línea marcada).
import { sql } from "kysely";

const id = "x";
export const bad = [
  sql`(select count(*) from "lists_item")`, // subconsulta
  sql<boolean>`exists (select 1 from core_user where id = ${id})`, // subconsulta y tabla
  sql`lists_item.name`, // nombre de tabla
  sql.raw("now()"), // sql.raw
  sql.table("core_user"), // sql.table
  sql.id("core_user"), // sql.id
];
export const good = [sql`lower(${sql.ref("name")})`, sql<number>`extract(year from ${sql.ref("date")})`];
