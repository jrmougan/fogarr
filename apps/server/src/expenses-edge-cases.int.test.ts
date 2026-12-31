import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createId } from "@fogarr/core/lib/ids";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "@/core/config";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, withSlowInserts, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Cruces entre dos personas y datos raros que acababan en un 500. Nada quedaba a medias, pero quien
// lo sufría (sobre todo un agente por MCP) no podía saber qué corregir.
describe.skipIf(!integrationDatabaseAvailable())("gastos: cruces y datos que la base de datos no admite (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-expenses-edge-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_expenses_edge");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  beforeEach(async () => {
    await integrationDb().deleteFrom("core_rate_limit").execute();
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function send(who: McpPerson, method: string, url: string, body?: unknown) {
    const response = await app.request(`/api/v1/households/${who.householdId}${url}`, {
      method,
      headers: { authorization: `Bearer ${who.key}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, json: (await response.json()) as { code?: string; id?: string; items?: Array<{ id: string; key?: string }> } };
  }

  /** Ana (OWNER) y Luis (MEMBER), y una categoría propia del hogar. */
  async function scene() {
    const ana = await mcp.household({ displayName: "Ana" });
    const luis = await mcp.join(ana.householdId, "MEMBER", "Luis");
    const other = (await send(ana, "GET", "/expenses/categories")).json.items?.find((category) => category.key === "other")?.id as string;
    const created = await send(ana, "POST", "/expenses/categories", { name: "Bodega", emoji: "🍷", icon: "Receipt", hex: "#f472b6" });
    expect(created.status).toBe(201);
    return { ana, luis, other, own: created.json.id as string };
  }

  it("RF-GAS-46: borrar una categoría mientras alguien guarda un gasto en ella responde 409 y conserva los dos", async () => {
    const { ana, luis, other, own } = await scene();
    // El alta de Luis se queda a medias, con el gasto ya insertado, al crear su cuenta del libro.
    const held = await holdInTransaction((trx) =>
      trx.insertInto("expenses_ledger_account").values({ id: createId(), householdId: ana.householdId, memberId: luis.memberId, updatedAt: new Date() }).execute(),
    );
    const adding = send(luis, "POST", "/expenses/expenses", { description: "Vino", amountCents: 1000, categoryId: own });
    await waitForLockWaiters(1);
    const removing = send(ana, "DELETE", `/expenses/categories/${own}`, { reassignTo: other });
    await waitForLockWaiters(2);
    await held.release();
    expect((await adding).status).toBe(201);
    expect((await removing).status).toBe(409);
    expect((await send(ana, "GET", "/expenses/categories")).json.items?.some((category) => category.id === own)).toBe(true);
  });

  it("RF-GAS-01 CA3: guardar un gasto en una categoría que se borra a la vez responde INVALID_CATEGORY", async () => {
    const { ana, luis, other, own } = await scene();
    // Con la fila de Ana retenida, el borrado y el alta esperan en ese orden.
    const held = await holdInTransaction((trx) => trx.selectFrom("core_member").select("id").where("id", "=", ana.memberId).forUpdate().execute());
    const removing = send(ana, "DELETE", `/expenses/categories/${own}`, { reassignTo: other });
    await waitForLockWaiters(1);
    const adding = send(luis, "POST", "/expenses/expenses", { description: "Vino", amountCents: 1000, categoryId: own });
    await waitForLockWaiters(2);
    await held.release();
    expect((await removing).status).toBe(200);
    const reply = await adding;
    expect([reply.status, reply.json.code]).toEqual([422, "INVALID_CATEGORY"]);
  });

  it("RF-GAS-01, RF-GAS-34: los dos primeros gastos de un hogar, a la vez y con distinto pagador, se guardan", async () => {
    const { ana, luis } = await scene();
    const replies = await withSlowInserts("expenses_ledger_account", () =>
      Promise.all([
        send(ana, "POST", "/expenses/expenses", { description: "Pan", amountCents: 1000 }),
        send(luis, "POST", "/expenses/expenses", { description: "Leche", amountCents: 1000 }),
      ]),
    );
    expect(replies.map((reply) => reply.status)).toEqual([201, 201]);
  });

  it.each([
    ["POST", "/expenses/expenses", { description: "Pan\u0000", amountCents: 100 }],
    ["POST", "/expenses/expenses", { description: "Pan", notes: "a\u0000b", amountCents: 100 }],
    ["POST", "/expenses/expenses", { description: "Pan \ud83c", amountCents: 100 }],
    ["POST", "/expenses/expenses", { description: "Pan", amountCents: 100, date: "0000-01-01" }],
    ["POST", "/expenses/tags", { name: "a\u0000b" }],
    ["GET", "/expenses/expenses?q=%00", undefined],
    ["GET", "/expenses/expenses?from=0000-01-01", undefined],
    ["GET", "/expenses/budgets?month=9999-12", undefined],
    ["POST", "/lists/lists", { name: "Leche\u0000", type: "TODO" }],
    ["POST", "/lists/lists", { name: "Compra \ud83d", type: "TODO" }],
    ["PATCH", "", { name: "Casa\u0000" }],
    ["GET", "/reminders?refId=%00", undefined],
  ] as const)("RF-GAS-01 CA3, RNF-NUC-11: %s %s %j es un dato no válido, no un fallo del servidor", async (method, url, body) => {
    const { ana } = await scene();
    const reply = await send(ana, method, url, body);
    expect([400, 422], JSON.stringify(reply.json)).toContain(reply.status);
  });

  it("RF-NUC-143, RNF-NUC-11: por MCP, un carácter nulo dice VALIDATION_ERROR y no guarda nada", async () => {
    const { ana } = await scene();
    const reply = await mcp.callTool(ana.key, "expenses_create_expense", { householdId: ana.householdId, idempotencyKey: "nulo-1", description: "Pan\u0000", amountCents: 100 });
    expect(reply.code).toBe("VALIDATION_ERROR");
    expect((await send(ana, "GET", "/expenses/expenses")).json.items).toEqual([]);
  });

  it("RF-GAS-07: buscar solo un signo no devuelve todos los gastos", async () => {
    const { ana } = await scene();
    expect((await send(ana, "POST", "/expenses/expenses", { description: "Pan", amountCents: 100 })).status).toBe(201);
    for (const sign of ["´", "^", "·"]) expect((await send(ana, "GET", `/expenses/expenses?q=${encodeURIComponent(sign)}`)).json.items).toEqual([]);
    expect((await send(ana, "GET", "/expenses/expenses?q=%20")).json.items).toHaveLength(1);
  });
});
