import type { Expression, ExpressionBuilder, SqlBool } from "kysely";
import type { TenantDatabase, TenantDb, WritableTable } from "@/core/db";
import type { ExportTableDecision, HouseholdExporter, HouseholdExportScope } from "@/core/kernel";

// Exportación declarativa de tablas (RF-NUC-134). Cada tabla enumera las columnas que salen y
// las que no, con su motivo; una columna nueva que nadie haya decidido NO COMPILA. Así un hash o
// una clave añadidos mañana no acaban en un ZIP por descuido, ni un dato se pierde en silencio.

type ColumnOf<T extends WritableTable> = Exclude<keyof TenantDatabase[T] & string, "householdId">;

interface TableExportFields<T extends WritableTable, C extends readonly ColumnOf<T>[], O> {
  table: T;
  /** Nombre de la colección en el JSON. */
  as: string;
  /** Columnas que se exportan, con su nombre. */
  columns: C;
  /** Columnas que NO se exportan: `{ columna: "motivo" }`. `householdId` se omite siempre. */
  omit?: O;
  /** Tipo de entidad del descriptor al que corresponde cada fila (por su `id`), si lo hay. */
  entity?: string;
  /** Filas que salen; por defecto, todas las del hogar. Es donde se aplica la visibilidad. */
  where?: (eb: ExpressionBuilder<TenantDatabase, T>, scope: HouseholdExportScope) => Expression<SqlBool>;
}

type Undecided<T extends WritableTable, C extends readonly ColumnOf<T>[], O> = Exclude<ColumnOf<T>, C[number] | keyof O>;

/** Definición ya comprobada, sin los tipos de su tabla. */
export interface TableExport {
  table: WritableTable;
  as: string;
  columns: readonly string[];
  omit: Readonly<Record<string, string>>;
  entity?: string;
  where?: (eb: never, scope: HouseholdExportScope) => Expression<SqlBool>;
}

/**
 * Declara cómo se exporta una tabla. Si falta por decidir alguna columna, el error de tipos la
 * nombra en `undecidedColumns`.
 */
export function exportTable<T extends WritableTable, const C extends readonly ColumnOf<T>[], const O extends Partial<Record<ColumnOf<T>, string>> = {}>(
  definition: TableExportFields<T, C, O> & ([Undecided<T, C, O>] extends [never] ? unknown : { undecidedColumns: Undecided<T, C, O> }),
): TableExport {
  return { ...definition, omit: (definition.omit ?? {}) as Record<string, string> } as unknown as TableExport;
}

const PAGE = 500;

type AnyRow = Record<string, unknown>;

/** Forma laxa del constructor: las definiciones ya están comprobadas contra los tipos de su tabla. */
interface LooseQuery {
  select(columns: readonly string[]): LooseQuery;
  where(...args: unknown[]): LooseQuery;
  orderBy(column: string): LooseQuery;
  limit(count: number): LooseQuery;
  execute(): Promise<AnyRow[]>;
}

/** Filas de una tabla, por páginas de 500 en orden de `id`: en memoria solo está la página en curso. */
export async function* readTable(definition: TableExport, scope: HouseholdExportScope): AsyncGenerator<AnyRow> {
  const from = (db: TenantDb) => (db.selectFrom as unknown as (table: string) => LooseQuery)(definition.table);
  let base = from(scope.db).select(definition.columns);
  const { where } = definition;
  if (where) base = base.where((eb: never) => where(eb, scope));
  if (!definition.columns.includes("id")) {
    // Tablas de relación sin `id` (accesos por módulo, asignados): pequeñas, en una consulta.
    let query = base;
    for (const column of definition.columns) if (column.endsWith("Id")) query = query.orderBy(column);
    yield* await query.execute();
    return;
  }
  let last: unknown;
  for (;;) {
    const page = await (last === undefined ? base : base.where("id", ">", last)).orderBy("id").limit(PAGE).execute();
    yield* page;
    if (page.length < PAGE) return;
    last = page.at(-1)?.["id"];
  }
}

/** Crea el `providers.export` de un módulo a partir de sus tablas. */
export function tableExporter(options: {
  formatVersion: number;
  tables: readonly TableExport[];
  /** Tablas del módulo que no se exportan, con el motivo. */
  omittedTables?: Readonly<Partial<Record<WritableTable, string>>>;
  /** Entidades que quien exporta no puede ver, por tipo (`ExportSink.hidden`). */
  hidden?: (scope: HouseholdExportScope) => Promise<Readonly<Record<string, readonly string[]>>>;
}): HouseholdExporter {
  const decisions: Partial<Record<WritableTable, ExportTableDecision>> = {};
  for (const definition of options.tables) decisions[definition.table] = "exported";
  for (const [table, reason] of Object.entries(options.omittedTables ?? {})) decisions[table as WritableTable] = { omitted: reason };
  return {
    formatVersion: options.formatVersion,
    tables: decisions,
    async export(scope, sink) {
      for (const [entityType, ids] of Object.entries((await options.hidden?.(scope)) ?? {})) sink.hidden(entityType, ids);
      for (const definition of options.tables) {
        const { entity } = definition;
        await sink.collection(
          definition.as,
          (async function* () {
            for await (const row of readTable(definition, scope)) {
              if (entity !== undefined) sink.entities(entity, [row["id"] as string]);
              yield row;
            }
          })(),
        );
      }
    },
  };
}
