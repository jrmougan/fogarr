import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AnyContractProcedure } from "@orpc/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contract } from "@fogarr/api/contract";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createAccountHarness, dumpTables, ORIGIN, type Person } from "@/core/account/testing";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { calendarTools, costTools, reminderTools } from "@/core/mcp";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Claves de API de solo lectura (docs/spec/01-nucleo.md, RF-NUC-141) contra PostgreSQL real: por la API
// y por MCP, con la clave de una propietaria, que con otra credencial podría hacerlo todo.

const KEYS = "/api/v1/me/api-keys";
const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
/** Lo que una lectura sí anota: el último uso de la credencial y los contadores de peticiones. */
const BOOKKEEPING = ["core_api_key", "core_rate_limit", "core_session", "core_user"];

const isProcedure = (value: unknown): value is AnyContractProcedure => typeof value === "object" && value !== null && "~orpc" in value;
function readRoutes(node: unknown): string[] {
  if (isProcedure(node)) return (node["~orpc"].route.method ?? "POST") === "GET" ? [node["~orpc"].route.path ?? ""] : [];
  if (typeof node !== "object" || node === null) return [];
  return Object.values(node).flatMap((child) => readRoutes(child));
}

describe.skipIf(!integrationDatabaseAvailable())("claves de API de solo lectura (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ana: Person;
  let casa = "";
  let readKey = "";
  let scopedKey = "";
  let fullKey = "";
  /** Identificadores reales por parámetro de ruta. */
  const ids: Record<string, string> = {};
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-api-keys-readonly-"));
  const h = createAccountHarness(() => app);
  const mcp = createMcpHarness(() => app);

  const dump = () => dumpTables((table) => !BOOKKEEPING.includes(table));

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_api_keys_readonly");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_REGISTRATION: "open", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
    ana = await h.createPerson("Ana");
    casa = await h.createHousehold(ana, "Casa");
    await integrationDb().insertInto("core_household_module").values(["pets", "vehicles", "maintenance"].map((moduleId) => ({ householdId: casa, moduleId, enabled: true }))).onConflict((conflict) => conflict.columns(["householdId", "moduleId"]).doUpdateSet({ enabled: true })).execute();
    const member = await h.memberId(casa, ana);
    const post = async (url: string, body: unknown) => (await h.as(ana).ok("POST", H(casa, url), body)).json;
    ids["householdId"] = casa;
    ids["memberId"] = member;
    ids["expenseId"] = (await post("/expenses/expenses", { description: "Pan", amountCents: 300, split: { strategy: "EQUAL", participants: [{ memberId: member }] } })).id;
    ids["listId"] = (await post("/lists/lists", { name: "Compra semanal" })).id;
    ids["reminderId"] = (await post("/reminders", { title: "Basura", dueDate: addToPlainDate(todayIn("Europe/Madrid", new Date()), { days: 3 }) })).id;
    ids["contactId"] = (await post("/contacts", { name: "Fontanería", kinds: ["other"] })).id;
    ids["petId"] = (await post("/pets/pets", { name: "Luna", speciesKey: "cat" })).id;
    ids["vehicleId"] = (await post("/vehicles/vehicles", { name: "Coche", type: "CAR", energyType: "PETROL" })).id;
    readKey = (await h.createKey(ana, { readOnly: true })).key;
    scopedKey = (await h.createKey(ana, { readOnly: true, householdId: casa })).key;
    fullKey = (await h.createKey(ana)).key;
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("RF-NUC-141 (crear): se elige al crearla, sin ella la clave escribe, y la lista lo dice", async () => {
    const items = (await h.as(ana).ok("GET", KEYS)).json.items as Array<{ readOnly: boolean; household: unknown }>;
    expect(items.map((item) => item.readOnly).sort()).toEqual([false, true, true]);
    expect((await h.as(ana).ok("POST", KEYS, { name: "Lectora", readOnly: true })).json).toMatchObject({ readOnly: true });
    expect((await h.as(ana).ok("POST", KEYS, { name: "Normal" })).json).toMatchObject({ readOnly: false });
    expect((await h.as(ana).send("POST", KEYS, { name: "Rara", readOnly: "sí" })).status).toBe(400);
  });

  it("RF-NUC-141: lee lo mismo que su dueña, y toda escritura responde 403 API_KEY_READ_ONLY sin cambiar nada", async () => {
    const before = await dump();
    const writes: Array<[string, string, unknown]> = [
      ["POST", H(casa, "/lists/lists"), { name: "No" }],
      ["PATCH", H(casa, `/expenses/expenses/${ids["expenseId"]}`), { amountCents: 1 }],
      ["DELETE", H(casa, `/lists/lists/${ids["listId"]}`), {}],
      ["POST", H(casa, `/reminders/${ids["reminderId"]}/complete`), {}],
      // Escrituras propias, sin permiso o con uno que acaba en `.read`.
      ["POST", H(casa, "/notifications/read"), { all: true }],
      ["DELETE", H(casa, `/members/${ids["memberId"]}`), {}],
      ["PATCH", H(casa, `/members/${ids["memberId"]}`), { displayName: "Otra" }],
      ["PATCH", "/api/v1/me", { name: "Otra" }],
      ["POST", "/api/v1/households", { name: "Nuevo", type: "HOME" }],
    ];
    for (const bearer of [readKey, scopedKey]) {
      for (const url of ["/api/v1/me", H(casa), H(casa, "/lists/lists"), H(casa, "/expenses/expenses"), H(casa, "/reminders")]) expect((await h.call("GET", url, undefined, { bearer })).status, url).toBe(200);
      for (const [method, url, body] of writes) {
        const reply = await h.call(method, url, body, { bearer });
        expect(reply.status, `${method} ${url} ${reply.text}`).toBe(403);
        // Limitada a un hogar, lo que no es de él ya estaba prohibido.
        if (bearer === readKey || url.includes(casa)) expect(reply.json.code, `${method} ${url}`).toBe("API_KEY_READ_ONLY");
      }
    }
    expect(await dump()).toEqual(before);
    expect((await h.call("POST", H(casa, "/lists/lists"), { name: "Con la normal" }, { bearer: fullKey })).status).toBe(201);
  });

  it("RF-NUC-141 (excepción): traducir referencias a nombres va por POST y sí vale", async () => {
    const reply = await h.call("POST", H(casa, "/entities/resolve"), { refs: [{ moduleId: "core", entityType: "member", entityId: ids["memberId"] }] }, { bearer: readKey });
    expect(reply.status, reply.text).toBe(200);
  });

  it("RF-NUC-141 (permisos efectivos): el detalle del hogar trae solo los permisos de lectura", async () => {
    const withRead = (await h.ok("GET", H(casa), undefined, { bearer: readKey })).json.permissions as string[];
    const withFull = (await h.ok("GET", H(casa), undefined, { bearer: fullKey })).json.permissions as string[];
    expect(withRead.length).toBeGreaterThan(5);
    expect(withRead.filter((key) => !key.endsWith(".read"))).toEqual([]);
    expect(withRead.sort()).toEqual(withFull.filter((key) => key.endsWith(".read")).sort());
  });

  it("RF-NUC-141 (lecturas de verdad): ninguna ruta GET del contrato escribe, salvo el último uso de la credencial", async () => {
    const before = await dump();
    const today = todayIn("Europe/Madrid", new Date());
    const query = `?from=${today}&to=${addToPlainDate(today, { days: 20 })}&month=${today.slice(0, 7)}&year=${today.slice(0, 4)}`;
    let answered = 0;
    const routes = readRoutes(contract);
    for (const route of routes) {
      const url = `/api/v1${route.replaceAll(/\{(\w+)\}/g, (_, name: string) => ids[name] ?? "no_existe_este_id")}${query}`;
      // Con la sesión: nada de lo que se lee se queda fuera por la clave.
      const reply = await h.as(ana).get(url);
      expect(reply.status, `${url} ${reply.text}`).toBeLessThan(500);
      if (reply.status === 200) answered += 1;
    }
    // La mayoría responde de verdad: el resto pide el id de algo que aquí no existe, o administrar.
    expect(answered).toBeGreaterThan(routes.length / 2);
    expect(await dump()).toEqual(before);
  }, 60_000);

  it("RF-NUC-141 (MCP): solo se ofrecen las herramientas que leen, y las que escriben, llamadas igual, fallan con API_KEY_READ_ONLY sin mirar su entrada", async () => {
    const modules = (await Promise.all(registry.manifests.map(async (manifest) => (await manifest.providers?.mcp?.()) ?? []))).flat();
    const writing = [...reminderTools, ...calendarTools, ...costTools, ...modules].filter((tool) => tool.access !== "read").map((tool) => tool.name);
    expect(writing.length).toBeGreaterThan(30);
    const before = await dump();
    for (const key of [readKey, scopedKey]) {
      const client = await mcp.connect(key);
      const offered = (await client.listTools()).tools;
      await client.close();
      expect(offered.map((tool) => tool.name).sort()).toEqual(deps.mcpToolNames.filter((name) => !writing.includes(name)).sort());
      for (const name of writing) {
        // Cada llamada son varias peticiones: que no salte el límite por clave.
        await integrationDb().deleteFrom("core_rate_limit").execute();
        expect((await mcp.callTool(key, name)).code, name).toBe("API_KEY_READ_ONLY");
      }
    }
    expect(await dump()).toEqual(before);
    expect((await mcp.callTool(readKey, "lists_list_lists", { householdId: casa })).isError).toBe(false);
    const client = await mcp.connect(fullKey);
    expect((await client.listTools()).tools).toHaveLength(deps.mcpToolNames.length);
    await client.close();
  }, 60_000);
});
