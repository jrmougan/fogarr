import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Cost } from "@fogarr/core/contract";
import type { EntityRef } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { Expense, ExpenseListOutput } from "@fogarr/module-expenses/domain/types";
import type { Asset } from "@fogarr/module-maintenance/domain/types";
import { loadEnv } from "@/core/config";
import { recordCost, removeAllocationsFor, updateCost } from "@/core/costs";
import { costLockKey, costSubjectLockKey } from "@/core/costs/config";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type HouseholdContext } from "@/core/kernel";
import { registerCostSource, withAllocatableTestEntity, withCostableTestEntity } from "@/core/testing/costable";
import { holdHouseholdKey, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// «Imputar a» (docs/spec/01-nucleo.md, RF-NUC-174; docs/cambios/2026-12-20-imputar-gasto.md) contra
// PostgreSQL REAL, por la API y con Gastos de verdad. Dos destinos: los elementos de Mantenimiento
// y un módulo DE MENTIRA (`withAllocatableTestEntity`: los vehículos admiten gastos).

const COST_EVENTS = ["recorded", "updated", "removed", "detached", "allocated", "deallocated"].map((verb) => `core.cost.${verb}`);
const testRegistry = defineRegistry(
  withAllocatableTestEntity(withCostableTestEntity([...registry.manifests])).map((manifest) =>
    manifest.descriptor.id === "vehicles" ? { ...manifest, consumes: COST_EVENTS.map((event) => ({ event, handler: async () => async () => undefined })) } : manifest,
  ),
);

interface Reply<T> {
  status: number;
  json: T & { code?: string };
}
type Page<T> = { items: T[] };
type CostPage = Page<Cost> & { summary: { count: number; totalCents: number } };

describe.skipIf(!integrationDatabaseAvailable())("imputar un gasto a una entidad (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const mcp = createMcpHarness(() => app);
  const t = (key: string) => key;

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_allocations");
    deps = await bootstrap(testRegistry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off" }));
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function api<T = Record<string, unknown>>(who: McpPerson, method: string, path: string, body?: unknown): Promise<Reply<T>> {
    const response = await app.request(`/api/v1/households/${who.householdId}${path}`, {
      method,
      headers: { authorization: `Bearer ${who.key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, json: (text ? JSON.parse(text) : {}) as Reply<T>["json"] };
  }
  async function ok<T>(who: McpPerson, method: string, path: string, body?: unknown): Promise<T> {
    const reply = await api<T>(who, method, path, body);
    expect(reply.status, JSON.stringify(reply.json)).toBeLessThan(300);
    return reply.json;
  }

  const MODULES = ["expenses", "maintenance", "vehicles"];
  const assetRef = (entityId: string): EntityRef => ({ moduleId: "maintenance", entityType: "asset", entityId });
  const vehicleRef = (entityId: string): EntityRef => ({ moduleId: "vehicles", entityType: "vehicle", entityId });

  async function newAsset(who: McpPerson, name: string): Promise<EntityRef> {
    const known = await integrationDb().selectFrom("maintenance_property").select("id").where("householdId", "=", who.householdId).executeTakeFirst();
    const propertyId = known?.id ?? createId();
    if (!known) await integrationDb().insertInto("maintenance_property").values({ id: propertyId, householdId: who.householdId, name: "Casa", kind: "MAIN_RESIDENCE", isDefault: true }).execute();
    return assetRef((await ok<Asset>(who, "POST", "/maintenance/assets", { propertyId, name, categoryKey: "boiler" })).id);
  }
  async function newVehicle(who: McpPerson, name = "León"): Promise<EntityRef> {
    const id = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id, householdId: who.householdId, type: "CAR", name, createdByMemberId: who.memberId }).execute();
    return vehicleRef(id);
  }
  const newExpense = (who: McpPerson, over: Record<string, unknown> = {}) => ok<Expense>(who, "POST", "/expenses/expenses", { description: "Bomba de la caldera", amountCents: 8_000, date: "2026-12-10", ...over });

  /** Ana (OWNER) con un gasto suyo, una caldera, un horno y un coche. */
  async function scene() {
    const ana = await mcp.household({ modules: MODULES });
    const [boiler, oven, car] = [await newAsset(ana, "Caldera"), await newAsset(ana, "Horno"), await newVehicle(ana)];
    return { ana, boiler, oven, car, expense: await newExpense(ana) };
  }
  const allocate = (who: McpPerson, expenseId: string, subject: EntityRef, expectedSubject?: EntityRef | null) =>
    api<Cost>(who, "POST", "/costs/allocate", { expenseId, subject, ...(expectedSubject === undefined ? {} : { expectedSubject }) });
  const deallocate = (who: McpPerson, expenseId: string, expectedSubject?: EntityRef) => api(who, "POST", "/costs/deallocate", { expenseId, ...(expectedSubject ? { expectedSubject } : {}) });
  const rowsOf = (who: McpPerson) => integrationDb().selectFrom("core_cost").selectAll().where("householdId", "=", who.householdId).execute();
  const getExpense = (who: McpPerson, id: string) => ok<Expense>(who, "GET", `/expenses/expenses/${id}`);
  const costsOf = (who: McpPerson, subject: EntityRef, rest = "") => api<CostPage>(who, "GET", `/costs?subjectModule=${subject.moduleId}&subjectType=${subject.entityType}&subjectId=${subject.entityId}${rest}`);
  const targets = (who: McpPerson, q = "") => ok<Page<{ ref: EntityRef; title: string }>>(who, "GET", `/costs/targets${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  const eventsOf = async (who: McpPerson) =>
    (await integrationDb().selectFrom("core_event_outbox").select("event").where("householdId", "=", who.householdId).where("consumer", "=", "vehicles").where("event", "like", "core.cost.%").execute()).map((row) => row.event.replace("core.cost.", "")).sort();
  const contextOf = async (who: McpPerson): Promise<HouseholdContext> =>
    (await loadHouseholdContext({ kind: "user", userId: who.userId, deviceId: null }, who.householdId, { descriptors: testRegistry.descriptors, disabledModules: [] })).ctx;

  it("RF-NUC-174 CA1, RF-GAS-06: imputar crea un coste enlazado al gasto, sin gasto nuevo ni procedencia, y el gasto dice a qué está imputado", async () => {
    const { ana, boiler, expense } = await scene();
    const reply = await allocate(ana, expense.id, boiler, null);
    expect(reply.status).toBe(200);
    expect(reply.json).toMatchObject({ status: "LINKED", amountCents: 8_000, date: "2026-12-10", description: "Bomba de la caldera", source: { moduleId: "expenses", entityType: "expense", entityId: expense.id }, subject: boiler, link: { href: expect.stringContaining(expense.id) } });
    const after = await getExpense(ana, expense.id);
    expect(after).toMatchObject({ origin: null, allocation: { ...boiler, title: "Caldera", href: expect.stringMatching(`/maintenance/assets/${boiler.entityId}$`) } });
    expect({ ...after, allocation: null }).toEqual({ ...expense, allocation: null });
    expect((await ok<ExpenseListOutput>(ana, "GET", "/expenses/expenses")).items).toHaveLength(1);
  });

  it("RF-NUC-174 CA1 (módulo de mentira): vale igual para la entidad de otro módulo, sin código de Gastos ni del núcleo", async () => {
    const { ana, car, expense } = await scene();
    expect((await allocate(ana, expense.id, car)).status).toBe(200);
    expect((await getExpense(ana, expense.id)).allocation).toMatchObject({ ...car, title: "León" });
    expect((await costsOf(ana, car)).json.summary).toMatchObject({ count: 1, totalCents: 8_000 });
  });

  it("RF-NUC-174 CA2: un gasto se imputa como mucho a una entidad; se cambia y se quita sin tocar el gasto, y repetir no hace nada", async () => {
    const { ana, boiler, car, expense } = await scene();
    const first = await allocate(ana, expense.id, boiler, null);
    expect((await allocate(ana, expense.id, boiler, null)).json.id).toBe(first.json.id);
    expect(await eventsOf(ana)).toEqual(["allocated", "recorded"]);

    expect((await allocate(ana, expense.id, car, boiler)).status).toBe(200);
    expect(await rowsOf(ana)).toMatchObject([{ subjectId: car.entityId, sourceId: expense.id }]);
    expect((await costsOf(ana, boiler)).json.items).toEqual([]);

    expect((await deallocate(ana, expense.id, car)).json).toEqual({ expenseId: expense.id });
    expect((await deallocate(ana, expense.id, car)).status).toBe(200);
    expect(await rowsOf(ana)).toEqual([]);
    expect(await getExpense(ana, expense.id)).toEqual(expense);
    expect(await eventsOf(ana)).toEqual(["allocated", "allocated", "deallocated", "recorded", "recorded", "removed", "removed"]);
  });

  it("RF-NUC-174 CA3: quien decidió con un dato atrasado recibe 409 y no pisa el cambio de otra persona", async () => {
    const { ana, boiler, oven, car, expense } = await scene();
    await allocate(ana, expense.id, boiler, null);
    for (const stale of [await allocate(ana, expense.id, car, null), await allocate(ana, expense.id, car, oven), await deallocate(ana, expense.id, oven), await api(ana, "POST", "/costs/deallocate", { expenseId: expense.id, expectedSubject: null })]) expect([stale.status, stale.json.code]).toEqual([409, "COST_ALLOCATION_CONFLICT"]);
    expect(await rowsOf(ana)).toMatchObject([{ subjectId: boiler.entityId }]);
  });

  it("RF-NUC-174 CA3 (a la vez): una doble pulsación deja un coste y un solo evento; de dos destinos distintos a la vez gana uno y el otro recibe 409", async () => {
    const { ana, boiler, car, expense } = await scene();
    const held = await holdHouseholdKey(ana.householdId, costLockKey({ moduleId: "expenses", entityType: "expense", entityId: expense.id }));
    const twice = Promise.all([allocate(ana, expense.id, boiler, null), allocate(ana, expense.id, boiler, null)]);
    await waitForLockWaiters(2);
    await held.release();
    const replies = await twice;
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    expect(replies[0]?.json.id).toBe(replies[1]?.json.id);
    expect(await eventsOf(ana)).toEqual(["allocated", "recorded"]);

    const other = await newExpense(ana);
    const again = await holdHouseholdKey(ana.householdId, costLockKey({ moduleId: "expenses", entityType: "expense", entityId: other.id }));
    const race = Promise.all([allocate(ana, other.id, boiler, null), allocate(ana, other.id, car, null)]);
    await waitForLockWaiters(2);
    await again.release();
    const both = await race;
    expect(both.map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect((await rowsOf(ana)).filter((row) => row.sourceId === other.id)).toHaveLength(1);
  });

  it("RF-NUC-174 CA4: hace falta poder editar ESE gasto: el de otra persona, 403 a quien solo edita los suyos; uno que no existe o es de otro hogar, 404", async () => {
    const { ana, boiler, expense } = await scene();
    const carlos = await mcp.join(ana.householdId, "MEMBER", "Carlos");
    const eva = await mcp.join(ana.householdId, "LIMITED", "Eva");
    expect((await allocate(eva, expense.id, boiler)).status).toBe(403);
    expect((await allocate(carlos, expense.id, boiler)).status).toBe(200);
    expect((await deallocate(eva, expense.id)).status).toBe(403);

    const other = await scene();
    for (const id of ["inventado", other.expense.id]) expect((await allocate(ana, id, boiler)).status, id).toBe(404);
    expect((await deallocate(ana, other.expense.id)).status).toBe(404);
  });

  it("RF-NUC-174 CA5: hace falta poder registrar costes en el destino; ajeno, inexistente o que no admite gastos, el mismo 404, y no se ofrece", async () => {
    const { ana, boiler, expense } = await scene();
    const other = await scene();
    const wrong: EntityRef[] = [other.boiler, other.car, assetRef("inventado"), { ...boiler, entityType: "intervention" }, { ...boiler, entityType: "nada" }, { moduleId: "core", entityType: "member", entityId: ana.memberId }];
    const replies = await Promise.all(wrong.map((subject) => allocate(ana, expense.id, subject)));
    expect(new Set(replies.map((reply) => JSON.stringify([reply.status, reply.json.code, (reply.json as { message?: string }).message])))).toHaveLength(1);
    expect(replies[0]?.status).toBe(404);
    expect((await targets(ana)).items.map((item) => item.title).sort()).toEqual(["Caldera", "Horno", "León"]);

    // LIMITED ve la caldera y puede crear sus gastos, pero no registrar costes en ella.
    const eva = await mcp.join(ana.householdId, "LIMITED", "Eva");
    const can = (await contextOf(eva)).can;
    expect([can("expenses.expense.create"), can("maintenance.asset.read"), can("maintenance.intervention.create") && can("maintenance.intervention.readCosts")]).toEqual([true, true, false]);
    const own = await newExpense(eva);
    expect((await allocate(eva, own.id, boiler)).status).toBe(403);
    expect((await targets(eva)).items).toEqual([]);
    expect(await rowsOf(ana)).toEqual([]);
    // Y sin permiso de costes no ve los que haya.
    await allocate(ana, expense.id, boiler);
    expect((await costsOf(eva, boiler)).status).toBe(403);
  });

  it("RF-NUC-174 CA5 (módulo desactivado o sin Gastos): el módulo no se ofrece ni se descubre, y el gasto dice solo el módulo", async () => {
    const { ana, boiler, car, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    await mcp.setModule(ana.householdId, "maintenance", false);
    expect((await targets(ana)).items.map((item) => item.title)).toEqual(["León"]);
    expect((await getExpense(ana, expense.id)).allocation).toEqual({ moduleId: "maintenance" });
    // Tampoco se puede cambiar lo que no se ve: 403, sin decir a qué está imputado.
    const blocked = await allocate(ana, expense.id, car);
    expect(blocked.status).toBe(403);
    expect(JSON.stringify(blocked.json)).not.toContain(boiler.entityId);
    // Ni acertar ni fallar `expectedSubject` lo confirma.
    for (const guess of [boiler, assetRef("otro"), null]) expect(await allocate(ana, expense.id, car, guess)).toEqual(blocked);
    await mcp.setModule(ana.householdId, "maintenance", true);
    await mcp.setModule(ana.householdId, "expenses", false);
    expect((await targets(ana)).items).toEqual([]);
    for (const reply of [await allocate(ana, expense.id, car), await deallocate(ana, expense.id)]) expect([reply.status, reply.json.code]).toEqual([409, "COST_PROVIDER_INACTIVE"]);
  });

  it("RF-NUC-174 (destinos): el buscador filtra por texto y no ofrece un elemento retirado", async () => {
    const { ana, boiler, oven } = await scene();
    expect((await targets(ana, "CALD")).items).toMatchObject([{ ref: boiler, title: "Caldera" }]);
    await ok(ana, "POST", `/maintenance/assets/${oven.entityId}/retire`, { retiredOn: "2026-12-10" });
    expect((await targets(ana)).items.map((item) => item.title).sort()).toEqual(["Caldera", "León"]);
  });

  it("RF-NUC-174 CA6: un gasto que ya viene de un registro de un módulo no se imputa: 409 EXPENSE_HAS_ORIGIN", async () => {
    const { ana, boiler, car } = await scene();
    const source = registerCostSource(ana.householdId, createId());
    const cost = await recordCost(await contextOf(ana), { source, subject: car, amountCents: 6_000, date: "2026-12-10", description: "Repostaje" }, t);
    const expenseId = String(cost.link?.href.split("/").pop());
    const reply = await allocate(ana, expenseId, boiler);
    expect([reply.status, reply.json.code]).toEqual([409, "EXPENSE_HAS_ORIGIN"]);
    expect(await rowsOf(ana)).toHaveLength(1);
  });

  it("RF-NUC-174 CA7, RF-NUC-128: editar el gasto cambia el coste en la misma operación, también su concepto", async () => {
    const { ana, boiler, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    await ok(ana, "PATCH", `/expenses/expenses/${expense.id}`, { amountCents: 9_000, date: "2026-12-11" });
    expect(await rowsOf(ana)).toMatchObject([{ amountCents: 9_000, date: "2026-12-11", description: "Bomba de la caldera", status: "LINKED" }]);
    await ok(ana, "PATCH", `/expenses/expenses/${expense.id}`, { description: "Bomba nueva" });
    expect(await rowsOf(ana)).toMatchObject([{ amountCents: 9_000, description: "Bomba nueva" }]);
  });

  it("RF-NUC-174 CA7, RF-NUC-128 (bloqueo): saldando cuentas o archivado no se imputa ni se quita, y cambiar el coste desde el módulo da su COST_LOCKED_*", async () => {
    const { ana, boiler, car, expense } = await scene();
    const cost = (await allocate(ana, expense.id, boiler)).json;
    for (const [status, code] of [["SETTLING", "COST_LOCKED_SETTLING"], ["ARCHIVED", "COST_LOCKED_ARCHIVED"]] as const) {
      await mcp.setStatus(ana.householdId, status);
      for (const reply of [await allocate(ana, expense.id, car), await deallocate(ana, expense.id)]) expect(reply.status, status).toBe(409);
      await expect(updateCost(await contextOf(ana), cost.source as EntityRef, { amountCents: 1 }, t)).rejects.toMatchObject({ code });
    }
    expect(await rowsOf(ana)).toMatchObject([{ subjectId: boiler.entityId, amountCents: 8_000, status: "LINKED" }]);
    await mcp.setStatus(ana.householdId, "ACTIVE");
    await expect(updateCost(await contextOf(ana), cost.source as EntityRef, { amountCents: 0 }, t)).rejects.toMatchObject({ code: "COST_LOCKED_ZERO" });
    await updateCost(await contextOf(ana), cost.source as EntityRef, { amountCents: 7_000 }, t);
    expect((await getExpense(ana, expense.id)).amountCents).toBe(7_000);
  });

  it("RF-NUC-174 CA8: borrar el gasto deja el coste sin gasto, con su último importe; se quita de la entidad o vuelve a Gastos como un gasto normal", async () => {
    const { ana, boiler, expense } = await scene();
    const other = await newExpense(ana, { description: "Purgador" });
    for (const id of [expense.id, other.id]) await allocate(ana, id, boiler);
    for (const id of [expense.id, other.id]) await ok(ana, "DELETE", `/expenses/expenses/${id}`);
    const costs = (await costsOf(ana, boiler, "&sourceModule=expenses")).json;
    expect(costs).toMatchObject({ items: [{ status: "DETACHED", link: null }, { status: "DETACHED", link: null }], summary: { count: 2, totalCents: 16_000 } });

    expect((await deallocate(ana, expense.id, boiler)).status).toBe(200);
    expect((await costsOf(ana, boiler)).json.items).toMatchObject([{ description: "Purgador" }]);

    const linked = await ok<{ linked: string[] }>(ana, "POST", "/costs/link", { costIds: [costs.items.find((cost) => cost.description === "Purgador")?.id] });
    expect(linked.linked).toHaveLength(1);
    const [row] = await rowsOf(ana);
    expect(row).toMatchObject({ status: "LINKED", sourceId: row?.providerRefId });
    expect(await getExpense(ana, String(row?.providerRefId))).toMatchObject({ amountCents: 8_000, origin: null, allocation: boiler });
  });

  it("RF-NUC-174 CA9, RF-MAN-12: borrar el elemento conserva el gasto, ya sin imputar; los gastos imputados no impiden borrarlo", async () => {
    const { ana, boiler, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    await ok(ana, "DELETE", `/maintenance/assets/${boiler.entityId}`);
    expect(await rowsOf(ana)).toEqual([]);
    expect(await getExpense(ana, expense.id)).toEqual(expense);
    expect((await allocate(ana, expense.id, boiler)).status).toBe(404);
  });

  it("RF-NUC-174 CA9 (sin Gastos y saldando cuentas): la entidad de un módulo cualquiera también suelta sus gastos", async () => {
    const { ana, boiler, car, expense } = await scene();
    const other = await newExpense(ana);
    await allocate(ana, expense.id, car);
    await allocate(ana, other.id, boiler);
    await mcp.setStatus(ana.householdId, "SETTLING");
    await mcp.setModule(ana.householdId, "expenses", false);
    const ctx = await contextOf(ana);
    await ctx.db.transaction((tx) => removeAllocationsFor(ctx, car, { tx }));
    expect(await rowsOf(ana)).toMatchObject([{ subjectId: boiler.entityId }]);
  });

  it("RF-NUC-174 CA9 (a la vez): imputar mientras se borra el elemento no deja un coste huérfano", async () => {
    const { ana, boiler, expense } = await scene();
    const held = await holdHouseholdKey(ana.householdId, costSubjectLockKey(boiler));
    const both = Promise.all([api(ana, "DELETE", `/maintenance/assets/${boiler.entityId}`), allocate(ana, expense.id, boiler)]);
    await waitForLockWaiters(2);
    await held.release();
    const [removed, allocated] = await both;
    expect(removed.status).toBeLessThan(300);
    expect([200, 404]).toContain(allocated.status);
    expect(await rowsOf(ana)).toEqual([]);
  });

  it("RF-NUC-174 CA9 (a la vez): «Pasar a Gastos» mientras se borra el elemento no crea un gasto de más", async () => {
    const { ana, boiler, expense } = await scene();
    const cost = (await allocate(ana, expense.id, boiler)).json;
    await ok(ana, "DELETE", `/expenses/expenses/${expense.id}`);
    const ctx = await contextOf(ana);
    let linking: Promise<Reply<unknown>> | undefined;
    await ctx.db.transaction(async (tx) => {
      await removeAllocationsFor(ctx, boiler, { tx });
      linking = api(ana, "POST", "/costs/link", { costIds: [cost.id] });
      await waitForLockWaiters(1);
    });
    await linking;
    expect(await rowsOf(ana)).toEqual([]);
    expect((await ok<ExpenseListOutput>(ana, "GET", "/expenses/expenses")).items).toEqual([]);
  });

  it("RF-NUC-174 CA9 (a la vez): cambiar la imputación mientras se borra el elemento anterior no da un 403 falso", async () => {
    const { ana, boiler, car, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    const ctx = await contextOf(ana);
    let moving: Promise<Reply<Cost>> | undefined;
    await ctx.db.transaction(async (tx) => {
      await tx.deleteFrom("maintenance_asset").where("id", "=", boiler.entityId).execute();
      await removeAllocationsFor(ctx, boiler, { tx });
      moving = allocate(ana, expense.id, car);
      await waitForLockWaiters(1);
    });
    expect((await moving)?.status).toBe(200);
    expect(await rowsOf(ana)).toMatchObject([{ subjectId: car.entityId }]);
  });

  it("RF-NUC-174 CA7 (a la vez): editar el gasto mientras se imputa deja el coste con el importe del gasto", async () => {
    const { ana, boiler, expense } = await scene();
    const held = await holdHouseholdKey(ana.householdId, costLockKey({ moduleId: "expenses", entityType: "expense", entityId: expense.id }));
    const both = Promise.all([allocate(ana, expense.id, boiler), api(ana, "PATCH", `/expenses/expenses/${expense.id}`, { amountCents: 1_234 })]);
    await waitForLockWaiters(2);
    await held.release();
    expect((await both).map((reply) => reply.status)).toEqual([200, 200]);
    expect(await rowsOf(ana)).toMatchObject([{ amountCents: 1_234, status: "LINKED" }]);
  });

  it("RF-NUC-174 CA8 (saldando cuentas): el coste de un gasto ya borrado sí se quita", async () => {
    const { ana, boiler, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    await ok(ana, "DELETE", `/expenses/expenses/${expense.id}`);
    await mcp.setStatus(ana.householdId, "SETTLING");
    expect((await deallocate(ana, expense.id, boiler)).status).toBe(200);
    expect(await rowsOf(ana)).toEqual([]);
  });

  it("RF-NUC-174 CA10: el ticket del gasto no pasa al elemento, y el coste solo enseña concepto, importe, fecha y pagador", async () => {
    const { ana, boiler, expense } = await scene();
    const attachmentId = createId();
    await integrationDb()
      .insertInto("core_attachment")
      .values({ id: attachmentId, householdId: ana.householdId, storageKey: `x/${attachmentId}.webp`, originalName: "ticket.webp", mimeType: "image/webp", sizeBytes: 10, sha256: "0".repeat(64), uploadedByMemberId: ana.memberId })
      .execute();
    await integrationDb().insertInto("core_attachment_link").values({ id: createId(), householdId: ana.householdId, attachmentId, refModule: "expenses", refType: "expense", refId: expense.id, role: "receipt" }).execute();
    await allocate(ana, expense.id, boiler);
    const links = await integrationDb().selectFrom("core_attachment_link").select("refModule").where("attachmentId", "=", attachmentId).execute();
    expect(links).toEqual([{ refModule: "expenses" }]);
    expect(JSON.stringify((await costsOf(ana, boiler)).json)).not.toContain(attachmentId);
  });

  it("RF-NUC-174, RF-GAS-07: el filtro por origen incluye los imputados, también en su total", async () => {
    const { ana, boiler, car, expense } = await scene();
    const other = await newExpense(ana, { description: "Pan", amountCents: 250 });
    await allocate(ana, expense.id, boiler);
    await allocate(ana, other.id, car);
    const list = await ok<ExpenseListOutput>(ana, "GET", "/expenses/expenses?originModule=maintenance");
    expect(list).toMatchObject({ items: [{ id: expense.id }], summary: { count: 1, totalCents: 8_000 } });
    expect(list.items).toHaveLength(1);
  });

  it("RF-NUC-174, RF-MAN-06, RF-MAN-42: lo imputado cuenta en lo gastado en el elemento y en el informe, una sola vez", async () => {
    const { ana, boiler, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    await allocate(ana, (await newExpense(ana, { amountCents: 500, date: "2025-03-01" })).id, boiler);
    const asset = await ok<Asset>(ana, "GET", `/maintenance/assets/${boiler.entityId}`);
    expect(asset.costs).toMatchObject({ totalCents: 8_500, byYear: [{ year: 2026, totalCents: 8_000 }, { year: 2025, totalCents: 500 }] });
    for (const groupBy of ["asset", "category", "year", "property"]) {
      const report = await ok<{ rows: Array<{ totalCents: number; allocatedCents: number }>; totalCents: number }>(ana, "GET", `/maintenance/reports/costs?groupBy=${groupBy}&from=2026-01-01&to=2026-12-31`);
      expect(report, groupBy).toMatchObject({ rows: [{ totalCents: 8_000, allocatedCents: 8_000 }], totalCents: 8_000 });
    }
  });

  it("RF-NUC-174, RF-NUC-113: la actividad cuelga del gasto y nombra el módulo, nunca la entidad", async () => {
    const { ana, boiler, expense } = await scene();
    await allocate(ana, expense.id, boiler);
    await deallocate(ana, expense.id);
    const { items } = await ok<Page<{ event: string; summary: string }>>(ana, "GET", `/activity?refModule=expenses&refType=expense&refId=${expense.id}`);
    const texts = items.filter((item) => item.event.startsWith("core.cost.")).map((item) => item.summary);
    expect(texts).toHaveLength(2);
    expect(texts.join(" ")).toContain("Se imputó el gasto «Bomba de la caldera» a Mantenimiento");
    expect(texts.join(" ")).not.toContain("Caldera");
  });

  it("RF-NUC-174, RF-NUC-145, RF-NUC-147: un asistente busca a qué imputar, imputa y quita con las mismas reglas que la API", async () => {
    const { ana, boiler, expense } = await scene();
    const { householdId } = ana;
    const found = await mcp.ok<Page<{ ref: EntityRef }>>(ana.key, "core_list_cost_targets", { householdId, q: "caldera" });
    expect(found.items).toMatchObject([{ ref: boiler }]);
    await mcp.ok(ana.key, "core_allocate_expense", { householdId, expenseId: expense.id, subject: boiler });
    expect((await mcp.ok<Expense>(ana.key, "expenses_get_expense", { householdId, expenseId: expense.id })).allocation).toMatchObject({ ...boiler, title: "Caldera" });
    const eva = await mcp.join(householdId, "LIMITED", "Eva");
    expect((await mcp.callTool(eva.key, "core_deallocate_expense", { householdId, expenseId: expense.id })).code).toBe("FORBIDDEN");
    await mcp.ok(ana.key, "core_deallocate_expense", { householdId, expenseId: expense.id });
    expect(await rowsOf(ana)).toEqual([]);
  });
});
