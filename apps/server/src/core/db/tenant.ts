import type {
  ColumnType,
  DeleteQueryBuilder,
  DeleteResult,
  InsertQueryBuilder,
  InsertResult,
  Kysely,
  QueryCreator,
  SelectType,
  UpdateQueryBuilder,
  UpdateResult,
} from "kysely";
import type { DB } from "./schema";
import type { ReadableTable, WritableTable } from "./tables";
import { TenantPlugin } from "./tenant-plugin";

/** Columna que se lee pero que el llamante no puede escribir (ni al insertar ni al actualizar). */
type ReadOnlyColumn<C> = ColumnType<SelectType<C>, never, never>;

/**
 * La base de datos tal como la ve un módulo: solo las tablas de hogar (y `core_household` en
 * lectura), con `householdId` no escribible. Poner `householdId` en `values()` o en `set()`
 * no compila; leer `core_user` tampoco.
 */
export type TenantDatabase = {
  [T in ReadableTable]: T extends WritableTable
    ? { [C in keyof DB[T]]: C extends "householdId" ? ReadOnlyColumn<DB[T][C]> : DB[T][C] }
    : { [C in keyof DB[T]]: ReadOnlyColumn<DB[T][C]> };
};

/**
 * Cliente acotado a un hogar (`ctx.db`). Es deliberadamente ESTRECHO: solo expone las
 * entradas del constructor de consultas. No tiene `withoutPlugins()`, `withPlugin()`,
 * `executeQuery()`, `schema`, ni acceso a la conexión; `sql\`…\`.execute(ctx.db)` no compila.
 * Los servicios y repositorios de módulo usan SOLO este cliente (regla 3 de AGENTS.md).
 */
export interface TenantDb {
  readonly householdId: string;
  selectFrom: QueryCreator<TenantDatabase>["selectFrom"];
  insertInto<T extends WritableTable>(table: T): InsertQueryBuilder<TenantDatabase, T, InsertResult>;
  updateTable<T extends WritableTable>(table: T): UpdateQueryBuilder<TenantDatabase, T, T, UpdateResult>;
  deleteFrom<T extends WritableTable>(table: T): DeleteQueryBuilder<TenantDatabase, T, DeleteResult>;
  with: QueryCreator<TenantDatabase>["with"];
  withRecursive: QueryCreator<TenantDatabase>["withRecursive"];
  /**
   * Ejecuta `run` dentro de UNA transacción, con un cliente igual de acotado. Si ya se está
   * dentro de una transacción, se une a ella (no hay transacciones anidadas) y `options` no
   * se aplica: el aislamiento lo fija quien abrió la transacción exterior.
   */
  transaction<T>(run: (trx: TenantDb) => Promise<T>, options?: TenantTransactionOptions): Promise<T>;
}

/**
 * Opciones de una transacción nueva. Para leer varias tablas en UNA instantánea coherente
 * (p. ej. saldos y pagos pendientes), `{ isolationLevel: "repeatable read", accessMode: "read only" }`:
 * en PostgreSQL todas las consultas de la transacción ven los datos confirmados al empezar.
 */
export interface TenantTransactionOptions {
  isolationLevel?: "read committed" | "repeatable read" | "serializable";
  accessMode?: "read only" | "read write";
}

/**
 * Crea el cliente acotado a `householdId` sobre el Kysely sin acotar (o sobre una
 * transacción suya). Solo lo llama el núcleo al resolver el contexto de hogar.
 *
 * Si algún día se activa RLS, este es el sitio: `transaction()` es donde se fijaría la
 * variable de sesión del hogar (`set_config(…, true)`) antes de ejecutar `run`.
 */
export function tenantDb(root: Kysely<DB>, householdId: string): TenantDb {
  const scoped = root.withPlugin(new TenantPlugin(householdId)) as unknown as Kysely<TenantDatabase>;
  const self: TenantDb = {
    householdId,
    selectFrom: scoped.selectFrom.bind(scoped) as TenantDb["selectFrom"],
    insertInto: (table) => scoped.insertInto(table),
    updateTable: (table) => scoped.updateTable(table) as never,
    deleteFrom: (table) => scoped.deleteFrom(table) as never,
    with: scoped.with.bind(scoped) as TenantDb["with"],
    withRecursive: scoped.withRecursive.bind(scoped) as TenantDb["withRecursive"],
    transaction: (run, options) => {
      if (root.isTransaction) return run(self);
      let builder = root.transaction();
      if (options?.isolationLevel) builder = builder.setIsolationLevel(options.isolationLevel);
      if (options?.accessMode) builder = builder.setAccessMode(options.accessMode);
      return builder.execute((trx) => run(tenantDb(trx, householdId)));
    },
  };
  return Object.freeze(self);
}
