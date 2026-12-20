import {
  sql,
  type ColumnType,
  type DeleteQueryBuilder,
  type DeleteResult,
  type InsertQueryBuilder,
  type InsertResult,
  type Kysely,
  type QueryCreator,
  type SelectType,
  type UpdateQueryBuilder,
  type UpdateResult,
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
  /**
   * Bloqueo de aviso (`pg_advisory_xact_lock`) sobre una clave del HOGAR, hasta el final de la
   * transacción. Serializa escrituras que un `FOR UPDATE` no puede serializar porque aún no
   * hay filas que bloquear (huecos: dos reglas nuevas que se solaparían). La clave la elige el
   * módulo (`"<modulo>.<recurso>:<id>"`) y se combina con el hogar: dos hogares nunca se
   * esperan por la misma clave. Fuera de una transacción lanza error (el bloqueo se soltaría
   * al instante). Varias claves en una transacción: pídelas siempre en el mismo orden.
   */
  lockKey(key: string): Promise<void>;
  /**
   * SOLO para `@/core/sync` (`recordChange`): reserva `count` revisiones consecutivas de
   * `core_household.syncRevision` y devuelve la última. Bloquea la fila del hogar hasta el final
   * de la transacción, y de eso depende el protocolo: las revisiones se confirman en su orden.
   * Fuera de una transacción lanza error (la revisión se confirmaría sin su cambio). Es la única
   * escritura de `core_household` que se puede hacer desde el cliente acotado.
   */
  allocateSyncRevisions(count: number): Promise<number>;
  /**
   * Ejecuta `run` dentro de un punto de guardado de la transacción en curso: si lanza, se
   * deshace SOLO lo que escribió `run` y se relanza el error; la transacción sigue viva y
   * quien llama decide si continúa. Fuera de una transacción lanza error. Dentro de `run` no
   * se lanzan consultas en paralelo con las de fuera: comparten conexión.
   */
  savepoint<T>(run: () => Promise<T>): Promise<T>;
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
 * El bloqueo de `TenantDb.lockKey`, sobre una conexión cualquiera (también la de una prueba,
 * para fijar el instante de una carrera). Un módulo no tiene un Kysely que pasarle: usa `lockKey`.
 * `hashtextextended` da un bigint: el espacio de claves de 64 bits de PostgreSQL.
 */
export async function lockHouseholdKey(db: Kysely<DB>, householdId: string, key: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`${householdId}:${key}`}, 0))`.execute(db);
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
    lockKey: async (key) => {
      if (!root.isTransaction) throw new Error("tenantDb.lockKey: solo dentro de una transacción");
      if (typeof key !== "string" || key === "") throw new Error("tenantDb.lockKey: la clave es obligatoria");
      await lockHouseholdKey(root, householdId, key);
    },
    allocateSyncRevisions: async (count) => {
      if (!root.isTransaction) throw new Error("tenantDb.allocateSyncRevisions: solo dentro de una transacción");
      if (!Number.isInteger(count) || count < 1) throw new Error("tenantDb.allocateSyncRevisions: cantidad no válida");
      const row = await root
        .updateTable("core_household")
        .set((eb) => ({ syncRevision: eb("syncRevision", "+", count) }))
        .where("id", "=", householdId)
        .returning("syncRevision")
        .executeTakeFirstOrThrow();
      return row.syncRevision;
    },
    savepoint: async (run) => {
      if (!root.isTransaction) throw new Error("tenantDb.savepoint: solo dentro de una transacción");
      // El mismo nombre vale anidado: PostgreSQL usa siempre el más reciente.
      await sql`savepoint fogarr_savepoint`.execute(root);
      let result;
      try {
        result = await run();
      } catch (error) {
        await sql`rollback to savepoint fogarr_savepoint`.execute(root);
        await sql`release savepoint fogarr_savepoint`.execute(root);
        throw error;
      }
      await sql`release savepoint fogarr_savepoint`.execute(root);
      return result;
    },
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
