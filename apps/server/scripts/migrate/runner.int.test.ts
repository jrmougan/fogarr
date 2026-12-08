import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadInstalledMigrations, NO_TRANSACTION_MARKER, parseMigration, STATEMENT_SEPARATOR, type MigrationFile } from "./files";
import { MigrationError, MIGRATIONS_TABLE, readAppliedMigrations, runMigrations } from "./runner";

// El ejecutor de migraciones contra PostgreSQL REAL. Cada prueba usa una base de datos
// recién creada (y la borra): el usuario de DATABASE_URL necesita permiso CREATEDB.

const adminUrl = process.env["DATABASE_URL"];

describe.skipIf(!adminUrl)("fogarr migrate (PostgreSQL)", () => {
  let database: string;
  let url: string;
  const created: string[] = [];

  async function admin<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  }

  async function inDatabase<T>(run: (client: Client) => Promise<T>): Promise<T> {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end();
    }
  }

  const tables = () =>
    inDatabase(async (client) => {
      const result = await client.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
      return result.rows.map((row) => row.tablename);
    });
  const appliedIds = () => inDatabase(async (client) => ((await readAppliedMigrations(client)) ?? []).map((row) => `${row.owner}/${row.name}`));
  const migrate = (migrations: readonly MigrationFile[]) => runMigrations({ connectionString: url, migrations, serverVersion: "9.9.9-test" });
  const failure = async (migrations: readonly MigrationFile[]) => {
    try {
      await migrate(migrations);
    } catch (error) {
      if (error instanceof MigrationError) return error;
      throw error;
    }
    throw new Error("la migración debía fallar");
  };

  const one = parseMigration("core", "0001_init.sql", `CREATE TABLE "core_a" ("id" TEXT PRIMARY KEY);\n`);
  const two = parseMigration("lists", "0001_init.sql", `CREATE TABLE "lists_b" ("id" TEXT PRIMARY KEY);\nCREATE INDEX "lists_b_idx" ON "lists_b" ("id");\n`);

  beforeEach(async () => {
    database = `fogarr_migrate_${randomBytes(6).toString("hex")}`;
    await admin((client) => client.query(`CREATE DATABASE "${database}"`));
    created.push(database);
    const target = new URL(adminUrl as string);
    target.pathname = `/${database}`;
    url = target.toString();
  });

  afterEach(async () => {
    await admin((client) => client.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`));
  });

  afterAll(() => {
    expect(created.length).toBeGreaterThan(0);
  });

  it("base de datos vacía: aplica todas las migraciones reales, en orden, y las registra", async () => {
    const migrations = loadInstalledMigrations();
    const result = await migrate(migrations);
    expect(result).toEqual({ applied: migrations.map((migration) => migration.id), upToDate: 0 });
    expect(result.applied[0]).toBe("core/0001_init");

    const found = await tables();
    expect(found).toEqual(expect.arrayContaining([MIGRATIONS_TABLE, "core_household", "core_member", "expenses_expense", "lists_item", "pets_pet"]));
    const rows = await inDatabase((client) =>
      client.query<{ owner: string; name: string; checksum: string; serverVersion: string }>(
        `SELECT "owner", "name", "checksum", "serverVersion" FROM "${MIGRATIONS_TABLE}" ORDER BY "appliedAt", "owner"`,
      ),
    );
    expect(rows.rows).toHaveLength(migrations.length);
    for (const migration of migrations) {
      expect(rows.rows).toContainEqual({ owner: migration.owner, name: migration.name, checksum: migration.checksum, serverVersion: "9.9.9-test" });
    }
  });

  it("base de datos ya migrada: no hace nada y es repetible", async () => {
    await migrate([one, two]);
    const before = await inDatabase((client) => client.query(`SELECT * FROM "${MIGRATIONS_TABLE}" ORDER BY "owner"`));
    expect(await migrate([one, two])).toEqual({ applied: [], upToDate: 2 });
    const after = await inDatabase((client) => client.query(`SELECT * FROM "${MIGRATIONS_TABLE}" ORDER BY "owner"`));
    expect(after.rows).toEqual(before.rows);

    // Una migración nueva se aplica sola, sin repetir las anteriores.
    const three = parseMigration("lists", "0002_more.sql", `ALTER TABLE "lists_b" ADD COLUMN "name" TEXT;\n`);
    expect(await migrate([one, two, three])).toEqual({ applied: ["lists/0002_more"], upToDate: 2 });
  });

  it("una migración que falla no deja rastro: ni sus tablas ni su registro", async () => {
    const broken = parseMigration(
      "lists",
      "0001_init.sql",
      `CREATE TABLE "lists_b" ("id" TEXT PRIMARY KEY);\nINSERT INTO "lists_b" ("id") VALUES ('x');\nCREATE TABLE "lists_c" ("id" TEXT REFERENCES "no_existe" ("id"));\n`,
    );
    const later = parseMigration("pets", "0001_init.sql", `CREATE TABLE "pets_d" ("id" TEXT);\n`);
    const error = await failure([one, broken, later]);
    expect(error.code).toBe("failed");
    expect(error.migrationId).toBe("lists/0001_init");
    expect(error.message).toContain("no_existe");

    // La anterior quedó aplicada y registrada; la rota se deshizo entera; la siguiente ni se intentó.
    expect(await tables()).toEqual(["core_a", MIGRATIONS_TABLE]);
    expect(await appliedIds()).toEqual(["core/0001_init"]);

    // Corregida, se aplica desde donde se quedó.
    expect((await migrate([one, two, later])).applied).toEqual(["lists/0001_init", "pets/0001_init"]);
  });

  it("aborta sin tocar nada si una migración aplicada ha cambiado", async () => {
    await migrate([one, two]);
    const edited = parseMigration("core", "0001_init.sql", `CREATE TABLE "core_a" ("id" TEXT PRIMARY KEY, "extra" TEXT);\n`);
    const pending = parseMigration("pets", "0001_init.sql", `CREATE TABLE "pets_d" ("id" TEXT);\n`);
    const error = await failure([edited, two, pending]);
    expect(error.code).toBe("checksum_mismatch");
    expect(error.migrationId).toBe("core/0001_init");
    expect(await tables()).toEqual(["core_a", MIGRATIONS_TABLE, "lists_b"]);
    expect(await appliedIds()).toEqual(["core/0001_init", "lists/0001_init"]);
  });

  it("aborta si la base de datos tiene migraciones que esta versión no conoce", async () => {
    await migrate([one, two]);
    expect((await failure([one])).code).toBe("unknown_applied");
  });

  it("el marcador sin transacción ejecuta sentencias que no caben en una transacción", async () => {
    const concurrent = parseMigration(
      "core",
      "0002_index.sql",
      `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "core_a_idx" ON "core_a" ("id");\n${STATEMENT_SEPARATOR}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "core_a_idx2" ON "core_a" ("id");\n`,
    );
    expect((await migrate([one, concurrent])).applied).toEqual(["core/0001_init", "core/0002_index"]);
    const indexes = await inDatabase((client) => client.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'core_a' ORDER BY 1"));
    expect(indexes.rows.map((row) => row.indexname)).toEqual(["core_a_idx", "core_a_idx2", "core_a_pkey"]);
    // La misma sentencia dentro de una transacción falla: por eso existe el marcador.
    const inTransaction = parseMigration("core", "0003_index.sql", `CREATE INDEX CONCURRENTLY "core_a_idx3" ON "core_a" ("id");\n`);
    expect((await failure([one, concurrent, inTransaction])).code).toBe("failed");
  });

  it("dos ejecuciones a la vez no aplican nada dos veces (bloqueo consultivo)", async () => {
    const slow = parseMigration("core", "0001_init.sql", `SELECT pg_sleep(0.4);\nCREATE TABLE "core_a" ("id" TEXT PRIMARY KEY);\n`);
    const results = await Promise.all([migrate([slow, two]), migrate([slow, two])]);
    const applied = results.map((result) => result.applied.length).sort();
    expect(applied).toEqual([0, 2]);
    expect(await appliedIds()).toEqual(["core/0001_init", "lists/0001_init"]);
  });
});
