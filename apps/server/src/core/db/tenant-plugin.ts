// Plugin de Kysely que acota TODA consulta a un hogar (03-tenancy-y-seguridad.md, apartado 4,
// capa 3). Trabaja sobre el árbol de la consulta antes de compilarla a SQL:
//
//   - LECTURAS: cada tabla que aparece como origen (`FROM`, cualquier `JOIN`, `USING`, también
//     dentro de subconsultas, CTE y uniones) se sustituye por una subconsulta filtrada:
//       "lists_list"  →  (select * from "lists_list" where "householdId" = $1) as "lists_list"
//     Así el filtro no depende del tipo de unión ni de cómo esté escrito el `WHERE`.
//   - ESCRITURAS: `INSERT` fija `householdId` (pise lo que pise el llamante); `UPDATE` y
//     `DELETE` añaden el filtro al `WHERE`; `ON CONFLICT … DO UPDATE` solo actualiza filas del
//     hogar; cambiar `householdId` se RECHAZA en ejecución.
//   - Falla en cerrado: una tabla sin hogar o desconocida, una posición de tabla que este
//     código no conoce, `MERGE`, DDL, SQL crudo como consulta o un fragmento `sql` que nombre
//     una tabla o contenga una subconsulta lanzan `TenantScopeError` antes de llegar a la BD.
//
// Es código de seguridad propio sobre el árbol interno de una biblioteca 0.x: cada subida de
// Kysely exige pasar `tenant.test.ts` y `tenant.int.test.ts`. Es la PRIMERA línea, no la
// única: las claves foráneas compuestas impiden referencias entre hogares y RLS sigue como
// decisión abierta (docs/decisiones/0005-capa-de-datos-kysely.md).
import {
  AliasNode,
  AndNode,
  BinaryOperationNode,
  ColumnNode,
  FromNode,
  IdentifierNode,
  OperationNodeTransformer,
  OperatorNode,
  OrNode,
  ParensNode,
  PrimitiveValueListNode,
  ReferenceNode,
  SelectionNode,
  SelectQueryNode,
  TableNode,
  ValueListNode,
  ValueNode,
  ValuesNode,
  WhereNode,
  type AggregateFunctionNode,
  type CommonTableExpressionNameNode,
  type DeleteQueryNode,
  type FunctionNode,
  type InsertQueryNode,
  type JoinNode,
  type KyselyPlugin,
  type MergeQueryNode,
  type OperationNode,
  type PluginTransformQueryArgs,
  type PluginTransformResultArgs,
  type QueryId,
  type QueryResult,
  type RawNode,
  type RootOperationNode,
  type SelectModifierNode,
  type UnknownRow,
  type UpdateQueryNode,
  type UsingNode,
  type WithNode,
} from "kysely";
import { ALL_TABLES, APPEND_ONLY_TABLES, tableScope } from "./tables";

const HOUSEHOLD_COLUMN = "householdId";

/** Una consulta que el cliente acotado no puede garantizar que se quede en el hogar. */
export class TenantScopeError extends Error {
  constructor(message: string) {
    super(`tenantDb: ${message}`);
    this.name = "TenantScopeError";
  }
}

/**
 * Fragmentos `sql` de los ayudantes de `kysely/helpers/postgres` (`jsonArrayFrom`,
 * `jsonObjectFrom`): contienen `select`, pero su único parámetro es una subconsulta del
 * constructor, que este plugin acota como cualquier otra.
 */
const TRUSTED_FRAGMENTS: ReadonlySet<string> = new Set([
  ["(select coalesce(json_agg(agg), '[]') from ", " as agg)"].join("\u0000"),
  ["(select to_json(obj) from ", " as obj)"].join("\u0000"),
]);

/** Palabras con las que un fragmento crudo podría leer o escribir una tabla por su cuenta. */
const FORBIDDEN_SQL = /\b(select|table|insert|update|delete|merge|into|copy|truncate)\b|;|--|\/\*/i;
const TABLE_NAMES = new RegExp(`\\b(${ALL_TABLES.join("|")})\\b`, "i");

/** Motivo por el que un fragmento `sql` no es aceptable en el cliente acotado, o `null`. */
export function rawSqlProblem(fragments: readonly string[]): string | null {
  if (TRUSTED_FRAGMENTS.has(fragments.join("\u0000"))) return null;
  const text = fragments.join(" ");
  const table = TABLE_NAMES.exec(text);
  if (table) return `un fragmento sql nombra la tabla «${table[1]}»`;
  const word = FORBIDDEN_SQL.exec(text);
  if (word) return `un fragmento sql contiene «${word[0]}»`;
  return null;
}

const READ_ROOTS: ReadonlySet<string> = new Set(["SelectQueryNode"]);
const WRITE_ROOTS: ReadonlySet<string> = new Set(["InsertQueryNode", "UpdateQueryNode", "DeleteQueryNode"]);

class TenantTransformer extends OperationNodeTransformer {
  readonly #householdId: string;
  /** Nombres de CTE visibles en el punto del árbol que se está recorriendo. */
  readonly #ctes: string[] = [];

  constructor(householdId: string) {
    super();
    this.#householdId = householdId;
  }

  // ---- Predicados ---------------------------------------------------------------------

  #column(column: string, qualifier?: string): OperationNode {
    return ReferenceNode.create(ColumnNode.create(column), qualifier ? TableNode.create(qualifier) : undefined);
  }

  #equalsHousehold(column: string, qualifier?: string): OperationNode {
    return BinaryOperationNode.create(this.#column(column, qualifier), OperatorNode.create("="), ValueNode.create(this.#householdId));
  }

  /** `(<where anterior>) AND <predicado>`: los paréntesis impiden que un `OR` crudo se salte el filtro. */
  #and(existing: WhereNode | undefined, predicate: OperationNode): WhereNode {
    return WhereNode.create(existing ? AndNode.create(ParensNode.create(existing.where), predicate) : predicate);
  }

  // ---- Tablas -------------------------------------------------------------------------

  #tableName(table: TableNode): string {
    const schema = table.table.schema?.name;
    if (schema !== undefined && schema !== "public") {
      throw new TenantScopeError(`no admite tablas de otro esquema («${schema}.${table.table.identifier.name}»)`);
    }
    return table.table.identifier.name;
  }

  /** Tabla (con o sin alias) usada como ORIGEN de datos → subconsulta filtrada por hogar. */
  #source(node: OperationNode, queryId: QueryId | undefined): OperationNode {
    const table = TableNode.is(node) ? node : AliasNode.is(node) && TableNode.is(node.node) ? node.node : undefined;
    // Subconsultas, funciones de tabla, fragmentos crudos…: se recorren como cualquier nodo.
    if (!table) return this.transformNode(node, queryId);

    const name = this.#tableName(table);
    if (table.table.schema === undefined && this.#ctes.includes(name)) return node;
    const scope = tableScope(name);
    if (scope === undefined) throw new TenantScopeError(`tabla desconocida: «${name}»`);
    if (scope === "global") {
      throw new TenantScopeError(`«${name}» no es una tabla de hogar: solo la lee el núcleo con el cliente sin acotar`);
    }
    const predicate =
      scope === "household"
        ? this.#equalsHousehold("id")
        : scope === "catalog"
          ? // Catálogos: filas de sistema (hogar nulo) y las del hogar.
            ParensNode.create(
              OrNode.create(
                this.#equalsHousehold(HOUSEHOLD_COLUMN),
                BinaryOperationNode.create(this.#column(HOUSEHOLD_COLUMN), OperatorNode.create("is"), ValueNode.createImmediate(null)),
              ),
            )
          : this.#equalsHousehold(HOUSEHOLD_COLUMN);
    const filtered: SelectQueryNode = {
      ...SelectQueryNode.cloneWithSelections(SelectQueryNode.createFrom([TableNode.create(name)]), [SelectionNode.createSelectAll()]),
      where: WhereNode.create(predicate),
    };
    return AliasNode.create(filtered, AliasNode.is(node) ? node.alias : IdentifierNode.create(name));
  }

  /** Tabla DESTINO de una escritura: debe ser de hogar (o un catálogo). Devuelve su nombre y cómo se la nombra. */
  #target(node: OperationNode | undefined, operation: string): { name: string; qualifier: string } {
    const table = node && TableNode.is(node) ? node : node && AliasNode.is(node) && TableNode.is(node.node) ? node.node : undefined;
    if (!node || !table) throw new TenantScopeError(`${operation}: el destino debe ser una tabla`);
    const name = this.#tableName(table);
    const scope = tableScope(name);
    if (scope !== "tenant" && scope !== "catalog") {
      throw new TenantScopeError(`${operation}: «${name}» no es una tabla de hogar en la que se pueda escribir`);
    }
    if (operation !== "insert" && (APPEND_ONLY_TABLES as readonly string[]).includes(name)) {
      throw new TenantScopeError(`${operation}: «${name}» es de solo inserción`);
    }
    let qualifier = name;
    if (AliasNode.is(node)) {
      if (!IdentifierNode.is(node.alias)) throw new TenantScopeError(`${operation}: alias de tabla no admitido`);
      qualifier = node.alias.name;
    }
    return { name, qualifier };
  }

  #rejectHouseholdUpdates(updates: ReadonlyArray<{ column: OperationNode }> | undefined, operation: string): void {
    for (const update of updates ?? []) {
      const column = ColumnNode.is(update.column)
        ? update.column
        : ReferenceNode.is(update.column) && ColumnNode.is(update.column.column)
          ? update.column.column
          : undefined;
      if (!column) throw new TenantScopeError(`${operation}: solo se pueden asignar columnas por su nombre`);
      if (column.column.name === HOUSEHOLD_COLUMN) {
        throw new TenantScopeError(`${operation}: no se puede cambiar «${HOUSEHOLD_COLUMN}»; una fila no cambia de hogar`);
      }
    }
  }

  #withCtes<T>(withNode: WithNode | undefined, run: () => T): T {
    const names = (withNode?.expressions ?? []).map((expression) => expression.name.table.table.identifier.name);
    for (const name of names) {
      // Un CTE con nombre de tabla real ocultaría la tabla y se leería sin filtro.
      if (tableScope(name) !== undefined) throw new TenantScopeError(`un CTE no puede llamarse como una tabla («${name}»)`);
    }
    this.#ctes.push(...names);
    try {
      return run();
    } finally {
      this.#ctes.length -= names.length;
    }
  }

  // ---- Consultas ----------------------------------------------------------------------

  protected override transformSelectQuery(node: SelectQueryNode, queryId?: QueryId): SelectQueryNode {
    return this.#withCtes(node.with, () => super.transformSelectQuery(node, queryId));
  }

  protected override transformInsertQuery(node: InsertQueryNode, queryId?: QueryId): InsertQueryNode {
    return this.#withCtes(node.with, () => {
      const { into, ...rest } = node;
      const { name } = this.#target(into, "insert");
      if (node.defaultValues || !node.columns || !node.values || !ValuesNode.is(node.values)) {
        throw new TenantScopeError("insert: solo se admite `values(...)` con columnas (ni `default values` ni `insert … select`)");
      }
      if (node.onDuplicateKey || node.orAction || node.replace) throw new TenantScopeError("insert: variante no admitida");
      this.#rejectHouseholdUpdates(node.onConflict?.updates, "on conflict do update");
      if (node.onConflict?.updates && (APPEND_ONLY_TABLES as readonly string[]).includes(name)) {
        throw new TenantScopeError(`on conflict do update: «${name}» es de solo inserción`);
      }

      const transformed = super.transformInsertQuery(rest as InsertQueryNode, queryId);
      const columns = transformed.columns ?? [];
      const values = transformed.values as ValuesNode;

      // El hogar lo pone el cliente acotado, diga lo que diga el llamante.
      const index = columns.findIndex((column) => column.column.name === HOUSEHOLD_COLUMN);
      const place = <V>(row: readonly V[], value: V): V[] =>
        index >= 0 ? row.map((current, position) => (position === index ? value : current)) : [...row, value];
      const rows = values.values.map((row) =>
        PrimitiveValueListNode.is(row)
          ? PrimitiveValueListNode.create(place(row.values, this.#householdId))
          : ValueListNode.create(place<OperationNode>(row.values, ValueNode.create(this.#householdId))),
      );

      // `ON CONFLICT … DO UPDATE` actualizaría la fila en conflicto aunque fuese de otro hogar.
      const onConflict = transformed.onConflict?.updates
        ? {
            ...transformed.onConflict,
            updateWhere: this.#and(transformed.onConflict.updateWhere, this.#equalsHousehold(HOUSEHOLD_COLUMN, name)),
          }
        : transformed.onConflict;

      return {
        ...transformed,
        ...(into ? { into } : {}),
        columns: index >= 0 ? columns : [...columns, ColumnNode.create(HOUSEHOLD_COLUMN)],
        values: ValuesNode.create(rows),
        ...(onConflict ? { onConflict } : {}),
      };
    });
  }

  protected override transformUpdateQuery(node: UpdateQueryNode, queryId?: QueryId): UpdateQueryNode {
    return this.#withCtes(node.with, () => {
      const { table, ...rest } = node;
      const { qualifier } = this.#target(table, "update");
      this.#rejectHouseholdUpdates(node.updates, "update");
      const transformed = super.transformUpdateQuery(rest as UpdateQueryNode, queryId);
      return {
        ...transformed,
        ...(table ? { table } : {}),
        where: this.#and(transformed.where, this.#equalsHousehold(HOUSEHOLD_COLUMN, qualifier)),
      };
    });
  }

  protected override transformDeleteQuery(node: DeleteQueryNode, queryId?: QueryId): DeleteQueryNode {
    return this.#withCtes(node.with, () => {
      if (node.from.froms.length !== 1) throw new TenantScopeError("delete: se borra de una sola tabla");
      const { qualifier } = this.#target(node.from.froms[0], "delete");
      const transformed = super.transformDeleteQuery({ ...node, from: FromNode.create([]) }, queryId);
      return {
        ...transformed,
        from: node.from,
        where: this.#and(transformed.where, this.#equalsHousehold(HOUSEHOLD_COLUMN, qualifier)),
      };
    });
  }

  protected override transformMergeQuery(_node: MergeQueryNode): MergeQueryNode {
    throw new TenantScopeError("`merge` no está admitido");
  }

  // ---- Posiciones en las que una tabla es un ORIGEN de datos ----------------------------

  protected override transformFrom(node: FromNode, queryId?: QueryId): FromNode {
    return FromNode.create(node.froms.map((from) => this.#source(from, queryId)));
  }

  protected override transformJoin(node: JoinNode, queryId?: QueryId): JoinNode {
    const { table, ...rest } = node;
    // Se recorre sin la tabla (el `ON`) y la tabla se trata aparte, como origen.
    const transformed = super.transformJoin({ ...rest, table: FromNode.create([]) }, queryId);
    return { ...transformed, table: this.#source(table, queryId) };
  }

  protected override transformUsing(node: UsingNode, queryId?: QueryId): UsingNode {
    return { ...node, tables: node.tables.map((table) => this.#source(table, queryId)) };
  }

  // ---- Posiciones en las que una tabla es solo un NOMBRE (no se toca) -------------------

  /** `"tabla"."columna"`: el calificador nombra un origen ya filtrado. */
  protected override transformReference(node: ReferenceNode, queryId?: QueryId): ReferenceNode {
    return { ...node, column: this.transformNode(node.column, queryId) };
  }

  /** `FOR UPDATE OF "tabla"`: nombra un origen ya filtrado. */
  protected override transformSelectModifier(node: SelectModifierNode, queryId?: QueryId): SelectModifierNode {
    return node.rawModifier ? { ...node, rawModifier: this.transformNode(node.rawModifier, queryId) } : node;
  }

  protected override transformCommonTableExpressionName(node: CommonTableExpressionNameNode): CommonTableExpressionNameNode {
    return node;
  }

  /** `to_json("alias")`, `json_agg("alias")`: la fila entera de un origen ya filtrado. */
  protected override transformFunction(node: FunctionNode, queryId?: QueryId): FunctionNode {
    const transformed = super.transformFunction({ ...node, arguments: [] }, queryId);
    return { ...transformed, arguments: node.arguments.map((arg) => (TableNode.is(arg) ? arg : this.transformNode(arg, queryId))) };
  }

  protected override transformAggregateFunction(node: AggregateFunctionNode, queryId?: QueryId): AggregateFunctionNode {
    const transformed = super.transformAggregateFunction({ ...node, aggregated: [] }, queryId);
    return { ...transformed, aggregated: node.aggregated.map((arg) => (TableNode.is(arg) ? arg : this.transformNode(arg, queryId))) };
  }

  /** Cualquier otra aparición de una tabla es una posición que este plugin no conoce: se rechaza. */
  protected override transformTable(node: TableNode): TableNode {
    throw new TenantScopeError(`tabla «${node.table.identifier.name}» en una posición no admitida`);
  }

  // ---- SQL crudo ----------------------------------------------------------------------

  protected override transformRaw(node: RawNode, queryId?: QueryId): RawNode {
    const problem = rawSqlProblem(node.sqlFragments);
    if (problem) {
      throw new TenantScopeError(`${problem}: las tablas y las subconsultas se escriben con el constructor de consultas, que es lo que se acota por hogar`);
    }
    // `sql.id(...)` puede escribir el nombre de una tabla sin pasar por un nodo de tabla.
    if (node.parameters.some((parameter) => IdentifierNode.is(parameter))) {
      throw new TenantScopeError("`sql.id` no está admitido: usa `sql.ref` para columnas");
    }
    // Las tablas pasadas con `sql.table(...)` caen en `transformTable` y se rechazan.
    return super.transformRaw(node, queryId);
  }
}

/**
 * Plugin de hogar. Uno por hogar; se instala con `tenantDb()` y no se usa suelto.
 * `readOnly` rechaza además toda escritura (para contextos de solo lectura).
 */
export class TenantPlugin implements KyselyPlugin {
  readonly householdId: string;

  constructor(householdId: string) {
    if (typeof householdId !== "string" || householdId === "") {
      throw new TenantScopeError("el identificador de hogar es obligatorio");
    }
    this.householdId = householdId;
  }

  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    const { node } = args;
    if (!READ_ROOTS.has(node.kind) && !WRITE_ROOTS.has(node.kind)) {
      throw new TenantScopeError(
        node.kind === "RawNode"
          ? "no ejecuta SQL crudo como consulta: escribe la consulta con el constructor"
          : `tipo de consulta no admitido (${node.kind})`,
      );
    }
    return new TenantTransformer(this.householdId).transformNode(node, args.queryId);
  }

  async transformResult(args: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
    return args.result;
  }
}
