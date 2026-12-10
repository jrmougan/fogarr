import { describe, expect, it, jest } from "@jest/globals";
import { DatabaseSync } from "node:sqlite";
import { createLocalDatabase } from "./database";
import type { SqlDriver, SqlValue } from "./driver";
import { currentVersion, migrate, type LocalMigration } from "./migrate";
import { migrations } from "./migrations";

// La capa local contra un SQLite REAL (el `node:sqlite` de Node, en memoria): las mismas
// sentencias que ejecutará `expo-sqlite` en el dispositivo.
jest.mock("expo-sqlite", () => ({}));

function memoryDriver(): SqlDriver {
  const db = new DatabaseSync(":memory:");
  return {
    execSync: (sql) => db.exec(sql),
    runSync: (sql, params: SqlValue[] = []) => ({ changes: Number(db.prepare(sql).run(...params).changes) }),
    getAllSync: <Row>(sql: string, params: SqlValue[] = []) => db.prepare(sql).all(...params) as Row[],
    getFirstSync: <Row>(sql: string, params: SqlValue[] = []) => (db.prepare(sql).get(...params) as Row | undefined) ?? null,
    withTransactionSync: (task) => {
      db.exec("BEGIN");
      try {
        task();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

describe("migraciones locales", () => {
  it("aplica las pendientes en orden, registra PRAGMA user_version y es idempotente", () => {
    const db = memoryDriver();
    expect(currentVersion(db)).toBe(0);
    expect(migrate(db, migrations)).toEqual(migrations.map((migration) => migration.version));
    expect(currentVersion(db)).toBe(migrations.length);
    expect(migrate(db, migrations)).toEqual([]);
  });

  it("una migración que falla no deja la base a medias", () => {
    const db = memoryDriver();
    const broken: LocalMigration = {
      version: migrations.length + 1,
      name: "rota",
      up(target) {
        target.execSync("CREATE TABLE a_medias (id TEXT)");
        throw new Error("fallo a propósito");
      },
    };
    expect(() => migrate(db, [...migrations, broken])).toThrow("fallo a propósito");
    expect(currentVersion(db)).toBe(migrations.length);
    expect(db.getAllSync("SELECT name FROM sqlite_master WHERE name = 'a_medias'")).toEqual([]);
  });

  it("rechaza numeraciones con huecos y bases creadas por una aplicación más nueva", () => {
    const db = memoryDriver();
    expect(() => migrate(db, [{ version: 2, name: "salto", up: () => {} }])).toThrow("se esperaba la 1");
    db.execSync("PRAGMA user_version = 99");
    expect(() => migrate(db, migrations)).toThrow("más nueva");
  });
});

describe("tablas tipadas", () => {
  it("la cola de escrituras conserva el orden de llegada (aunque coincida el instante) y la entrada del procedimiento", () => {
    const local = createLocalDatabase(memoryDriver());
    // Mismo milisegundo e identificadores en orden inverso: manda el orden en que se encolaron.
    local.outbox.insert({
      id: "o1",
      householdId: "h1",
      procedure: "lists.items.check",
      input: { itemId: "i1" },
      idempotencyKey: "k1",
      createdAt: "2026-12-08T10:00:00.000Z",
    });
    local.outbox.insert({
      id: "o2",
      householdId: "h1",
      procedure: "lists.items.create",
      input: { name: "Leche", quantity: 2 },
      idempotencyKey: "k2",
      createdAt: "2026-12-08T10:00:00.000Z",
    });
    local.outbox.insert({
      id: "o0",
      householdId: "h1",
      procedure: "lists.items.uncheck",
      input: { itemId: "i1" },
      idempotencyKey: "k0",
      createdAt: "2026-12-08T10:00:00.000Z",
    });
    local.outbox.remove("o0");
    expect(local.outbox.listPending().map((entry) => entry.id)).toEqual(["o1", "o2"]);
    expect(local.outbox.listPending()[1]).toMatchObject({ input: { name: "Leche", quantity: 2 }, status: "PENDING", attempts: 0 });

    local.outbox.markFailed("o1", "CONFLICT");
    expect(local.outbox.listPending()[0]).toMatchObject({ status: "FAILED", attempts: 1, lastErrorCode: "CONFLICT" });
    local.outbox.remove("o1");
    expect(local.outbox.countPending()).toBe(1);
    // La clave de idempotencia es única: la misma escritura no se encola dos veces.
    expect(() =>
      local.outbox.insert({ id: "o3", householdId: "h1", procedure: "x", input: {}, idempotencyKey: "k2", createdAt: "2026-12-08T10:00:02.000Z" }),
    ).toThrow();
  });

  it("guarda la última revisión sincronizada por hogar y ámbito", () => {
    const local = createLocalDatabase(memoryDriver());
    expect(local.syncState.getRevision("h1", "lists")).toBe(0);
    local.syncState.setRevision("h1", "lists", 7);
    local.syncState.setRevision("h1", "lists", 9);
    local.syncState.setRevision("h2", "lists", 3);
    expect(local.syncState.getRevision("h1", "lists")).toBe(9);
    expect(local.syncState.getRevision("h2", "lists")).toBe(3);
  });
});
