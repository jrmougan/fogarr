import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import type { CostBreakdown, DueItem, OdometerReading, Refuel, ServiceRecord, Vehicle, VehicleDetail } from "@fogarr/module-vehicles/domain/types";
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

const today = () => todayIn("Europe/Madrid", new Date());
const day = (days: number) => addToPlainDate(today(), { days });

/** Argumentos válidos de CADA herramienta (sin `householdId`). Una nueva sin entrada aquí hace fallar las baterías. */
const VALID_ARGS: Record<string, (vehicle: string) => Args> = {
  vehicles_list_vehicles: () => ({}),
  vehicles_get_vehicle: (vehicle) => ({ vehicle }),
  vehicles_list_upcoming: (vehicle) => ({ vehicle }),
  vehicles_add_refuel: (vehicle) => ({ vehicle, quantityMilli: 40_000, idempotencyKey: createId() }),
  vehicles_add_odometer_reading: (vehicle) => ({ vehicle, odometerKm: 60_000, idempotencyKey: createId() }),
  vehicles_add_service_record: (vehicle) => ({ vehicle, title: "Cambio de aceite", idempotencyKey: createId() }),
  vehicles_get_costs_summary: (vehicle) => ({ vehicle }),
};
const LIMITED_WRITES = ["vehicles_add_refuel", "vehicles_add_odometer_reading"];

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
  const argsOf = (name: string, vehicle: string): Args => {
    const build = VALID_ARGS[name];
    if (!build) throw new Error(`Falta ${name} en VALID_ARGS: añade sus argumentos válidos`);
    return build(vehicle);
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
    await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicleId, householdId, type: "CAR", name: "León", plate: "1234BCD", fuelType: "GASOLINE", nextInspectionDate: day(200), nextInspectionSource: "MANUAL" }).execute();
    await integrationDb().insertInto("vehicles_service_plan").values({ id: planId, householdId, vehicleId, title: "Aceite", intervalMonths: 12, baselineDate: day(-400), lastDoneDate: day(-400) }).execute();
    const client = await as(ana);
    await client.ok("vehicles_add_odometer_reading", { vehicle: "león", odometerKm: 60_000, readingDate: day(-30), idempotencyKey: createId() });
    return { ana, client, vehicleId, planId };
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
    expect(await kinds({ withinDays: 365 })).toEqual(["SERVICE", "INSURANCE", "INSPECTION"]);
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
    for (const [name, table] of [["vehicles_add_refuel", "vehicles_refuel"], ["vehicles_add_odometer_reading", "vehicles_odometer_reading"], ["vehicles_add_service_record", "vehicles_service_record"]] as const) {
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

  it("RF-VEH-32 (MCP, permisos): LIMITED lee y apunta repostajes y kilómetros; un trabajo del taller, FORBIDDEN y sin dejar nada, tampoco el contacto", async () => {
    const { ana, vehicleId } = await seeded();
    const limited = await as(await mcp.join(ana.householdId, "LIMITED", "Nora"));
    const before = await dump();
    expect((await limited.call("vehicles_add_service_record", { ...argsOf("vehicles_add_service_record", vehicleId), workshop: "Nuevo" })).code).toBe("FORBIDDEN");
    expect(await dump()).toEqual(before);
    for (const name of toolNames().filter((tool) => tool !== "vehicles_add_service_record" && !LIMITED_WRITES.includes(tool))) await limited.ok(name, argsOf(name, vehicleId));
    for (const name of LIMITED_WRITES) await limited.ok(name, argsOf(name, vehicleId));
  });

  it("RNF-NUC-01, RF-NUC-147 (Vehículos): con un vehículo de otro hogar todas responden NOT_FOUND, y con el módulo desactivado MODULE_DISABLED; no escriben nada", async () => {
    const [home, other] = [await seeded(), await seeded()];
    const before = await dump();
    for (const name of toolNames()) {
      const args = argsOf(name, other.vehicleId);
      if ("vehicle" in args) expect((await home.client.call(name, args)).code, name).toBe("NOT_FOUND");
      expect((await home.client.call(name, { ...args, householdId: other.ana.householdId })).code, `${name} en otro hogar`).toBe("NOT_FOUND");
    }
    expect(JSON.stringify(await home.client.ok("vehicles_list_vehicles"))).not.toContain(other.vehicleId);
    await mcp.setModule(home.ana.householdId, "vehicles", false);
    const again = await as(home.ana);
    for (const name of toolNames()) expect((await again.call(name, argsOf(name, home.vehicleId))).code, name).toBe("MODULE_DISABLED");
    expect(await dump()).toEqual(before);
  });

  it("RF-NUC-147: cada herramienta registrada de Vehículos se ha ejecutado de verdad en este fichero", async () => {
    const { client, vehicleId } = await seeded();
    for (const name of toolNames()) await client.ok(name, argsOf(name, vehicleId));
    expect(toolNames()).toHaveLength(7);
    expect(toolNames().filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
