// Rellena un hogar con datos en TODAS sus tablas, para las pruebas que recorren el esquema entero
// (borrar un hogar, RF-NUC-28). Las tablas, sus columnas y sus claves foráneas salen del catálogo de
// PostgreSQL: una tabla nueva entra sola y, si sus CHECK piden algo más, la inserción falla y dice cuál.
import { createId } from "@fogarr/core/lib/ids";
import { sql, type Transaction } from "kysely";
import type { DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { resetSyncLog } from "@/core/sync";

type Row = Record<string, unknown>;
/** Identificadores insertados, por tabla y en orden. */
export type FilledIds = Record<string, string[]>;
/**
 * Lo que una tabla necesita además de lo obligatorio, por fila: un objeto, o varios para varias filas.
 * Una columna a `null` se deja sin rellenar, también si es una clave foránea.
 */
export type RowOverrides = Record<string, (ids: FilledIds) => Row | Row[]>;

interface Column {
  table: string;
  name: string;
  type: string;
  notNull: boolean;
  hasDefault: boolean;
  firstLabel: string | null;
}
interface ForeignKey {
  table: string;
  column: string;
  target: string;
}

/** Tablas con `householdId`, en orden alfabético. */
export async function householdTables(): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    select t.relname as name from pg_class t join pg_attribute a on a.attrelid = t.oid and a.attname = 'householdId' and not a.attisdropped
    where t.relkind = 'r' and t.relnamespace = 'public'::regnamespace order by 1`.execute(getRootDb());
  return rows.map((row) => row.name);
}

/** Tablas cuyo `householdId` cae en cascada con el hogar, en orden alfabético. */
export async function cascadingTables(): Promise<string[]> {
  const { rows } = await sql<{ name: string }>`
    select distinct t.relname as name from pg_constraint c join pg_class t on t.oid = c.conrelid
    where c.contype = 'f' and c.confrelid = 'core_household'::regclass and c.confdeltype = 'c'
      and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any(c.conkey) and a.attname = 'householdId')
    order by 1`.execute(getRootDb());
  return rows.map((row) => row.name);
}

/** Tablas de `tables` sin ninguna fila de ese hogar. */
export async function emptyTablesOf(householdId: string, tables: readonly string[]): Promise<string[]> {
  const empty: string[] = [];
  for (const table of tables) {
    const { rows } = await sql`select 1 from ${sql.id(table)} where "householdId" = ${householdId} limit 1`.execute(getRootDb());
    if (rows.length === 0) empty.push(table);
  }
  return empty;
}

/**
 * Todas las filas de TODAS las tablas públicas, como texto JSON (así cuentan las columnas de cualquier
 * tipo), separadas en las que nombran alguno de `traces` y las que no. Sin las tablas vacías.
 */
export async function dumpDatabase(traces: readonly string[]): Promise<{ named: Record<string, string[]>; rest: Record<string, string[]> }> {
  const { rows: tables } = await sql<{ name: string }>`select relname as name from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace order by 1`.execute(getRootDb());
  const named: Record<string, string[]> = {};
  const rest: Record<string, string[]> = {};
  for (const { name } of tables) {
    const { rows } = await sql<{ line: string }>`select to_jsonb(t)::text as line from ${sql.id(name)} t order by 1`.execute(getRootDb());
    for (const { line } of rows) ((traces.some((trace) => line.includes(trace)) ? named : rest)[name] ??= []).push(line);
  }
  return { named, rest };
}

async function readCatalog(): Promise<{ columns: Column[]; foreignKeys: ForeignKey[] }> {
  const root = getRootDb();
  // Sin las que numera siempre la base de datos (`GENERATED ALWAYS`): no admiten un valor.
  const columns = await sql<Column>`
    select t.relname as "table", a.attname as "name", format_type(a.atttypid, null) as "type", a.attnotnull as "notNull", a.atthasdef as "hasDefault",
      (select e.enumlabel from pg_enum e where e.enumtypid = a.atttypid order by e.enumsortorder limit 1) as "firstLabel"
    from pg_attribute a join pg_class t on t.oid = a.attrelid
    where t.relkind = 'r' and t.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped and a.attidentity <> 'a'`.execute(root);
  // De una clave compuesta (`householdId`, x) interesa x.
  const foreignKeys = await sql<ForeignKey>`
    select c.conrelid::regclass::text as "table", a.attname as "column", c.confrelid::regclass::text as "target"
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace and a.attname <> 'householdId'`.execute(root);
  return { columns: columns.rows, foreignKeys: foreignKeys.rows };
}

function sampleValue(column: Column): unknown {
  if (column.firstLabel !== null) return column.firstLabel;
  if (column.type.endsWith("[]")) return [];
  if (column.type === "date") return "2030-01-05";
  if (column.type.startsWith("timestamp")) return new Date("2030-01-05T10:00:00.000Z");
  if (column.type === "boolean") return false;
  if (column.type.startsWith("json")) return "{}";
  if (["integer", "bigint", "smallint", "numeric"].includes(column.type)) return 1;
  return `dato-${createId()}`;
}

/**
 * Inserta al menos una fila en cada tabla del hogar, con TODAS sus claves foráneas puestas: es lo que
 * más estorba al borrar. `userId` va donde se pida una cuenta. El hogar ya existe; las tablas en las que
 * ya tiene filas reciben otra.
 */
export async function fillHousehold(target: { householdId: string; userId: string }, overrides: RowOverrides): Promise<FilledIds> {
  const { columns, foreignKeys } = await readCatalog();
  const tables = await householdTables();
  const ids: FilledIds = {};
  const columnsOf = (table: string) => columns.filter((column) => column.table === table);
  const keyOf = (table: string, column: string) => foreignKeys.find((key) => key.table === table && key.column === column);
  const references = (table: string, onlyRequired: boolean) =>
    columnsOf(table)
      .filter((column) => column.notNull || !onlyRequired)
      .flatMap((column) => keyOf(table, column.name)?.target ?? [])
      .filter((name) => name !== table && tables.includes(name));

  const insert = async (trx: Transaction<DB>, table: string) => {
    const given = overrides[table]?.(ids) ?? {};
    ids[table] = [];
    for (const extra of Array.isArray(given) ? given : [given]) {
      const row: Row = {};
      for (const column of columnsOf(table)) {
        const target_ = keyOf(table, column.name)?.target;
        if (column.name in extra) row[column.name] = extra[column.name];
        else if (column.name === "householdId") row["householdId"] = target.householdId;
        else if (column.name === "id") row["id"] = createId();
        else if (target_ === "core_user") row[column.name] = target.userId;
        else if (target_ !== undefined && ids[target_]?.[0] !== undefined && target_ !== table) row[column.name] = ids[target_][0];
        else if (column.notNull && !column.hasDefault) row[column.name] = sampleValue(column);
      }
      const names = Object.keys(row);
      try {
        await sql`insert into ${sql.id(table)} (${sql.join(names.map((name) => sql.id(name)))}) values (${sql.join(names.map((name) => sql.val(row[name])))})`.execute(trx);
      } catch (error) {
        throw new Error(`no se ha podido rellenar ${table}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      if (typeof row["id"] === "string") ids[table].push(row["id"]);
    }
  };

  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      // Las tablas replicadas se escriben a mano: se reinicia su registro, como hace el importador.
      await resetSyncLog(trx, [target.householdId]);
      const pending = new Set(tables);
      while (pending.size > 0) {
        // Mejor una a la que ya no le falte ninguna clave; si no hay, una a la que solo le falten opcionales.
        const next = [false, true].flatMap((onlyRequired) => [...pending].filter((table) => !references(table, onlyRequired).some((name) => pending.has(name))))[0];
        if (next === undefined) throw new Error(`tablas que se exigen unas a otras: ${[...pending].join(", ")}`);
        await insert(trx, next);
        pending.delete(next);
      }
      // Claves opcionales que apuntan a una tabla rellenada después.
      for (const { table, column, target: referenced } of foreignKeys) {
        const id = ids[referenced]?.[0];
        const given = overrides[table]?.(ids) ?? {};
        if (id === undefined || !tables.includes(table) || referenced === table || (Array.isArray(given) ? given : [given]).some((extra) => column in extra)) continue;
        await sql`update ${sql.id(table)} set ${sql.id(column)} = ${id} where "householdId" = ${target.householdId} and ${sql.id(column)} is null`.execute(trx);
      }
    });
  return ids;
}
