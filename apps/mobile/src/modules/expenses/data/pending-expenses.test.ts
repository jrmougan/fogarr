import { describe, expect, it, jest } from "@jest/globals";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import type { ExpenseListOutput } from "@fogarr/module-expenses/domain/types";
import { createDeviceApi } from "@/core/api";
import { createLocalDatabase, type OutboxEntry, type SqlDriver, type SqlValue } from "@/core/db";
import { createOutbox, type OutboxDispatch } from "@/core/outbox";
import { expense, H, page } from "./fixtures";
import { onExpensesSent } from "./hooks";
import { CREATE_EXPENSE_PROCEDURE, failedExpensesFor, insertConfirmedExpense, isUnfilteredListInput, pendingExpensesFor } from "./pending-expenses";

// La cola de escrituras REAL (`@/core/outbox`) sobre un SQLite real en memoria, con la red
// simulada, y la caché de TanStack Query real: lo que hace la aplicación al apuntar un gasto
// sin cobertura.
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

const files = { adopt: async () => "", remove: async () => {}, prune: async () => {}, clear: async () => {} };
const apiError = (status: number, code: string) => Object.assign(new Error(code), { status, code, data: {} });
// Solo se usan sus claves de consulta: nunca llama a la red.
const api = createDeviceApi({ serverUrl: "http://127.0.0.1:1", identity: { version: "0.0.0", os: "ios" }, locale: "es", auth: { fetch: async () => Promise.reject(new Error("sin red")) } });
const timelineKey = api.expenses.expenses.list.infiniteKey({
  input: (cursor: string | undefined) => ({ householdId: H, limit: 30, ...(cursor ? { cursor } : {}) }),
  initialPageParam: undefined,
});

const create = (id: string, overrides: Record<string, unknown> = {}) => ({
  householdId: H,
  procedure: CREATE_EXPENSE_PROCEDURE,
  input: { householdId: H, id, description: `Gasto ${id}`, amountCents: 1250, date: "2026-12-10", categoryId: "cat-other", paidByMemberId: "m-ana", ...overrides },
});

function setup() {
  const local = createLocalDatabase(memoryDriver());
  // Sin recolección: no deja temporizadores vivos al acabar la prueba.
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  let online = false;
  const rejected = new Map<string, Error>();
  const delivered: string[] = [];
  const dispatch: OutboxDispatch = async (entry) => {
    if (!online) throw new TypeError("Network request failed");
    const input = entry.input as Record<string, unknown>;
    const failure = rejected.get(String(input["id"]));
    if (failure) throw failure;
    delivered.push(String(input["id"]));
    return expense({ id: String(input["id"]), description: String(input["description"]), amountCents: Number(input["amountCents"]), createdAt: "2026-12-10T12:00:00.000Z" });
  };
  const outbox = createOutbox({
    table: local.outbox,
    files,
    dispatch,
    random: (count) => new Uint8Array(randomBytes(count)),
    onSent: (entry: OutboxEntry, result: unknown) => onExpensesSent({ entry, result, queryClient, api }),
  });
  return { outbox, queryClient, rejected, delivered, goOnline: () => (online = true) };
}

describe("RF-GAS-75 CA1 (aplicación): alta sin conexión con cambio optimista", () => {
  it("sin red el alta se ve al instante «pendiente de enviar» y no suma; al volver la red llega una vez y entra en la cronología guardada", async () => {
    const app = setup();
    const server = [expense({ id: "e-viejo", date: "2026-12-09" })];
    app.queryClient.setQueryData<InfiniteData<ExpenseListOutput, unknown>>(timelineKey, { pages: [page(server)], pageParams: [undefined] });

    await app.outbox.enqueue(create("e-nuevo"));
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 0, waiting: 1 });
    const offline = pendingExpensesFor(app.outbox.snapshot().entries, H, new Set(server.map((item) => item.id)));
    expect(offline).toEqual([expect.objectContaining({ id: "e-nuevo", description: "Gasto e-nuevo", amountCents: 1250, waiting: true })]);
    // De otro hogar no se pinta nada.
    expect(pendingExpensesFor(app.outbox.snapshot().entries, "otro")).toEqual([]);

    app.goOnline();
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 1 });
    expect(app.delivered).toEqual(["e-nuevo"]);
    expect(app.outbox.snapshot().entries).toEqual([]);
    // El gasto confirmado está ya en la cronología guardada, en su sitio, y el resumen lo cuenta.
    const cached = app.queryClient.getQueryData<InfiniteData<ExpenseListOutput, unknown>>(timelineKey);
    expect(cached?.pages[0]?.items.map((item) => item.id)).toEqual(["e-nuevo", "e-viejo"]);
    expect(cached?.pages[0]?.summary).toEqual({ count: 2, totalCents: 2250 });
    // Y el detalle se abre sin pedirlo.
    expect(app.queryClient.getQueryData(api.expenses.expenses.get.queryKey({ input: { householdId: H, expenseId: "e-nuevo" } }))).toMatchObject({ id: "e-nuevo" });
  });

  it("reversión: si el servidor rechaza el alta (4xx), deja de pintarse y se cuenta como fallida; las siguientes salen", async () => {
    const app = setup();
    app.rejected.set("e-mala", apiError(400, "INVALID_CATEGORY"));
    await app.outbox.enqueue(create("e-mala"));
    await app.outbox.enqueue(create("e-buena"));
    expect(pendingExpensesFor(app.outbox.snapshot().entries, H).map((item) => item.id)).toEqual(["e-buena", "e-mala"]);

    app.goOnline();
    await app.outbox.flush({ force: true });
    const entries = app.outbox.snapshot().entries;
    expect(app.delivered).toEqual(["e-buena"]);
    expect(pendingExpensesFor(entries, H)).toEqual([]);
    expect(failedExpensesFor(entries, H)).toBe(1);
    expect(entries[0]).toMatchObject({ status: "FAILED", lastErrorCode: "INVALID_CATEGORY" });
  });

  it("un alta que el servidor ya devuelve no se pinta dos veces", () => {
    const entry = { id: "q1", householdId: H, procedure: CREATE_EXPENSE_PROCEDURE, input: create("e1").input, status: "SENDING" as const };
    expect(pendingExpensesFor([entry], H, new Set(["e1"]))).toEqual([]);
    expect(pendingExpensesFor([{ ...entry, procedure: "lists.items.create" }], H)).toEqual([]);
  });
});

describe("insertConfirmedExpense", () => {
  const newer = expense({ id: "n", date: "2026-12-10", createdAt: "2026-12-10T12:00:00.000Z" });

  it("entra en orden por fecha y alta; ya presente o más antiguo que la primera página con más páginas, no cambia nada", () => {
    const data = { pages: [page([expense({ id: "a", date: "2026-12-11" }), expense({ id: "b", date: "2026-12-01" })], "c1")], pageParams: [undefined] };
    expect(insertConfirmedExpense(data, newer)?.pages[0]?.items.map((item) => item.id)).toEqual(["a", "n", "b"]);
    expect(insertConfirmedExpense(data, expense({ id: "a" }))).toBeNull();
    expect(insertConfirmedExpense(data, expense({ id: "viejo", date: "2025-01-01" }))).toBeNull();
  });

  it("en una sola página con más gastos detrás (widget), conserva el tamaño; sin más, añade al final", () => {
    const full = page([expense({ id: "a", date: "2026-12-09" }), expense({ id: "b", date: "2026-12-08" })], "c1");
    expect(insertConfirmedExpense(full, newer)?.items.map((item) => item.id)).toEqual(["n", "a"]);
    const last = page([expense({ id: "a", date: "2026-12-11" })]);
    expect(insertConfirmedExpense(last, expense({ id: "z", date: "2020-01-01" }))?.items.map((item) => item.id)).toEqual(["a", "z"]);
  });

  it("solo la cronología sin filtros recibe el gasto", () => {
    expect(isUnfilteredListInput({ householdId: H, limit: 30 })).toBe(true);
    expect(isUnfilteredListInput({ householdId: H, q: "pan" })).toBe(false);
    expect(isUnfilteredListInput({ householdId: H, cursor: "c1" })).toBe(false);
    expect(isUnfilteredListInput(undefined)).toBe(false);
  });
});
