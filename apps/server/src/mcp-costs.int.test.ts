import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import type { Expense, ExpenseListOutput } from "@fogarr/module-expenses/domain/types";
import { loadEnv } from "@/core/config";
import { recordCost, updateCost } from "@/core/costs";
import { defineRegistry, type McpTool } from "@/core/kernel";
import { defineMcpTool } from "@/core/mcp";
import { registerCostSource, withCostableTestEntity } from "@/core/testing/costable";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Cruce de MCP con los costes (docs/spec/01-nucleo.md, RF-NUC-125 a 129; 02-gastos.md, RF-GAS-57 y
// RF-GAS-58) contra PostgreSQL REAL. Ningún módulo origina costes todavía: dos herramientas DE
// PRUEBA de Vehículos hacen lo que harán las suyas, llamar a `recordCost` y a `updateCost`.

const sourceInput = { refuelId: z.string(), amountCents: z.number().int().min(0) };
const sourceOf = (entityId: string) => ({ moduleId: "vehicles" as const, entityType: "refuel", entityId });
const refuelTools: readonly McpTool[] = [
  defineMcpTool({
    name: "vehicles_create_refuel",
    title: "Repostaje de prueba",
    description: "Solo para esta prueba.",
    access: "write",
    permission: "vehicles.log.create",
    input: z.object({ ...sourceInput, vehicleId: z.string() }),
    handler: (ctx, { refuelId, vehicleId, amountCents }, run) =>
      recordCost(
        ctx,
        { source: sourceOf(refuelId), subject: { moduleId: "vehicles", entityType: "vehicle", entityId: vehicleId }, amountCents, date: todayIn(ctx.household.timezone, ctx.now), description: "Repostaje" },
        run.t,
      ),
  }),
  defineMcpTool({
    name: "vehicles_update_refuel",
    title: "Cambiar un repostaje de prueba",
    description: "Solo para esta prueba.",
    access: "write",
    permission: "vehicles.log.create",
    input: z.object(sourceInput),
    handler: (ctx, { refuelId, amountCents }, run) => updateCost(ctx, sourceOf(refuelId), { amountCents }, run.t),
  }),
];
const testRegistry = defineRegistry(
  withCostableTestEntity([...registry.manifests]).map((manifest) => (manifest.descriptor.id === "vehicles" ? { ...manifest, providers: { ...manifest.providers, mcp: async () => refuelTools } } : manifest)),
);

describe.skipIf(!integrationDatabaseAvailable())("MCP y costes (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp_costs");
    deps = await bootstrap(testRegistry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off" }));
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  /** Ana (OWNER) con un repostaje de 60 € que ya tiene su gasto. */
  async function scene() {
    const ana = await mcp.household({ modules: ["expenses", "vehicles"] });
    const { householdId } = ana;
    const vehicleId = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicleId, householdId, type: "CAR", name: "León", createdByMemberId: ana.memberId }).execute();
    const refuelId = createId();
    registerCostSource(householdId, refuelId, "Repostaje del León");
    await mcp.ok(ana.key, "vehicles_create_refuel", { householdId, refuelId, vehicleId, amountCents: 6000 });
    const { items } = await mcp.ok<ExpenseListOutput>(ana.key, "expenses_list_expenses", { householdId, originModule: "vehicles" });
    expect(items).toHaveLength(1);
    return { ana, householdId, refuelId, expense: items[0] as Expense };
  }
  const costOf = (householdId: string, refuelId: string) =>
    integrationDb().selectFrom("core_cost").selectAll().where("householdId", "=", householdId).where("sourceId", "=", refuelId).executeTakeFirstOrThrow();
  const amountOf = async (who: McpPerson, expenseId: string) => (await mcp.ok<Expense>(who.key, "expenses_get_expense", { householdId: who.householdId, expenseId })).amountCents;

  it("RF-GAS-58, RF-GAS-57 CA1, RF-GAS-07: el gasto que nace de un coste enseña de dónde viene, en la lista y en el detalle, y el filtro por origen deja fuera los demás", async () => {
    const { ana, householdId, refuelId, expense } = await scene();
    const origin = { moduleId: "vehicles", entityType: "refuel", entityId: refuelId, title: "Repostaje del León" };
    expect(expense).toMatchObject({ amountCents: 6000, amountFormatted: "60,00\u00a0€", origin });
    const own = await mcp.ok<Expense>(ana.key, "expenses_create_expense", { householdId, description: "Pan", amountCents: 250, idempotencyKey: "pan" });
    expect(own.origin).toBeNull();
    expect((await mcp.ok<Expense>(ana.key, "expenses_get_expense", { householdId, expenseId: expense.id })).origin).toMatchObject(origin);
    expect(await mcp.ok(ana.key, "expenses_list_expenses", { householdId, originModule: "vehicles" })).toMatchObject({ items: [{ id: expense.id }], summary: { count: 1, totalCents: 6000 } });
  });

  it("RF-GAS-58, RF-GAS-57 CA2, RF-NUC-128: editar y borrar ese gasto por MCP llega al coste en la misma operación", async () => {
    const { ana, householdId, refuelId, expense } = await scene();
    await mcp.ok(ana.key, "expenses_update_expense", { householdId, expenseId: expense.id, amountCents: 5500 });
    expect(await costOf(householdId, refuelId)).toMatchObject({ amountCents: 5500, status: "LINKED", providerRefId: expense.id });
    await mcp.ok(ana.key, "expenses_delete_expense", { householdId, expenseId: expense.id });
    expect(await costOf(householdId, refuelId)).toMatchObject({ amountCents: 5500, status: "DETACHED" });
  });

  it("RF-GAS-58, RF-NUC-128 (bloqueo): con el hogar saldando o archivado, ni Gastos ni el módulo cambian un coste con gasto por MCP; el módulo recibe su COST_LOCKED_* con el motivo, y no cambia nada", async () => {
    const { ana, householdId, refuelId, expense } = await scene();
    const viaModule = (amountCents: number, key = ana.key) => mcp.callTool<{ error: { message: string } }>(key, "vehicles_update_refuel", { householdId, refuelId, amountCents });
    const viaExpenses = () => mcp.callTool(ana.key, "expenses_update_expense", { householdId, expenseId: expense.id, amountCents: 1 });

    const zero = await viaModule(0);
    expect([zero.code, zero.data.error.message]).toEqual(["COST_LOCKED_ZERO", "No se ha guardado: un coste con gasto no puede ser de 0. Borra antes su gasto en Gastos"]);
    const eva = await mcp.join(householdId, "LIMITED", "Eva");
    const forbidden = await viaModule(7000, eva.key);
    expect(forbidden.code).toBe("COST_LOCKED_FORBIDDEN");
    expect(forbidden.data.error.message).toContain("no tienes permiso para cambiar el gasto");

    await mcp.setStatus(householdId, "SETTLING");
    const settling = await viaModule(7000);
    expect(settling.code).toBe("COST_LOCKED_SETTLING");
    expect(settling.data.error.message).toContain("el hogar está saldando cuentas");
    expect((await viaExpenses()).code).toBe("HOUSEHOLD_NOT_WRITABLE");
    expect((await mcp.callTool(ana.key, "expenses_delete_expense", { householdId, expenseId: expense.id })).code).toBe("HOUSEHOLD_NOT_WRITABLE");

    await mcp.setStatus(householdId, "ARCHIVED");
    expect((await viaModule(7000)).isError).toBe(true);
    expect((await viaExpenses()).code).toBe("HOUSEHOLD_NOT_WRITABLE");
    await mcp.setStatus(householdId, "ACTIVE");
    expect([(await costOf(householdId, refuelId)).amountCents, await amountOf(ana, expense.id)]).toEqual([6000, 6000]);
    await mcp.ok(ana.key, "vehicles_update_refuel", { householdId, refuelId, amountCents: 7000 });
    expect(await amountOf(ana, expense.id)).toBe(7000);
  });
});
