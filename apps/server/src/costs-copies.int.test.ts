import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { todayIn } from "@fogarr/core/lib/dates";
import { syncCostCopies, syncCostCopiesJob } from "@/core/costs";
import { tenantDb } from "@/core/db";
import { configureHouseholdJobs } from "@/core/jobs";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { startVehiclesHarness, type Home, type Reply, type VehiclesHarness } from "./vehicles.harness";

// RF-NUC-128 (módulo de origen desactivado o retirado): el importe que guarda un registro alcanza al de
// su coste, contra PostgreSQL REAL. Recorre TODAS las entidades `costable` de los descriptores.

const today = todayIn("Europe/Madrid", new Date());
/** Entidades que no guardan copia: su importe vive solo en `core_cost` (RF-MAS-110), así que no hay nada que igualar. */
const NO_COPY = ["pets.serviceRecord", "pets.supplyPurchase", "pets.vetVisit"];

interface Case {
  path(run: Run): Promise<string>;
  body: Record<string, unknown>;
  /** Campo del cuerpo que cambia el importe, para la edición del propio módulo. */
  amount(cents: number): Record<string, unknown>;
  /** Ruta de UN registro, si no es la del alta más su id. */
  item?(id: string): string;
}
interface Run {
  post(rest: string, body: Record<string, unknown>): Promise<string>;
  car(): Promise<string>;
  insurer(): Promise<string>;
}
const ofCar = (path: string, body: Record<string, unknown>): Case => ({
  path: async (run) => `/vehicles/vehicles/${await run.car()}/${path}`,
  body: { amountCents: 1_000, ...body },
  amount: (amountCents) => ({ amountCents }),
});
const CASES: Record<string, Case> = {
  "vehicles.refuel": ofCar("refuels", { quantityMilli: 10_000 }),
  "vehicles.serviceRecord": ofCar("service-records", { title: "Pastillas" }),
  "vehicles.inspection": ofCar("inspections", { result: "FAVORABLE" }),
  "vehicles.insurancePolicy": ofCar("insurance-policies", { startDate: "2026-01-01", endDate: "2027-12-31" }),
  "vehicles.taxPayment": ofCar("tax-payments", { year: Number(today.slice(0, 4)), paidOn: today }),
  "vehicles.fine": ofCar("fines", { offenseDate: today, description: "Aparcar mal", fullAmountCents: 1_000 }),
  "vehicles.otherCost": ofCar("other-costs", { description: "Peaje" }),
  "maintenance.intervention": {
    path: async () => "/maintenance/interventions",
    body: { title: "Cambio del vaso", cost: { amountCents: 1_000 } },
    amount: (amountCents) => ({ cost: { amountCents } }),
  },
  "maintenance.contractBill": {
    path: async (run) => `/maintenance/contracts/${await run.post("/maintenance/contracts", { kind: "GAS", name: "Gas" })}/bills`,
    body: { issuedOn: today, amountCents: 1_000 },
    amount: (amountCents) => ({ amountCents }),
    item: (id) => `/maintenance/bills/${id}`,
  },
};

describe("RF-NUC-128: copias del importe", () => {
  it("toda entidad que admite costes declara dónde guarda su copia, y tiene su caso en esta prueba", async () => {
    const costable = registry.descriptors.flatMap(({ id, entities }) => entities.filter((entity) => entity.costable).map((entity) => `${id}.${entity.type}`));
    const declared = await Promise.all(registry.manifests.map(async ({ descriptor, providers }) => Object.keys((await providers?.costCopies?.()) ?? {}).map((type) => `${descriptor.id}.${type}`)));
    expect([...declared.flat(), ...NO_COPY].sort()).toEqual(costable.sort());
    expect(Object.keys(CASES).sort()).toEqual(declared.flat().sort());
  });

  it("las de Mascotas no tienen de verdad ninguna columna de importe", () => {
    expect(NO_COPY.map((key) => key.split(".")[0])).toEqual(NO_COPY.map(() => "pets"));
    expect(registry.manifests.find(({ descriptor }) => descriptor.id === "pets")?.providers?.costCopies).toBeUndefined();
  });

  it("quien declara copias sigue también `core.cost.updated`", () => {
    for (const { descriptor, providers, consumes } of registry.manifests) {
      if (providers?.costCopies) expect(consumes?.map((item) => item.event), descriptor.id).toContain("core.cost.updated");
    }
  });
});

describe.skipIf(!integrationDatabaseAvailable())("RF-NUC-128: el importe alcanza al módulo que estaba desactivado (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_cost_copies");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    configureHouseholdJobs({ disabledModules: [] });
    home = await h.newHome();
  });

  const url = (rest: string) => `/api/v1/households/${home.id}${rest}`;
  const ok = (reply: Reply, status = 200) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const run: Run = {
    post: async (rest, body) => String(ok(await h.ana.send("POST", url(rest), body), 201).id),
    car: () => h.newVehicle(home),
    insurer: () => h.newContact(home, "Mutua", ["insurer"]),
  };
  const enable = async (moduleId: string, enabled: boolean) => ok(await h.ana.send("PUT", url(`/modules/${moduleId}`), { enabled }));
  /** Lo que hace el bus con las entregas a un módulo desactivado. */
  const discardEvents = () => integrationDb().deleteFrom("core_event_outbox").where("householdId", "=", home.id).execute();

  async function start(key: string) {
    const [moduleId = ""] = key.split(".");
    const item = CASES[key] as Case;
    const path = await item.path(run);
    const id = await run.post(path, { ...item.body, ...(key === "vehicles.insurancePolicy" ? { insurerContactId: await run.insurer() } : {}) });
    // Una multa nace pendiente: su coste, al pagarla.
    if (key === "vehicles.fine") ok(await h.ana.send("POST", url(`${path}/${id}/pay`), { amountCents: 1_000, cost: { createExpense: true } }));
    const cost = await integrationDb().selectFrom("core_cost").select(["status", "providerRefId"]).where("sourceId", "=", id).executeTakeFirstOrThrow();
    expect(cost.status).toBe("LINKED");
    const expense = url(`/expenses/expenses/${cost.providerRefId}`);
    const stored = async () => {
      const [moduleId = "", entityType = ""] = key.split(".");
      const copies = await registry.manifests.find(({ descriptor }) => descriptor.id === moduleId)?.providers?.costCopies?.();
      return (await copies?.[entityType]?.read(tenantDb(integrationDb(), home.id), [id], { lock: false }))?.[0]?.amountCents;
    };
    return {
      moduleId,
      id,
      stored,
      editExpense: async (amountCents: number) => ok(await h.ana.send("PATCH", expense, { amountCents })),
      removeExpense: async () => ok(await h.ana.send("DELETE", expense)),
      editRecord: (cents: number) => h.ana.send("PATCH", url(item.item?.(id) ?? `${path}/${id}`), item.amount(cents)),
    };
  }

  it.each(Object.keys(CASES))("%s: editar su gasto con el módulo desactivado llega al registro al reactivarlo; borrarlo después conserva el último importe", async (key) => {
    const record = await start(key);
    await enable(record.moduleId, false);
    await record.editExpense(2_500);
    await record.editExpense(2_700);
    await discardEvents();
    expect(await record.stored()).toBe(1_000);
    await enable(record.moduleId, true);
    expect(await record.stored()).toBe(2_700);

    await enable(record.moduleId, false);
    await record.editExpense(3_100);
    await record.removeExpense();
    await discardEvents();
    await enable(record.moduleId, true);
    expect(await record.stored()).toBe(3_100);
    expect(await integrationDb().selectFrom("core_cost").select("status").where("sourceId", "=", record.id).executeTakeFirst()).toEqual({ status: "DETACHED" });
  });

  it("vehicles.refuel: con el importe se rehace el precio por litro", async () => {
    const record = await start("vehicles.refuel");
    await enable("vehicles", false);
    await record.editExpense(1_500);
    await enable("vehicles", true);
    expect(await integrationDb().selectFrom("vehicles_refuel").select(["amountCents", "unitPriceMillis"]).where("id", "=", record.id).executeTakeFirst()).toEqual({ amountCents: 1_500, unitPriceMillis: 1_500 });
  });

  it("el trabajo diario repara un importe perdido, también al volver un módulo que estuvo retirado, sin tocar otros hogares ni lo que ya cuadra", async () => {
    const record = await start("maintenance.intervention");
    const table = () => integrationDb().selectFrom("maintenance_intervention").select(["updatedAt", "costCents"]).where("id", "=", record.id).executeTakeFirstOrThrow();
    const before = await table();
    await record.editExpense(4_200);
    await discardEvents();
    const sync = async () => (await syncCostCopiesJob.handler())({}, { now: new Date() } as never);
    configureHouseholdJobs({ disabledModules: ["maintenance"] });
    await sync();
    expect(await record.stored()).toBe(1_000);
    configureHouseholdJobs({ disabledModules: [] });
    await sync();
    // Nadie ha editado el registro: su fecha de cambio no se mueve.
    expect(await table()).toEqual({ ...before, costCents: 4_200 });
    expect(await syncCostCopies(tenantDb(integrationDb(), home.id), "maintenance")).toBe(0);
  });

  it("no pisa un cambio posterior del propio módulo que se está guardando a la vez", async () => {
    const record = await start("vehicles.otherCost");
    await record.editExpense(2_500);
    await discardEvents();
    // Una edición del módulo a medias: tiene el registro y aún no ha confirmado.
    const editing = await holdInTransaction(async (trx) => {
      await trx.updateTable("vehicles_other_cost").set({ amountCents: 9_900 }).where("id", "=", record.id).execute();
      await trx.updateTable("core_cost").set({ amountCents: 9_900 }).where("sourceId", "=", record.id).execute();
    });
    const syncing = syncCostCopies(tenantDb(integrationDb(), home.id), "vehicles");
    try {
      await waitForLockWaiters(1);
    } finally {
      await editing.release();
    }
    await syncing;
    expect(await record.stored()).toBe(9_900);
    // Y después, con el módulo ya activo, lo que edita el registro sigue mandando.
    ok(await record.editRecord(5_000));
    await syncCostCopies(tenantDb(integrationDb(), home.id), "vehicles");
    expect(await record.stored()).toBe(5_000);
  });
});
