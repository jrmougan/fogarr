import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import type { CostBreakdown, DueItem, Fine, Inspection, InsurancePolicy, OdometerReading, Refuel, ServiceRecord, TaxPayment, Vehicle, VehicleDetail, VehicleTco } from "@fogarr/module-vehicles/domain/types";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Herramientas MCP de Vehículos (docs/spec/05-vehiculos.md, apartado 5.2) de
// extremo a extremo contra PostgreSQL REAL, con el cliente del SDK.

type Args = Record<string, unknown>;

const YEAR = new Date().getUTCFullYear();
const today = () => todayIn("Europe/Madrid", new Date());
const day = (days: number) => addToPlainDate(today(), { days });

/** Argumentos válidos de CADA herramienta (sin `householdId`). Una nueva sin entrada aquí hace fallar las baterías. */
const VALID_ARGS: Record<string, (vehicle: string, fineId: string) => Args> = {
  vehicles_list_vehicles: () => ({}),
  vehicles_get_vehicle: (vehicle) => ({ vehicle }),
  vehicles_list_upcoming: (vehicle) => ({ vehicle }),
  vehicles_add_refuel: (vehicle) => ({ vehicle, quantityMilli: 40_000, idempotencyKey: createId() }),
  vehicles_add_odometer_reading: (vehicle) => ({ vehicle, odometerKm: 60_000, idempotencyKey: createId() }),
  vehicles_add_service_record: (vehicle) => ({ vehicle, title: "Cambio de aceite", idempotencyKey: createId() }),
  vehicles_add_inspection: (vehicle) => ({ vehicle, result: "FAVORABLE", validUntilDate: day(300), idempotencyKey: createId() }),
  vehicles_add_insurance_policy: (vehicle) => ({ vehicle, insurer: "Mutua", startDate: day(30), endDate: day(394), idempotencyKey: createId() }),
  vehicles_report_issue: (vehicle) => ({ vehicle, title: "Ruido al frenar", idempotencyKey: createId() }),
  vehicles_pay_tax: (vehicle) => ({ vehicle, year: YEAR, amountCents: 6_820 }),
  vehicles_list_fines: (vehicle) => ({ vehicle }),
  vehicles_add_fine: (vehicle) => ({ vehicle, description: "Zona azul", fullAmountCents: 4_000, idempotencyKey: createId() }),
  vehicles_pay_fine: (vehicle, fineId) => ({ vehicle, fineId }),
  vehicles_add_other_cost: (vehicle) => ({ vehicle, description: "Peaje", amountCents: 1_230, idempotencyKey: createId() }),
  vehicles_get_costs_summary: (vehicle) => ({ vehicle }),
};
const LIMITED_WRITES = ["vehicles_add_refuel", "vehicles_add_odometer_reading", "vehicles_report_issue"];
const MEMBER_WRITES = ["vehicles_add_service_record", "vehicles_add_inspection", "vehicles_add_insurance_policy", "vehicles_pay_tax", "vehicles_add_fine", "vehicles_pay_fine", "vehicles_add_other_cost"];

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: herramientas de Vehículos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-vehicles-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp_vehicles");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const toolNames = () => deps.mcpToolNames.filter((name) => name.startsWith("vehicles_"));
  const argsOf = (name: string, vehicle: string, fineId = "sin-multa"): Args => {
    const build = VALID_ARGS[name];
    if (!build) throw new Error(`Falta ${name} en VALID_ARGS: añade sus argumentos válidos`);
    return build(vehicle, fineId);
  };

  /** Cliente con una clave propia: el límite de 120 peticiones por minuto es por clave. */
  const as = async (person: Pick<McpPerson, "userId" | "householdId">) => {
    const key = await mcp.createKey(person.userId);
    const { householdId } = person;
    return {
      ok: <T = Record<string, unknown>>(name: string, args: Args = {}) => mcp.ok<T>(key, name, { householdId, ...args }),
      call: (name: string, args: Args = {}) => mcp.callTool<{ error: { code: string; message: string } }>(key, name, { householdId, ...args }),
    };
  };

  /** Un hogar con Ana (OWNER) y un coche con 60.000 km, un seguro que vence en 20 días y un plan anual. */
  const seeded = async () => {
    const ana = await mcp.household({ modules: ["expenses", "vehicles"] });
    const { householdId } = ana;
    const vehicleId = createId();
    const planId = createId();
    const fineId = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicleId, householdId, type: "CAR", name: "León", plate: "1234BCD", fuelType: "GASOLINE", nextInspectionDate: day(200), nextInspectionSource: "MANUAL" }).execute();
    await integrationDb().insertInto("vehicles_service_plan").values({ id: planId, householdId, vehicleId, title: "Aceite", intervalMonths: 12, baselineDate: day(-400), lastDoneDate: day(-400) }).execute();
    await integrationDb().insertInto("vehicles_fine").values({ id: fineId, householdId, vehicleId, offenseDate: day(-5), description: "Exceso de velocidad", fullAmountCents: 10_000, reducedAmountCents: 5_000, reducedUntilDate: day(120) }).execute();
    const client = await as(ana);
    await client.ok("vehicles_add_odometer_reading", { vehicle: "león", odometerKm: 60_000, readingDate: day(-30), idempotencyKey: createId() });
    return { ana, client, vehicleId, planId, fineId };
  };
  const contact = async (householdId: string, name: string, kinds = ["workshop"]) => {
    const id = createId();
    await integrationDb().insertInto("core_contact").values({ id, householdId, name, kinds, searchText: normalizeText(name) }).execute();
    return id;
  };
  const contacts = (householdId: string) => integrationDb().selectFrom("core_contact").select(["id", "name", "kinds"]).where("householdId", "=", householdId).orderBy("name").execute();

  /** Todo lo que una escritura del módulo podría dejar, de TODA la base de datos. */
  const dump = async () => ({
    vehicles: await integrationDb().selectFrom("vehicles_vehicle").selectAll().orderBy("id").execute(),
    readings: await integrationDb().selectFrom("vehicles_odometer_reading").selectAll().orderBy("id").execute(),
    refuels: await integrationDb().selectFrom("vehicles_refuel").selectAll().orderBy("id").execute(),
    records: await integrationDb().selectFrom("vehicles_service_record").selectAll().orderBy("id").execute(),
    inspections: await integrationDb().selectFrom("vehicles_inspection").selectAll().orderBy("id").execute(),
    policies: await integrationDb().selectFrom("vehicles_insurance_policy").selectAll().orderBy("id").execute(),
    issues: await integrationDb().selectFrom("vehicles_issue").selectAll().orderBy("id").execute(),
    taxes: await integrationDb().selectFrom("vehicles_tax_payment").selectAll().orderBy("id").execute(),
    fines: await integrationDb().selectFrom("vehicles_fine").selectAll().orderBy("id").execute(),
    otherCosts: await integrationDb().selectFrom("vehicles_other_cost").selectAll().orderBy("id").execute(),
    costs: await integrationDb().selectFrom("core_cost").selectAll().orderBy("id").execute(),
    contacts: await integrationDb().selectFrom("core_contact").selectAll().orderBy("id").execute(),
    reminders: await integrationDb().selectFrom("core_reminder").selectAll().orderBy("id").execute(),
    activity: await integrationDb().selectFrom("core_activity").selectAll().orderBy("id").execute(),
  });

  it("RF-VEH-08, RF-VEH-10 (MCP): un repostaje por matrícula deja su gasto, su lectura y el consumo del tramo; los costes cuadran", async () => {
    const { ana, client, vehicleId } = await seeded();
    await client.ok("vehicles_add_refuel", { vehicle: "1234-bcd", quantityMilli: 40_000, odometerKm: 60_500, refuelDate: day(-10), idempotencyKey: createId() });
    const refuel = await client.ok<Refuel & { amountFormatted: string }>("vehicles_add_refuel", { vehicle: "León", quantityMilli: 38_400, unitPriceMillis: 1500, odometerKm: 61_100, idempotencyKey: createId() });
    expect(refuel).toMatchObject({ vehicleId, amountCents: 5760, amountFormatted: "57,60\u00a0€", segment: { distanceKm: 600, consumptionMilliPer100Km: 6400 } });
    expect(await integrationDb().selectFrom("expenses_expense").select(["amountCents", "originId"]).where("householdId", "=", ana.householdId).execute()).toEqual([{ amountCents: 5760, originId: refuel.id }]);
    const { items } = await client.ok<{ items: Vehicle[] }>("vehicles_list_vehicles");
    expect(items).toMatchObject([{ id: vehicleId, currentOdometerKm: 61_100, status: "OVERDUE" }]);
    expect(await client.ok<CostBreakdown>("vehicles_get_costs_summary", { vehicle: "León" })).toMatchObject({ totalCents: 5760, categories: [{ category: "FUEL", totalCents: 5760, count: 1 }], entries: [{ entityId: refuel.id }] });
  });

  it("RF-VEH-37 (MCP): los próximos vencimientos juntan lo vencido, el seguro y la ITV del periodo pedido", async () => {
    const { ana, client, vehicleId, planId } = await seeded();
    await integrationDb().insertInto("vehicles_insurance_policy").values({ id: createId(), householdId: ana.householdId, vehicleId, startDate: day(-345), endDate: day(20) }).execute();
    const kinds = async (args: Args = {}) => (await client.ok<{ items: DueItem[] }>("vehicles_list_upcoming", args)).items.map((item) => item.kind);
    expect(await kinds()).toEqual(["SERVICE", "INSURANCE"]);
    expect(await kinds({ withinDays: 0, vehicle: "León" })).toEqual(["SERVICE"]);
    expect(await kinds({ withinDays: 365 })).toEqual(["SERVICE", "INSURANCE", "FINE", "INSPECTION"]);
    const sheet = await client.ok<VehicleDetail & { servicePlans: Array<{ id: string }> }>("vehicles_get_vehicle", { vehicle: vehicleId });
    expect(sheet).toMatchObject({ name: "León", currentPolicies: [{ endDate: day(20) }], servicePlans: [{ id: planId, status: "OVERDUE" }] });
  });

  it("RF-VEH-16, RF-VEH-30 (MCP): el taller por su nombre enlaza el que coincide, con varios devuelve los candidatos y con ninguno lo crea", async () => {
    const { ana, client, planId } = await seeded();
    const pepe = await contact(ana.householdId, "Talleres Pepe");
    const record = (extra: Args) => ({ vehicle: "León", title: "Cambio de aceite", idempotencyKey: createId(), ...extra });
    const linked = await client.ok<ServiceRecord>("vehicles_add_service_record", record({ workshop: "talleres pepe", servicePlanIds: [planId], amountCents: 9500 }));
    expect(linked).toMatchObject({ workshopContactId: pepe, plans: [{ id: planId }], amountCents: 9500 });
    expect(await client.ok("vehicles_list_upcoming")).toMatchObject({ items: [] });

    const other = await contact(ana.householdId, "Talleres Norte");
    const before = await dump();
    const ambiguous = await client.call("vehicles_add_service_record", record({ workshop: "Talleres" }));
    expect(ambiguous.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(ambiguous)).toContain(pepe);
    expect(JSON.stringify(ambiguous)).toContain(other);
    expect(await dump()).toEqual(before);
    expect(await client.ok("vehicles_add_service_record", record({ workshopContactId: other }))).toMatchObject({ workshopContactId: other });

    const created = await client.ok<ServiceRecord>("vehicles_add_service_record", record({ workshop: "Neumáticos Sur" }));
    expect(created.workshopContact).toMatchObject({ name: "Neumáticos Sur" });
    expect((await contacts(ana.householdId)).map((row) => row.name)).toEqual(["Neumáticos Sur", "Talleres Norte", "Talleres Pepe"]);
    // Si el registro falla, el taller nuevo tampoco se queda.
    expect((await client.call("vehicles_add_service_record", record({ workshop: "Fantasma", servicePlanIds: [createId()] }))).isError).toBe(true);
    expect(await contacts(ana.householdId)).toHaveLength(3);
  });

  it("RF-VEH-21, RF-VEH-23 y RF-VEH-30 (MCP): una ITV y un seguro enlazan o crean su contacto; la prima cuenta el día en que se paga", async () => {
    const { ana, client, vehicleId } = await seeded();
    const mutua = await contact(ana.householdId, "Mutua Gallega", ["insurer"]);
    const inspection = await client.ok<Inspection>("vehicles_add_inspection", { vehicle: "León", result: "FAVORABLE", validUntilDate: day(400), station: "ITV Vigo", amountCents: 4_500, idempotencyKey: createId() });
    expect(inspection).toMatchObject({ vehicleId, inspectionDate: today(), validUntilDate: day(400), stationContact: { name: "ITV Vigo" } });
    expect((await contacts(ana.householdId)).find((row) => row.name === "ITV Vigo")?.kinds).toEqual(["inspectionStation"]);
    const args = { vehicle: "León", startDate: day(20), endDate: day(384), idempotencyKey: createId() };
    const policy = await client.ok<InsurancePolicy>("vehicles_add_insurance_policy", { ...args, insurer: "mutua gallega", amountCents: 30_000, paidOn: day(-1) });
    expect(policy).toMatchObject({ insurerContactId: mutua, paidOn: day(-1), startDate: day(20) });
    expect(await client.ok<CostBreakdown>("vehicles_get_costs_summary", { vehicle: "León" })).toMatchObject({ entries: [{ category: "INSPECTION", date: today() }, { category: "INSURANCE", date: day(-1), amountCents: 30_000 }] });
    const before = await dump();
    expect((await client.call("vehicles_add_insurance_policy", { ...args, idempotencyKey: createId() })).code).toBe("VALIDATION_ERROR");
    expect((await client.call("vehicles_add_insurance_policy", { ...args, idempotencyKey: createId(), insurer: "Mutua Gallega", insurerContactId: mutua })).code).toBe("VALIDATION_ERROR");
    expect((await client.call("vehicles_add_insurance_policy", { ...args, idempotencyKey: createId(), insurer: "Otra", amountCents: 1, paidOn: day(5) })).isError).toBe(true);
    expect(await dump()).toEqual(before);
  });

  it("RF-VEH-18, RF-VEH-25 y RF-VEH-27 a 29 (MCP): avería, impuesto, multa y otro coste, y el coste total con todo; repetir un pago no cambia nada", async () => {
    const { client, vehicleId, fineId } = await seeded();
    const issue = await client.ok<{ id: string }>("vehicles_report_issue", { vehicle: "León", title: "Ruido al frenar", severity: "HIGH", idempotencyKey: createId() });
    expect((await client.ok<VehicleDetail>("vehicles_get_vehicle", { vehicle: "León" })).openIssues).toMatchObject([{ id: issue.id, severity: "HIGH" }]);

    expect((await client.call("vehicles_pay_tax", { vehicle: "León", year: YEAR })).code).toBe("VALIDATION_ERROR");
    const pay = (year: number, amountCents?: number) => client.ok<TaxPayment & { next: TaxPayment | null }>("vehicles_pay_tax", { vehicle: "León", year, ...(amountCents === undefined ? {} : { amountCents }) });
    const paid = await pay(YEAR, 6_820);
    expect(paid).toMatchObject({ year: YEAR, amountCents: 6_820, paidOn: today(), next: { year: YEAR + 1, amountCents: 6_820, paidOn: null } });
    // El siguiente, ya apuntado: se paga el que hay, con su importe.
    expect(await pay(YEAR + 1)).toMatchObject({ id: paid.next?.id, amountCents: 6_820, paidOn: today() });
    const before = await dump();
    expect(await pay(YEAR, 1)).toMatchObject({ id: paid.id, amountCents: 6_820, next: null });
    expect(await dump()).toEqual(before);

    const added = await client.ok<Fine>("vehicles_add_fine", { vehicle: "León", description: "Zona azul", fullAmountCents: 4_000, idempotencyKey: createId() });
    expect(await client.ok<{ items: Fine[] }>("vehicles_list_fines", { vehicle: "León" })).toMatchObject({ items: [{ id: added.id, status: "PENDING" }, { id: fineId, status: "PENDING" }] });
    expect(await client.ok<Fine>("vehicles_pay_fine", { vehicle: "León", fineId })).toMatchObject({ status: "PAID", amountCents: 5_000 });
    expect(await client.ok<Fine>("vehicles_pay_fine", { vehicle: "León", fineId, amountCents: 9 })).toMatchObject({ amountCents: 5_000 });
    await client.ok("vehicles_add_other_cost", { vehicle: "León", kind: "TOLL", description: "Peaje", amountCents: 1_230, idempotencyKey: createId() });

    const summary = await client.ok<CostBreakdown & { tco: VehicleTco }>("vehicles_get_costs_summary", { vehicle: vehicleId });
    const total = 6_820 * 2 + 5_000 + 1_230;
    expect(summary).toMatchObject({ totalCents: total, tco: { usageCents: total, totalCents: total, depreciationCents: null } });
    expect(summary.categories.map((item) => [item.category, item.totalCents])).toEqual([["TAX", 13_640], ["FINE", 5_000], ["OTHER", 1_230]]);
  });

  it("RF-VEH-01 (MCP): un nombre que coincide con dos vehículos devuelve los candidatos y no apunta nada; uno archivado solo se ve por su id", async () => {
    const { ana, client, vehicleId } = await seeded();
    const second = createId();
    const sold = createId();
    await integrationDb().insertInto("vehicles_vehicle").values([{ id: second, householdId: ana.householdId, type: "CAR", name: "León viejo" }, { id: sold, householdId: ana.householdId, type: "CAR", name: "Panda", archivedAt: new Date() }]).execute();
    const before = await dump();
    const ambiguous = await client.call("vehicles_add_odometer_reading", { vehicle: "leo", odometerKm: 61_000, idempotencyKey: createId() });
    expect(ambiguous.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(ambiguous)).toContain(vehicleId);
    expect(JSON.stringify(ambiguous)).toContain(second);
    expect(await dump()).toEqual(before);
    expect(await client.ok<OdometerReading>("vehicles_add_odometer_reading", { vehicle: "León", odometerKm: 61_000, idempotencyKey: createId() })).toMatchObject({ vehicleId });
    expect((await client.call("vehicles_get_vehicle", { vehicle: "Panda" })).code).toBe("NOT_FOUND");
    expect(await client.ok("vehicles_get_vehicle", { vehicle: sold })).toMatchObject({ name: "Panda" });
    expect((await client.call("vehicles_add_odometer_reading", { vehicle: sold, odometerKm: 1, idempotencyKey: createId() })).code).toBe("VEHICLE_ARCHIVED");
  });

  it("RF-NUC-147 (Vehículos): repetir un alta con la misma `idempotencyKey` no la duplica, ni a la vez; con otros datos, CONFLICT", async () => {
    const { ana, vehicleId } = await seeded();
    for (const [name, table] of [["vehicles_add_refuel", "vehicles_refuel"], ["vehicles_add_odometer_reading", "vehicles_odometer_reading"], ["vehicles_add_service_record", "vehicles_service_record"], ["vehicles_add_inspection", "vehicles_inspection"], ["vehicles_add_insurance_policy", "vehicles_insurance_policy"], ["vehicles_report_issue", "vehicles_issue"], ["vehicles_add_fine", "vehicles_fine"], ["vehicles_add_other_cost", "vehicles_other_cost"]] as const) {
      const client = await as(ana);
      const count = async () => (await integrationDb().selectFrom(table).select("id").execute()).length;
      const args = argsOf(name, vehicleId);
      const before = await count();
      const first = await client.ok<{ id: string }>(name, args);
      expect((await client.ok<{ id: string }>(name, args)).id, name).toBe(first.id);
      expect((await count()) - before, name).toBe(1);
      expect((await client.call(name, { ...args, vehicle: "León" })).code, name).toBe("CONFLICT");
      await Promise.all([1, 2, 3].map(() => client.call(name, { ...args, idempotencyKey: `a-la-vez-${name}` })));
      expect((await count()) - before, `${name} a la vez`).toBe(2);
      const { idempotencyKey: _omitted, ...without } = args;
      expect((await client.call(name, without)).isError, name).toBe(true);
    }
  });

  it("RF-VEH-32 (MCP, permisos): LIMITED lee y apunta repostajes, kilómetros y averías; lo demás, FORBIDDEN y sin dejar nada, tampoco el contacto", async () => {
    const { ana, vehicleId, fineId } = await seeded();
    const limited = await as(await mcp.join(ana.householdId, "LIMITED", "Nora"));
    const before = await dump();
    expect((await limited.call("vehicles_add_service_record", { ...argsOf("vehicles_add_service_record", vehicleId), workshop: "Nuevo" })).code).toBe("FORBIDDEN");
    for (const name of MEMBER_WRITES) expect((await limited.call(name, argsOf(name, vehicleId, fineId))).code, name).toBe("FORBIDDEN");
    expect(await dump()).toEqual(before);
    for (const name of toolNames().filter((tool) => !MEMBER_WRITES.includes(tool) && !LIMITED_WRITES.includes(tool))) await limited.ok(name, argsOf(name, vehicleId));
    for (const name of LIMITED_WRITES) await limited.ok(name, argsOf(name, vehicleId));
  });

  it("RNF-NUC-01, RF-NUC-147 (Vehículos): con un vehículo de otro hogar todas responden NOT_FOUND, y con el módulo desactivado MODULE_DISABLED; no escriben nada", async () => {
    const [home, other] = [await seeded(), await seeded()];
    const before = await dump();
    for (const name of toolNames()) {
      const args = argsOf(name, other.vehicleId, other.fineId);
      const client = await as(home.ana);
      if ("vehicle" in args) expect((await client.call(name, args)).code, name).toBe("NOT_FOUND");
      expect((await client.call(name, { ...args, householdId: other.ana.householdId })).code, `${name} en otro hogar`).toBe("NOT_FOUND");
    }
    expect(JSON.stringify(await home.client.ok("vehicles_list_vehicles"))).not.toContain(other.vehicleId);
    await mcp.setModule(home.ana.householdId, "vehicles", false);
    for (const name of toolNames()) expect((await (await as(home.ana)).call(name, argsOf(name, home.vehicleId, home.fineId))).code, name).toBe("MODULE_DISABLED");
    expect(await dump()).toEqual(before);
  });

  it("RF-NUC-147: cada herramienta registrada de Vehículos se ha ejecutado de verdad en este fichero", async () => {
    const { client, vehicleId, fineId } = await seeded();
    for (const name of toolNames()) await client.ok(name, argsOf(name, vehicleId, fineId));
    expect(toolNames()).toHaveLength(15);
    expect(toolNames().filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
