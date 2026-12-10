import { describe, expect, it, jest } from "@jest/globals";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { createDeviceApiClient, networkFetch } from "@/core/api/client";
import { createDeviceAuth } from "@/core/auth/device-auth";
import { memoryCredentialStore } from "@/core/auth/stored-credentials";
import { createLocalDatabase } from "@/core/db/database";
import type { SqlDriver, SqlValue } from "@/core/db/driver";
import { classifyFailure } from "@/core/outbox/classify";
import { createOutboxDispatcher } from "@/core/outbox/dispatch";
import { createOutbox } from "@/core/outbox/queue";

// Fallo del simulador: con el servidor apagado, una escritura de Listas quedaba FAILED
// («Ha ocurrido un error inesperado») en lugar de esperar. El `fetch` global que instala
// Expo SDK 58 (`expo/fetch`) rechaza con un `FetchError`, un `Error` cualquiera, y la cola
// solo reconocía el `TypeError` de React Native. Aquí, la misma cadena que en el móvil:
// `fetch` → `networkFetch` → credencial → cliente tipado → cola sobre SQLite. Es una prueba
// unitaria (sin servidor) que vive aquí porque cruza varios servicios del núcleo por dentro.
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

/** Lo que lanza `expo/fetch` (`expo/src/winter/fetch/FetchErrors.ts`): un `Error`, no un `TypeError`. */
class ExpoFetchError extends Error {
  constructor(message: string) {
    super(`fetch failed: ${message}`);
  }
}

const CREDENTIALS = {
  deviceId: "d1",
  accessToken: "fgd_a_prueba",
  accessTokenExpiresAt: "2099-01-01T00:00:00.000Z",
  refreshToken: "fgd_r_prueba",
  user: { id: "u1", name: "Ana", email: null },
};

function phone(fail: () => Error) {
  let online = false;
  let calls = 0;
  const rawFetch = async (_request: Request) => {
    calls += 1;
    if (!online) throw fail();
    return new Response(JSON.stringify({ item: { id: "c1" }, revision: 2 }), { status: 201, headers: { "content-type": "application/json" } });
  };
  // Lo mismo que `connection.tsx`: el `fetch` real envuelto en `networkFetch` bajo la credencial.
  const auth = createDeviceAuth({
    store: memoryCredentialStore(CREDENTIALS),
    refresh: async () => Promise.reject(new Error("sin renovación")),
    fetch: networkFetch(rawFetch),
    onRevoked: () => undefined,
  });
  const client = createDeviceApiClient({ serverUrl: "https://casa.test", identity: { version: "0.1.0", os: "ios" }, auth });
  const local = createLocalDatabase(memoryDriver());
  const outbox = createOutbox({
    table: local.outbox,
    files: { adopt: async () => "", remove: async () => {}, prune: async () => {}, clear: async () => {} },
    random: (count) => new Uint8Array(randomBytes(count)),
    dispatch: createOutboxDispatcher({ client, purposes: {}, upload: async () => Promise.reject(new Error("sin subidas")) }),
  });
  return { auth, outbox, local, goOnline: () => (online = true), calls: () => calls };
}

describe("RF-NUC-162, RF-LIS-18 CA1: sin respuesta del servidor, la escritura espera (PENDING) y se reintenta sola", () => {
  it.each([
    ["expo/fetch (FetchError)", () => new ExpoFetchError("Could not connect to the server.")],
    ["React Native (TypeError)", () => new TypeError("Network request failed")],
  ])("con el fallo de %s queda PENDING con NETWORK y se envía al volver el servidor", async (_label, fail) => {
    const app = phone(fail);
    await app.auth.load();
    const entry = await app.outbox.enqueue({
      householdId: "h1",
      procedure: "lists.items.create",
      input: { householdId: "h1", listId: "l1", id: "c1", name: "Huevos" },
    });
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 0, failed: 0, waiting: 1 });
    expect(app.local.outbox.get(entry.id)).toMatchObject({ status: "PENDING", lastErrorCode: "NETWORK", lastErrorStatus: 0, attempts: 1 });
    expect(app.calls()).toBe(1);

    app.goOnline();
    expect(await app.outbox.flush({ force: true })).toMatchObject({ sent: 1, failed: 0, waiting: 0 });
    expect(app.local.outbox.list()).toEqual([]);
  });

  it("un FetchError de expo/fetch que llegue sin pasar por networkFetch también es pasajero", () => {
    expect(classifyFailure(new ExpoFetchError("The network connection was lost."))).toMatchObject({ kind: "transient", code: "NETWORK" });
    // Un fallo local que no es de red sigue siendo definitivo.
    expect(classifyFailure(new Error("respuesta que no se entiende"))).toMatchObject({ kind: "failed", code: "UNKNOWN" });
  });
});
