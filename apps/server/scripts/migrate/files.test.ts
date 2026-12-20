import { describe, expect, it } from "vitest";
import {
  checksumOf,
  loadInstalledMigrations,
  MigrationFileError,
  NO_TRANSACTION_MARKER,
  parseMigration,
  sortMigrations,
  STATEMENT_SEPARATOR,
} from "./files";
import { MigrationError, planMigrations, type AppliedMigration } from "./runner";

const file = (owner: string, name: string, sql = `CREATE TABLE "${owner}_x" ("id" TEXT);`) => parseMigration(owner, `${name}.sql`, sql);
const applied = (migration: { owner: string; name: string; checksum: string }): AppliedMigration => ({
  owner: migration.owner,
  name: migration.name,
  checksum: migration.checksum,
});

describe("ficheros de migración", () => {
  it("identifica la migración por propietario y nombre, con sha256 del contenido", () => {
    const migration = file("lists", "0002_add_items");
    expect(migration).toMatchObject({ owner: "lists", name: "0002_add_items", id: "lists/0002_add_items", transactional: true });
    expect(migration.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(migration.statements).toEqual([migration.sql]);
    // Los finales de línea de Windows no cambian la suma.
    expect(checksumOf("a\r\nb\n")).toBe(checksumOf("a\nb\n"));
    expect(checksumOf("a\nb\n")).not.toBe(checksumOf("a\nb"));
  });

  it("rechaza propietarios desconocidos, nombres mal formados, ficheros vacíos y control de transacción", () => {
    expect(() => file("otro", "0001_init")).toThrow(MigrationFileError);
    expect(() => file("core", "init")).toThrow(/NNNN/);
    expect(() => file("core", "0001_Init")).toThrow(/NNNN/);
    expect(() => file("core", "0001_init", "  \n")).toThrow(/vacía/);
    expect(() => file("core", "0001_init", "BEGIN;\nSELECT 1;\nCOMMIT;")).toThrow(/transacción/);
    expect(() => file("core", "0001_init", `SELECT 1;\n${STATEMENT_SEPARATOR}\nSELECT 2;`)).toThrow(/primera línea/);
  });

  it("el marcador de la primera línea parte la migración en sentencias sin transacción", () => {
    const migration = file(
      "core",
      "0002_index",
      `${NO_TRANSACTION_MARKER}\n-- Motivo: índice sin bloquear.\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "a" ON "t" ("x");\n${STATEMENT_SEPARATOR}\nCREATE INDEX CONCURRENTLY IF NOT EXISTS "b" ON "t" ("y");\n`,
    );
    expect(migration.transactional).toBe(false);
    expect(migration.statements).toHaveLength(2);
    expect(migration.statements[1]).toBe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS "b" ON "t" ("y");`);
  });

  it("ordena primero el núcleo, luego los módulos por nombre y cada uno por número", () => {
    const sorted = sortMigrations([file("pets", "0001_init"), file("expenses", "0002_more"), file("core", "0002_auth"), file("expenses", "0001_init"), file("core", "0001_init")]);
    expect(sorted.map((migration) => migration.id)).toEqual(["core/0001_init", "core/0002_auth", "expenses/0001_init", "expenses/0002_more", "pets/0001_init"]);
  });

  it("las migraciones del repositorio son válidas y empiezan por el núcleo", () => {
    const migrations = loadInstalledMigrations();
    expect(migrations[0]?.id).toBe("core/0001_init");
    expect([...new Set(migrations.map((migration) => migration.owner))]).toEqual(["core", "expenses", "lists", "maintenance", "pets", "vehicles"]);
    // Solo puede ir sin transacción lo que PostgreSQL no admite dentro de una: añadir un valor a
    // un enumerado y usarlo en la misma migración (0017; el resto va en una sola sentencia).
    expect(migrations.filter((migration) => !migration.transactional).map((migration) => migration.id)).toEqual(["core/0017_rotations_routines"]);
  });
});

describe("planMigrations", () => {
  const core1 = file("core", "0001_init");
  const core2 = file("core", "0002_auth");
  const lists1 = file("lists", "0001_init");

  it("en una base de datos vacía están todas pendientes, en orden", () => {
    expect(planMigrations([core1, core2, lists1], []).map((migration) => migration.id)).toEqual(["core/0001_init", "core/0002_auth", "lists/0001_init"]);
  });

  it("solo devuelve las que faltan", () => {
    expect(planMigrations([core1, core2, lists1], [applied(core1), applied(lists1)]).map((migration) => migration.id)).toEqual(["core/0002_auth"]);
    expect(planMigrations([core1, core2, lists1], [core1, core2, lists1].map(applied))).toEqual([]);
  });

  const code = (run: () => unknown) => {
    try {
      run();
    } catch (error) {
      return error instanceof MigrationError ? error.code : error;
    }
    return "sin error";
  };

  it("aborta si una migración aplicada ha cambiado", () => {
    const edited = file("core", "0001_init", `CREATE TABLE "core_x" ("id" TEXT, "extra" TEXT);`);
    expect(code(() => planMigrations([edited, core2], [applied(core1)]))).toBe("checksum_mismatch");
  });

  it("aborta si la base de datos tiene una migración que el disco no conoce", () => {
    expect(code(() => planMigrations([core1], [applied(core1), applied(core2)]))).toBe("unknown_applied");
  });

  it("aborta si aparece una migración anterior a la última aplicada de su propietario", () => {
    expect(code(() => planMigrations([core1, core2], [applied(core2)]))).toBe("out_of_order");
    // Otro propietario no se ve afectado.
    expect(planMigrations([core2, lists1], [applied(core2)]).map((migration) => migration.id)).toEqual(["lists/0001_init"]);
  });
});
