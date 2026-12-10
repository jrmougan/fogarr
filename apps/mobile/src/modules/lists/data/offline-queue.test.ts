import { describe, expect, it, jest } from "@jest/globals";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { createLocalDatabase, type SqlDriver, type SqlValue } from "@/core/db";
import { createOutbox, type OutboxDispatch } from "@/core/outbox";
import { item, snapshot, T1 } from "./fixtures";
import { applyWrites, confirmQueuedWrite, ITEM_PROCEDURES, pendingWritesFor } from "./pending-writes";

// La cola de escrituras REAL (`@/core/outbox`) sobre un SQLite real en memoria, con la red
// simulada: lo mismo que hace la pantalla de una lista al marcar y añadir sin cobertura.
jest.mock("expo-sqlite", () => ({}));
jest.mock("expo-sqlite/kv-store", () => ({}));
jest.mock("expo-file-system", () => ({}));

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

const H = "h1";
const ctx = { memberId: "m-ana", now: T1 };
const files = { adopt: async () => "", remove: async () => {}, prune: async () => {}, clear: async () => {} };
const offline = () => Object.assign(new TypeError("Network request failed"), {});
const apiError = (status: number, code: string) => Object.assign(new Error(code), { status, code, data: {} });

function setup() {
  const local = createLocalDatabase(memoryDriver());
  let online = false;
  const failures = new Map<string, Error>();
  const delivered: Array<{ procedure: string; input: Record<string, unknown>; key: string }> = [];
  const confirmed: Array<{ procedure: string; result: unknown }> = [];
  const dispatch: OutboxDispatch = async (entry) => {
    if (!online) throw offline();
    const input = entry.input as Record<string, unknown>;
    const failure = failures.get(String(input["itemId"] ?? input["id"]));
    if (failure) throw failure;
    delivered.push({ procedure: entry.procedure, input, key: entry.idempotencyKey });
    return entry.procedure === ITEM_PROCEDURES.create ? { item: item({ id: String(input["id"]), name: String(input["name"]), sortOrder: 9 }), revision: 10 } : { changed: true, isChecked: true, revision: 10 };
  };
  const outbox = createOutbox({
    table: local.outbox,
    files,
    dispatch,
    random: (count) => new Uint8Array(randomBytes(count)),
    onSent: (entry, result) => confirmed.push({ procedure: entry.procedure, result }),
  });
  return { local, outbox, delivered, confirmed, failures, goOnline: () => (online = true) };
}

const base = snapshot(Array.from({ length: 5 }, (_, index) => item({ id: `i${index + 1}`, name: `Cosa ${index + 1}`, sortOrder: index + 1 })));

describe("RF-LIS-18 CA6: sin red, se marcan 5 elementos y se añade 1; al volver, la cola envía los 6 cambios en orden", () => {
  it("se ven al instante como pendientes, no se pierde ninguno y llegan en el orden en que se hicieron, cada uno con su clave", async () => {
    const app = setup();
    for (const id of ["i1", "i2", "i3", "i4", "i5"]) {
      await app.outbox.enqueue({ householdId: H, procedure: ITEM_PROCEDURES.check, input: { householdId: H, listId: "l1", itemId: id } });
    }
    await app.outbox.enqueue({ householdId: H, procedure: ITEM_PROCEDURES.create, input: { householdId: H, listId: "l1", id: "nuevo", name: "Pan" } });

    // Sin red: nada sale, todo espera, y la pantalla lo pinta como hecho y «pendiente de enviar».
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 6 });
    const entries = app.outbox.snapshot().entries;
    expect(entries.map((entry) => entry.status)).toEqual(Array(6).fill("PENDING"));
    const optimistic = applyWrites(base, pendingWritesFor(entries, H, "l1"), ctx);
    expect(optimistic.snapshot.list).toMatchObject({ itemCount: 6, checkedCount: 5 });
    expect(optimistic.pendingItemIds.size).toBe(6);

    // Vuelve la red: la cola se vacía sola, en orden, y confirma cada escritura ANTES de sacarla.
    app.goOnline();
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 6, failed: 0, waiting: 0 });
    expect(app.delivered.map((write) => [write.procedure, write.input["itemId"] ?? write.input["id"]])).toEqual([
      [ITEM_PROCEDURES.check, "i1"],
      [ITEM_PROCEDURES.check, "i2"],
      [ITEM_PROCEDURES.check, "i3"],
      [ITEM_PROCEDURES.check, "i4"],
      [ITEM_PROCEDURES.check, "i5"],
      [ITEM_PROCEDURES.create, "nuevo"],
    ]);
    expect(new Set(app.delivered.map((write) => write.key)).size).toBe(6);
    expect(app.confirmed).toHaveLength(6);
    expect(app.local.outbox.list()).toEqual([]);

    // Lo confirmado, aplicado a la instantánea guardada, deja lo mismo que se veía.
    let cached = base;
    for (const [index, write] of app.delivered.entries()) {
      cached = confirmQueuedWrite(cached, write, app.confirmed[index]?.result, { memberId: null, now: T1 }) ?? cached;
    }
    expect(cached.list).toMatchObject({ itemCount: 6, checkedCount: 5 });
    expect(cached.revision).toBe(10);
  });

  it("RF-LIS-18 CA3: un rechazo definitivo (409 LIST_ARCHIVED) queda FAILED y deja de pintarse; un 404 se descarta sin molestar; los demás siguen", async () => {
    const app = setup();
    app.failures.set("i1", apiError(404, "ITEM_NOT_FOUND"));
    app.failures.set("nuevo", apiError(409, "LIST_ARCHIVED"));
    await app.outbox.enqueue({ householdId: H, procedure: ITEM_PROCEDURES.check, input: { householdId: H, listId: "l1", itemId: "i1" } });
    await app.outbox.enqueue({ householdId: H, procedure: ITEM_PROCEDURES.create, input: { householdId: H, listId: "l1", id: "nuevo", name: "Pan" } });
    await app.outbox.enqueue({ householdId: H, procedure: ITEM_PROCEDURES.check, input: { householdId: H, listId: "l1", itemId: "i2" } });
    app.goOnline();
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 1, discarded: 1 });
    const entries = app.outbox.snapshot().entries;
    expect(entries).toEqual([expect.objectContaining({ status: "FAILED", lastErrorCode: "LIST_ARCHIVED", procedure: ITEM_PROCEDURES.create })]);
    // La alta fallida ya no se ve: lo que se pinta vuelve a ser lo del servidor.
    expect(applyWrites(base, pendingWritesFor(entries, H, "l1"), ctx).snapshot).toEqual(base);
  });
});
