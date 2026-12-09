// Utilidades de las pruebas de INTEGRACIÓN (`*.int.test.ts`): PostgreSQL real.
// Se ejecutan con `pnpm test:int` y necesitan DATABASE_URL apuntando a una base de datos
// con las migraciones aplicadas (las aplica sola la preparación global de las pruebas,
// `integration.setup.ts`; a mano, `pnpm db:migrate`). No se reexportan desde
// `@/core/testing` para que las pruebas unitarias no abran conexiones.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createId } from "@fogarr/core/lib/ids";
import type { HouseholdType, MemberRole } from "@fogarr/core/kernel";
import { createDatabase, disconnectRootDb, getPool, getRootDb } from "@/core/db/root";
import { getDatabaseUrl } from "@/core/config";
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

export interface FreshDatabase {
  url: string;
  /** Cierra el pool del proceso, borra la base de datos y restaura `DATABASE_URL`. */
  drop(): Promise<void>;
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
