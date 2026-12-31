// Utilidades de las pruebas de INTEGRACIÓN (`*.int.test.ts`): PostgreSQL real.
// Se ejecutan con `pnpm test:int` y necesitan DATABASE_URL apuntando a una base de datos
// con las migraciones aplicadas (las aplica sola la preparación global de las pruebas,
// `integration.setup.ts`; a mano, `pnpm db:migrate`). No se reexportan desde
// `@/core/testing` para que las pruebas unitarias no abran conexiones.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createId } from "@fogarr/core/lib/ids";
import type { HouseholdType, MemberRole } from "@fogarr/core/kernel";
import { sql, type Transaction } from "kysely";
import { lockHouseholdKey, type DB } from "@/core/db";
import { createDatabase, disconnectRootDb, getPool, getRootDb } from "@/core/db/root";
import { getDatabaseUrl } from "@/core/config";
import { resetSyncLog } from "@/core/sync";
import { loadInstalledMigrations } from "../../../scripts/migrate/files";
import { runMigrations } from "../../../scripts/migrate/runner";

/**
 * ¿Hay base de datos para las pruebas de integración? En local, sin DATABASE_URL, las
 * pruebas se saltan; en CI su ausencia es un error (no deben saltarse en silencio).
 */
export function integrationDatabaseAvailable(env: Record<string, string | undefined> = process.env): boolean {
  if (getDatabaseUrl(env)) return true;
  if (env["CI"]) throw new Error("Las pruebas de integración necesitan DATABASE_URL en CI");
  return false;
}

export interface TestHousehold {
  householdId: string;
  userId: string;
  memberId: string;
}

/** Crea un hogar real con un usuario y su miembro. Los identificadores son únicos por ejecución. */
export async function createTestHousehold(
  options: {
    name?: string;
    type?: HouseholdType;
    role?: MemberRole;
    modules?: readonly string[];
  } = {},
): Promise<TestHousehold> {
  const suffix = randomUUID();
  const ids = { householdId: createId(), userId: createId(), memberId: createId() };
  const modules = options.modules ?? ["expenses", "lists"];
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      await trx
        .insertInto("core_user")
        .values({ id: ids.userId, name: `Prueba ${suffix}`, email: `prueba-${suffix}@fogarr.test` })
        .execute();
      await trx
        .insertInto("core_household")
        .values({
          id: ids.householdId,
          name: options.name ?? `Hogar ${suffix}`,
          type: options.type ?? "HOME",
          timezone: "Europe/Madrid",
          createdByUserId: ids.userId,
        })
        .execute();
      if (modules.length > 0) {
        await trx
          .insertInto("core_household_module")
          .values(modules.map((moduleId) => ({ householdId: ids.householdId, moduleId, enabled: true })))
          .execute();
      }
      await trx
        .insertInto("core_member")
        .values({
          id: ids.memberId,
          householdId: ids.householdId,
          userId: ids.userId,
          displayName: "Prueba",
          role: options.role ?? "OWNER",
        })
        .execute();
    });
  return ids;
}

/** Borra lo creado por `createTestHousehold` (los datos del hogar caen en cascada). */
export async function removeTestHouseholds(households: readonly TestHousehold[]): Promise<void> {
  if (households.length === 0) return;
  const root = getRootDb();
  await root
    .deleteFrom("core_household")
    .where("id", "in", households.map((item) => item.householdId))
    .execute();
  await root
    .deleteFrom("core_user")
    .where("id", "in", households.map((item) => item.userId))
    .execute();
}

/**
 * Kysely sin acotar, para que una prueba de integración de fuera de `core/**` prepare o
 * compruebe filas directamente (usuarios, sesiones). Solo para pruebas.
 */
export function integrationDb(): ReturnType<typeof getRootDb> {
  return getRootDb();
}

/**
 * Escribe a mano filas de tablas replicadas (listas y elementos), como haría el importador: en una
 * transacción que reinicia la sincronización de esos hogares, que es lo que admite el guardián
 * (`./sync-guard`). Para preparar datos sin pasar por los servicios.
 */
export async function seedReplicated(householdIds: readonly string[], run: (trx: Transaction<DB>) => Promise<unknown>): Promise<void> {
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      await run(trx);
      await resetSyncLog(trx, householdIds);
    });
}

/**
 * Ejecuta `run` en una transacción con unos disparadores desactivados (solo dentro de ella:
 * `ALTER TABLE` también se deshace o se confirma con la transacción). Para que una prueba
 * reproduzca datos anteriores a una restricción, como un libro mayor descuadrado. Los
 * eventos de un disparador desactivado no se encolan, así que tampoco se comprueban al COMMIT.
 */
export async function withTriggersDisabled(
  table: string,
  triggers: readonly string[],
  run: (trx: Transaction<DB>) => Promise<void>,
): Promise<void> {
  await getRootDb()
    .transaction()
    .execute(async (trx) => {
      for (const trigger of triggers) await sql`ALTER TABLE ${sql.id(table)} DISABLE TRIGGER ${sql.id(trigger)}`.execute(trx);
      await run(trx);
      for (const trigger of triggers) await sql`ALTER TABLE ${sql.id(table)} ENABLE TRIGGER ${sql.id(trigger)}`.execute(trx);
    });
}

/**
 * Hace fallar toda inserción en `table` mientras dura `run`: al insertar o, con `atCommit`, al confirmar la
 * transacción, con todo ya escrito. Para comprobar que un fallo a mitad no deja nada.
 */
export async function withFailingInserts(table: string, options: { atCommit: boolean }, run: () => Promise<void>): Promise<void> {
  const db = getRootDb();
  const on = sql.id(table);
  await sql`CREATE FUNCTION test_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fallo provocado'; END $$`.execute(db);
  try {
    if (options.atCommit) await sql`CREATE CONSTRAINT TRIGGER test_boom AFTER INSERT ON ${on} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_boom()`.execute(db);
    else await sql`CREATE TRIGGER test_boom BEFORE INSERT ON ${on} FOR EACH ROW EXECUTE FUNCTION test_boom()`.execute(db);
    await run();
  } finally {
    await sql`DROP FUNCTION test_boom() CASCADE`.execute(db);
  }
}

/**
 * Quita el guardián de la sincronización (`./sync-guard`) de unas tablas, en la base de datos recién
 * creada de ESTE fichero: para quien las escribe sin pasar por su módulo y sin dispositivos que
 * sincronizar (el importador en una instancia nueva, un proveedor de mentira).
 */
export async function withoutSyncGuard(tables: readonly string[]): Promise<void> {
  for (const table of tables) await sql`ALTER TABLE ${sql.id(table)} DISABLE TRIGGER USER`.execute(getRootDb());
}

export interface FreshDatabase {
  url: string;
  /** Cierra el pool del proceso, borra la base de datos y restaura `DATABASE_URL`. */
  drop(): Promise<void>;
}

const freshDatabaseHooks: Array<(url: string) => Promise<void>> = [];

/** Se ejecuta sobre cada base de datos que crea `useFreshDatabase`, ya migrada. Para los ficheros `setupFiles`. */
export function onFreshDatabase(hook: (url: string) => Promise<void>): void {
  freshDatabaseHooks.push(hook);
}

/**
 * Base de datos RECIÉN CREADA y migrada, y `DATABASE_URL` del proceso apuntando a ella: para
 * las pruebas que necesitan una instalación vacía (el asistente solo funciona sin usuarios)
 * sin borrar nada de la base de datos compartida. El usuario de `DATABASE_URL` necesita
 * permiso CREATEDB.
 */
export async function useFreshDatabase(prefix = "fogarr_test"): Promise<FreshDatabase> {
  const adminUrl = getDatabaseUrl();
  if (!adminUrl) throw new Error("useFreshDatabase necesita DATABASE_URL");
  const name = `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const admin = async (statement: string) => {
    const handle = createDatabase(adminUrl);
    try {
      await handle.pool.query(statement);
    } finally {
      await handle.db.destroy();
    }
  };
  await admin(`CREATE DATABASE "${name}"`);
  const target = new URL(adminUrl);
  target.pathname = `/${name}`;
  const url = target.toString();
  await runMigrations({ connectionString: url, migrations: loadInstalledMigrations(), serverVersion: "test", log: () => {} });
  for (const hook of freshDatabaseHooks) await hook(url);
  await disconnectRootDb();
  process.env["DATABASE_URL"] = url;
  return {
    url,
    async drop() {
      await disconnectRootDb();
      process.env["DATABASE_URL"] = adminUrl;
      await admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    },
  };
}

/**
 * Deja el esquema de pg-boss en un estado con el que la cola NO puede arrancar (un esquema
 * `pgboss` que no es el suyo), o lo borra para que lo instale de cero. Para probar qué hace
 * el servidor cuando la cola falla.
 */
export async function sabotageJobsSchema(broken: boolean): Promise<void> {
  const pool = getPool();
  await pool.query('DROP SCHEMA IF EXISTS "pgboss" CASCADE');
  if (broken) {
    await pool.query('CREATE SCHEMA "pgboss"');
    await pool.query('CREATE TABLE "pgboss"."version" ("version" int PRIMARY KEY)');
    await pool.query('INSERT INTO "pgboss"."version" VALUES (999999)');
  }
}

/** Estados de los trabajos de una cola de pg-boss, por orden de creación. */
export async function jobStates(name: string): Promise<string[]> {
  const result = await getPool().query<{ state: string }>('SELECT state::text AS state FROM "pgboss"."job" WHERE name = $1 ORDER BY created_on, id', [name]);
  return result.rows.map((row) => row.state);
}

/** Crea una base de datos VACÍA (sin migrar) junto a la de `DATABASE_URL` y devuelve su URL y cómo borrarla. */
export async function createEmptyDatabase(prefix = "fogarr_empty"): Promise<{ url: string; drop(): Promise<void> }> {
  const adminUrl = getDatabaseUrl();
  if (!adminUrl) throw new Error("createEmptyDatabase necesita DATABASE_URL");
  const name = `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const admin = async (statement: string) => {
    const handle = createDatabase(adminUrl);
    try {
      await handle.pool.query(statement);
    } finally {
      await handle.db.destroy();
    }
  };
  await admin(`CREATE DATABASE "${name}"`);
  const target = new URL(adminUrl);
  target.pathname = `/${name}`;
  return { url: target.toString(), drop: () => admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`) };
}

/**
 * ¿Están `pg_dump` y `psql` y son al menos de la versión mayor del servidor de pruebas (18)?
 * Las pruebas de copias los necesitan de verdad. En local, sin ellos, se saltan; en CI su
 * ausencia es un error (el trabajo de integración instala `postgresql-client-18`).
 */
export function postgresClientAvailable(env: Record<string, string | undefined> = process.env): boolean {
  const major = (tool: string) => {
    const result = spawnSync(tool, ["--version"], { encoding: "utf8" });
    return result.status === 0 ? Number(/(\d+)\./.exec(result.stdout)?.[1] ?? 0) : 0;
  };
  if (major("pg_dump") >= 18 && major("psql") >= 18) return true;
  if (env["CI"]) throw new Error("Las pruebas de copias de seguridad necesitan pg_dump y psql 18 en CI (postgresql-client-18)");
  return false;
}

/**
 * Abre, aparte, una transacción que hace `lock` y la deja abierta hasta `release()`: el otro
 * lado de una carrera, con el instante del cruce fijado por la prueba.
 */
export async function holdInTransaction(lock: (trx: ReturnType<typeof getRootDb>) => Promise<unknown>): Promise<{ release(): Promise<void> }> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  let ready: () => void = () => undefined;
  const locked = new Promise<void>((resolve) => (ready = resolve));
  const done = getRootDb()
    .transaction()
    .execute(async (trx) => {
      await lock(trx);
      ready();
      await released;
    });
  await Promise.race([locked, done]);
  return {
    release: async () => {
      release();
      await done;
    },
  };
}

/** Retiene el bloqueo de `ctx.db.lockKey(key)` del hogar hasta `release()`. */
export function holdHouseholdKey(householdId: string, key: string): Promise<{ release(): Promise<void> }> {
  return holdInTransaction((trx) => lockHouseholdKey(trx, householdId, key));
}

/**
 * Espera a que `count` sesiones de la base de datos de la prueba estén esperando un bloqueo
 * (`pg_stat_activity`); si no llegan en `timeoutMs`, lanza error: lo que se prueba no ha
 * llegado a esperar al bloqueo que debía tomar.
 */
export async function waitForLockWaiters(count: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await sql<{ waiting: number }>`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(getRootDb());
    if ((rows[0]?.waiting ?? 0) >= count) return;
    if (Date.now() > deadline) throw new Error(`nadie espera el bloqueo (se esperaban ${count} sesiones)`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Conexiones de la base de datos de la prueba que esperan un bloqueo: para provocar carreras de forma fiable. */
export async function connectionsWaitingForLock(): Promise<number> {
  const result = await sql<{ n: number }>`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(integrationDb());
  return result.rows[0]?.n ?? 0;
}

/** Ejecuta `run` con todo el `Pool` ocupado menos una conexión: lo que pida dos a la vez no termina. */
export async function withSingleConnection<T>(run: () => Promise<T>): Promise<T> {
  const pool = getPool();
  const held = await Promise.all(Array.from({ length: pool.options.max - 1 }, () => pool.connect()));
  try {
    return await run();
  } finally {
    for (const client of held) client.release();
  }
}

/**
 * Ejecuta `run` con cada inserción en `table` retardada 50 ms antes y después: ensancha la ventana de
 * un cruce entre transacciones que, sin eso, casi nunca coincide.
 */
export async function withSlowInserts<T>(table: string, run: () => Promise<T>): Promise<T> {
  const db = integrationDb();
  await sql`create function slow_insert() returns trigger language plpgsql as $$ begin perform pg_sleep(0.05); return new; end $$`.execute(db);
  try {
    await sql`create trigger slow_before before insert on ${sql.table(table)} for each row execute function slow_insert()`.execute(db);
    await sql`create trigger slow_after after insert on ${sql.table(table)} for each row execute function slow_insert()`.execute(db);
    return await run();
  } finally {
    await sql`drop function slow_insert() cascade`.execute(db);
  }
}
