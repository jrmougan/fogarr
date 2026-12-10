import { describe, expect, it, jest } from "@jest/globals";
import { DatabaseSync } from "node:sqlite";
import { dehydrate, QueryClient } from "@tanstack/react-query";
import { createLocalDatabase, type SqlDriver, type SqlValue } from "@/core/db";
import { createSqlitePersister, QUERY_CACHE_BUSTER, QUERY_CACHE_KEY, QUERY_CACHE_MAX_AGE_MS, restoreQueryCache } from "./persister";

// La caché persistida contra un SQLite real en memoria (las mismas sentencias que `expo-sqlite`).
jest.mock("expo-sqlite", () => ({}));
jest.mock("expo-sqlite/kv-store", () => ({}));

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

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const KEY = ["lists", "get", { householdId: "h1", listId: "l1" }];
/** Sin recolección: sus temporizadores dejarían viva la prueba. */
const newClient = () => new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });

function savedClient(timestamp = NOW, buster = QUERY_CACHE_BUSTER) {
  const source = newClient();
  source.setQueryData(KEY, { list: { name: "Compra" } });
  return { timestamp, buster, clientState: dehydrate(source) };
}

/** Temporizador manual: el persistidor escribe cuando se dispara. */
function manualTimer() {
  const tasks: Array<() => void> = [];
  return { setTimer: (task: () => void) => tasks.push(task), clearTimer: () => tasks.splice(0), fire: () => tasks.splice(0).forEach((task) => task()), tasks };
}

describe("RF-LIS-17 (caché en lugar de réplica): caché de consultas persistida en la base local", () => {
  it("agrupa las escrituras: muchas notificaciones seguidas escriben UNA vez la última; flush escribe ya", () => {
    const { queryCache } = createLocalDatabase(memoryDriver());
    const timer = manualTimer();
    const persister = createSqlitePersister(queryCache, timer);
    void persister.persistClient(savedClient(NOW - 2));
    void persister.persistClient(savedClient(NOW - 1));
    void persister.persistClient(savedClient(NOW));
    expect(timer.tasks).toHaveLength(1);
    expect(queryCache.get(QUERY_CACHE_KEY)).toBeNull();
    timer.fire();
    expect(JSON.parse(queryCache.get(QUERY_CACHE_KEY)?.value ?? "{}").timestamp).toBe(NOW);
    void persister.persistClient(savedClient(NOW + 5));
    persister.flush();
    expect(JSON.parse(queryCache.get(QUERY_CACHE_KEY)?.value ?? "{}").timestamp).toBe(NOW + 5);
  });

  it("al abrir la aplicación sin conexión se recupera lo guardado, de forma síncrona", () => {
    const { queryCache } = createLocalDatabase(memoryDriver());
    queryCache.set(QUERY_CACHE_KEY, JSON.stringify(savedClient()), new Date(NOW).toISOString());
    const client = newClient();
    expect(restoreQueryCache(client, queryCache, NOW + 60_000)).toBe(true);
    expect(client.getQueryData(KEY)).toEqual({ list: { name: "Compra" } });
  });

  it("lo de hace más de 7 días, de otra revisión de la API o ilegible no se enseña y se borra", () => {
    for (const value of [JSON.stringify(savedClient(NOW - QUERY_CACHE_MAX_AGE_MS - 1)), JSON.stringify(savedClient(NOW, "cache-1-api-0")), "{no es json"]) {
      const { queryCache } = createLocalDatabase(memoryDriver());
      queryCache.set(QUERY_CACHE_KEY, value, new Date(NOW).toISOString());
      const client = newClient();
      expect(restoreQueryCache(client, queryCache, NOW)).toBe(false);
      expect(client.getQueryData(KEY)).toBeUndefined();
      if (value.startsWith("{no")) continue;
      expect(queryCache.get(QUERY_CACHE_KEY)).toBeNull();
    }
  });
});
