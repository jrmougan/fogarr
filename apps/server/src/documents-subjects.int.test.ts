import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { lockHouseholdKey } from "@/core/db/tenant";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, waitForLockWaiters } from "@/core/testing/integration";
import { getExpense } from "@/modules/expenses/server/expenses.service";
import { registry } from "@/modules/registry";
import { startVehiclesHarness, type Home, type Reply, type VehiclesHarness } from "./vehicles.harness";

// RF-NUC-167 e: ninguna entidad de un módulo se borra dejando documentos sin dueño, contra PostgreSQL
// REAL. Recorre TODAS las que los descriptores marcan `attachable`: una nueva sin su caso aquí falla.

const today = todayIn("Europe/Madrid", new Date());
const day = (days: number) => addToPlainDate(today, { days });

interface Case {
  /** Crea la entidad (y de quién cuelgue) y devuelve su id y las rutas que la borran, por separado. */
  create(run: Run): Promise<{ id: string; removedBy: Array<[url: string, body?: Record<string, unknown>]> }>;
}
interface Run {
  post(rest: string, body: Record<string, unknown>): Promise<string>;
  car(): Promise<string>;
  contact(): Promise<string>;
}

/** Un registro de un vehículo: se va solo o con el vehículo. */
const record = (path: string, body: (run: Run) => Promise<Record<string, unknown>> | Record<string, unknown>): Case => ({
  async create(run) {
    const base = `/vehicles/vehicles/${await run.car()}`;
    const id = await run.post(`${base}/${path}`, await body(run));
    return { id, removedBy: [[`${base}/${path}/${id}`], [base, { confirmName: "León" }]] };
  },
});
const simple = (path: string, body: Record<string, unknown>): Case => ({
  async create(run) {
    const id = await run.post(path, body);
    return { id, removedBy: [[`${path}/${id}`]] };
  },
});

/** Un registro de una mascota: se va solo o con ella. */
const ofPet = (path: string, body: Record<string, unknown>): Case => ({
  async create(run) {
    const petId = await run.post("/pets/pets", { name: "Nube", speciesKey: "dog" });
    const id = await run.post(path, { petId, ...body });
    return { id, removedBy: [[`${path}/${id}`], [`/pets/pets/${petId}`, { confirmName: "Nube" }]] };
  },
});

const CASES: Record<string, Case> = {
  "pets.pet": {
    async create(run) {
      const id = await run.post("/pets/pets", { name: "Nube", speciesKey: "dog" });
      return { id, removedBy: [[`/pets/pets/${id}`, { confirmName: "Nube" }]] };
    },
  },
  "pets.insurancePolicy": {
    async create(run) {
      const petId = await run.post("/pets/pets", { name: "Nube", speciesKey: "dog" });
      const id = await run.post("/pets/insurance-policies", { insurerName: "Mutua", type: "HEALTH", petIds: [petId] });
      return { id, removedBy: [[`/pets/insurance-policies/${id}`], [`/pets/pets/${petId}`, { confirmName: "Nube" }]] };
    },
  },
  "pets.supplyPurchase": {
    async create(run) {
      const petId = await run.post("/pets/pets", { name: "Nube", speciesKey: "dog" });
      const supply = await run.post("/pets/supplies", { petId, name: "Pienso", category: "FOOD", packageUnit: "GRAM", restockMode: "MANUAL" });
      const id = await run.post("/pets/supply-purchases", { supplyId: supply });
      return { id, removedBy: [[`/pets/supply-purchases/${id}`], [`/pets/supplies/${supply}`], [`/pets/pets/${petId}`, { confirmName: "Nube" }]] };
    },
  },
  "pets.serviceRecord": ofPet("/pets/service-records", { kind: "GROOMING", title: "Peluquería" }),
  "pets.vetVisit": ofPet("/pets/visits", { status: "COMPLETED", visitDate: today }),
  "pets.vaccination": ofPet("/pets/vaccinations", { name: "Vacuna A", administeredOn: today }),
  "vehicles.vehicle": {
    async create(run) {
      const id = await run.car();
      return { id, removedBy: [[`/vehicles/vehicles/${id}`, { confirmName: "León" }]] };
    },
  },
  "vehicles.refuel": record("refuels", () => ({ quantityMilli: 40_000, amountCents: 6_000 })),
  "vehicles.serviceRecord": record("service-records", () => ({ title: "Pastillas", amountCents: 9_000 })),
  "vehicles.inspection": record("inspections", () => ({ result: "FAVORABLE", nextDueDate: day(300) })),
  "vehicles.insurancePolicy": record("insurance-policies", async (run) => ({ insurerContactId: await run.contact(), startDate: day(-10), endDate: day(300) })),
  "vehicles.issue": record("issues", () => ({ title: "Ruido" })),
  "vehicles.taxPayment": record("tax-payments", () => ({ year: Number(today.slice(0, 4)), amountCents: 7_000, paidOn: today })),
  "vehicles.fine": record("fines", () => ({ offenseDate: day(-1), description: "Aparcar mal", fullAmountCents: 20_000 })),
  "vehicles.otherCost": record("other-costs", () => ({ description: "Peaje", amountCents: 1_200 })),
  "maintenance.property": simple("/maintenance/properties", { name: "Pueblo" }),
  "maintenance.asset": simple("/maintenance/assets", { name: "Caldera" }),
  "maintenance.warranty": {
    async create(run) {
      const asset = `/maintenance/assets/${await run.post("/maintenance/assets", { name: "Caldera" })}`;
      const id = await run.post(`${asset}/warranties`, { startDate: today, endDate: day(300) });
      return { id, removedBy: [[`/maintenance/warranties/${id}`], [asset]] };
    },
  },
  "maintenance.intervention": simple("/maintenance/interventions", { title: "Cambio del vaso" }),
  "maintenance.issue": simple("/maintenance/issues", { title: "Gotera" }),
  "maintenance.contract": simple("/maintenance/contracts", { kind: "GAS", name: "Gas" }),
  "maintenance.contractBill": {
    async create(run) {
      const contract = `/maintenance/contracts/${await run.post("/maintenance/contracts", { kind: "GAS", name: "Gas" })}`;
      const id = await run.post(`${contract}/bills`, { issuedOn: today, amountCents: 5_000 });
      return { id, removedBy: [[`/maintenance/bills/${id}`], [contract]] };
    },
  },
  "expenses.expense": simple("/expenses/expenses", { description: "Compra", amountCents: 3_000, date: today }),
};

describe("RF-NUC-167 (e): entidades con documentos", () => {
  it("todas las que admiten documentos tienen su caso en esta prueba", () => {
    const declared = registry.descriptors.flatMap(({ id, entities }) => entities.filter((entity) => entity.attachable && !entity.memberScoped).map((entity) => `${id}.${entity.type}`));
    expect(Object.keys(CASES).sort()).toEqual(declared.sort());
  });
});

describe.skipIf(!integrationDatabaseAvailable())("RF-NUC-167 (e): borrar una entidad no deja documentos sin dueño (PostgreSQL)", () => {
  let h: VehiclesHarness;
  let home: Home;
  beforeAll(async () => {
    h = await startVehiclesHarness("fogarr_doc_subjects");
  });
  afterAll(async () => h?.stop());
  beforeEach(async () => {
    home = await h.newHome();
  });

  const url = (rest: string) => `/api/v1/households/${home.id}${rest}`;
  const ok = (reply: Reply, status: number) => {
    expect(reply.status, reply.text).toBe(status);
    return reply.json;
  };
  const run: Run = {
    post: async (rest, body) => String(ok(await h.ana.send("POST", url(rest), body), 201).id),
    car: () => h.newVehicle(home),
    contact: () => h.newContact(home, "Mutua", ["insurer"]),
  };

  it.each(Object.keys(CASES))("%s: sus documentos y sus avisos se van con ella, también si la borra la entidad de la que cuelga", async (key) => {
    const [moduleId = "", entityType = ""] = key.split(".");
    const ways = (await CASES[key]?.create(run))?.removedBy.length ?? 0;
    for (let way = 0; way < ways; way += 1) {
      const created = await CASES[key]?.create(run);
      const [path = "", body = {}] = created?.removedBy[way] ?? [];
      const document = await run.post("/documents", { title: "Papel", kind: "other", subject: { moduleId, entityType, entityId: created?.id }, expiresOn: day(100) });
      ok(await h.ana.send("DELETE", url(path), body), 200);
      const left = {
        read: (await h.ana.send("GET", url(`/documents/${document}`))).status,
        rows: await integrationDb().selectFrom("core_document").select("id").where("id", "=", document).execute(),
        reminders: await integrationDb().selectFrom("core_reminder").select("id").where("refId", "=", document).where("status", "=", "PENDING").execute(),
      };
      expect(left, path).toEqual({ read: 404, rows: [], reminders: [] });
    }
  });

  const paper = (entityId: string, extra: Record<string, unknown> = {}) => run.post("/documents", { title: "Contrato secreto", kind: "other", subject: { moduleId: "expenses", entityType: "expense", entityId }, ...extra });
  const documents = () => integrationDb().selectFrom("core_document").select("subjectId").where("householdId", "=", home.id).orderBy("subjectId").execute();
  const expenseOf = async (sourceId: string) => (await integrationDb().selectFrom("core_cost").select("providerRefId").where("sourceId", "=", sourceId).executeTakeFirstOrThrow()).providerRefId ?? "";

  it("RF-GAS-05 CA7: el gasto dice cuántos documentos se irán con él, sin títulos, también a quien no puede leerlos; sus ficheros siguen el borrado de siempre", async () => {
    const id = await run.post("/expenses/expenses", { description: "Compra", amountCents: 3_000, date: today });
    expect(ok(await h.ana.send("GET", url(`/expenses/expenses/${id}`)), 200).documentCount).toBe(0);
    const file = await h.ana.upload(home);
    await paper(id, { attachmentIds: [file] });
    await paper(id);
    // Sin leer documentos: Carlos sale del archivador, no de Gastos.
    const reader = await h.contextOf(h.carlos, home);
    const blind = { ...reader, can: (permission: string) => !permission.startsWith("core.document.") && reader.can(permission) } as typeof reader;
    const seen = await getExpense(blind, { expenseId: id }, h.t);
    expect(seen.documentCount).toBe(2);
    expect(JSON.stringify(seen)).not.toContain("Contrato secreto");

    ok(await h.ana.send("DELETE", url(`/expenses/expenses/${id}`)), 200);
    expect(await documents()).toEqual([]);
    // El fichero solo pierde su enlace: lo recoge la purga, como el ticket.
    expect(await integrationDb().selectFrom("core_attachment").select(["id", "deletedAt"]).where("id", "=", file).execute()).toEqual([{ id: file, deletedAt: null }]);
    expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("attachmentId", "=", file).execute()).toEqual([]);
  });

  it("RF-GAS-05 CA7: borrarlo desde su registro, su vehículo o su contrato sigue la misma regla, y se dice antes cuántos son", async () => {
    const car = await run.car();
    const refuel = (cents: number) => run.post(`/vehicles/vehicles/${car}/refuels`, { quantityMilli: 10_000, amountCents: cents });
    const [one, two] = [await refuel(1_000), await refuel(2_000)];
    const [first, second] = [await expenseOf(one), await expenseOf(two)];
    await paper(first);
    await paper(second);
    expect(ok(await h.ana.send("GET", url(`/vehicles/vehicles/${car}/refuels/${one}`)), 200).cost.link.documentCount).toBe(1);
    expect(ok(await h.ana.send("GET", url(`/vehicles/vehicles/${car}`)), 200).expenseDocumentCount).toBe(2);
    // Con el hogar saldando cuentas el gasto se conservaría: no se anuncia que se pierda nada.
    await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", home.id).execute();
    expect(ok(await h.ana.send("GET", url(`/vehicles/vehicles/${car}/refuels/${one}`)), 200).cost.link.documentCount).toBe(0);
    await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", home.id).execute();
    // Conservar el gasto conserva sus documentos.
    ok(await h.ana.send("DELETE", url(`/vehicles/vehicles/${car}/refuels/${one}`), { deleteExpense: false }), 200);
    expect(await documents()).toHaveLength(2);
    ok(await h.ana.send("DELETE", url(`/vehicles/vehicles/${car}`), { confirmName: "León", deleteExpenses: true }), 200);
    expect(await documents()).toEqual([{ subjectId: first }]);

    const contract = await run.post("/maintenance/contracts", { kind: "GAS", name: "Gas" });
    const bill = await expenseOf(await run.post(`/maintenance/contracts/${contract}/bills`, { issuedOn: today, amountCents: 5_000 }));
    await paper(bill);
    expect(ok(await h.ana.send("GET", url(`/maintenance/contracts/${contract}`)), 200).expenseDocumentCount).toBe(1);
    ok(await h.ana.send("DELETE", url(`/maintenance/contracts/${contract}`), { deleteExpense: true }), 200);
    expect(await documents()).toEqual([{ subjectId: first }]);
  });

  it("RF-VEH-05: borrar un vehículo con sus gastos no espera por el coste de otro gasto con las series ya tomadas (interbloqueo)", async () => {
    const car = await run.car();
    await run.post(`/vehicles/vehicles/${car}/refuels`, { quantityMilli: 10_000, amountCents: 1_000 });
    const allocated = await run.post("/expenses/expenses", { description: "Alfombrillas", amountCents: 3_000, date: today });
    ok(await h.ana.send("POST", url("/costs/allocate"), { expenseId: allocated, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: car }}), 200);
    // Otra persona está borrando el gasto imputado: ya tiene su coste y aún le faltan las series.
    const other = await holdInTransaction((trx) => trx.selectFrom("core_cost").select("id").where("providerRefId", "=", allocated).forUpdate().execute());
    const removing = h.ana.send("DELETE", url(`/vehicles/vehicles/${car}`), { confirmName: "León", deleteExpenses: true });
    try {
      await waitForLockWaiters(1);
      await integrationDb().transaction().execute(async (trx) => {
        await sql`set local lock_timeout = '1s'`.execute(trx);
        await lockHouseholdKey(trx, home.id, "core.reminder");
      });
    } finally {
      await other.release();
    }
    ok(await removing, 200);
  });
});
