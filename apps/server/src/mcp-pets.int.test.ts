import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToPlainDate, todayIn, zonedInstant } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Herramientas MCP de Mascotas (docs/spec/04-mascotas.md, apartado 5.3) de extremo a extremo contra
// PostgreSQL REAL, con el cliente del SDK.

type Args = Record<string, unknown>;
const TZ = "Europe/Madrid";
const today = () => todayIn(TZ, new Date());
const day = (days: number) => addToPlainDate(today(), { days });
/** Ayer: a cualquier hora del día la toma y la rutina ya han llegado. */
const dose = (extra: Args = {}) => ({ medication: "Pastilla A", date: day(-1), time: "08:00", status: "GIVEN", idempotencyKey: createId(), ...extra });

/** Argumentos válidos de CADA herramienta (sin `householdId`). Una nueva sin entrada aquí hace fallar las baterías. */
const VALID_ARGS: Record<string, (ids: { petId: string; medicationId: string; careTaskId: string; supplyId: string }) => Args> = {
  pets_list_pets: () => ({}),
  pets_get_pet: ({ petId }) => ({ pet: petId }),
  pets_list_upcoming_care: ({ petId }) => ({ pet: petId }),
  pets_record_weight: ({ petId }) => ({ pet: petId, weightKg: 12.4, idempotencyKey: createId() }),
  pets_record_vaccination: ({ petId }) => ({ pet: petId, name: "Vacuna A", idempotencyKey: createId() }),
  pets_record_deworming: ({ petId }) => ({ pet: petId, type: "BOTH", idempotencyKey: createId() }),
  pets_record_vet_visit: ({ petId }) => ({ pet: petId, idempotencyKey: createId() }),
  pets_log_dose: ({ medicationId }) => dose({ medication: medicationId }),
  pets_log_care: ({ careTaskId }) => ({ routine: careTaskId, date: day(-1), idempotencyKey: createId() }),
  pets_record_supply_purchase: ({ supplyId }) => ({ supply: supplyId, idempotencyKey: createId() }),
  pets_get_cost_summary: ({ petId }) => ({ pet: petId }),
};
const LIMITED_TOOLS = ["pets_list_pets", "pets_get_pet", "pets_list_upcoming_care", "pets_record_weight", "pets_log_dose", "pets_log_care"];

describe.skipIf(!integrationDatabaseAvailable())("servidor MCP: herramientas de Mascotas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-mcp-pets-"));
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_mcp_pets");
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

  const toolNames = () => deps.mcpToolNames.filter((name) => name.startsWith("pets_"));
  const argsOf = (name: string, ids: Parameters<(typeof VALID_ARGS)[string]>[0]): Args => {
    const build = VALID_ARGS[name];
    if (!build) throw new Error(`Falta ${name} en VALID_ARGS: añade sus argumentos válidos`);
    return build(ids);
  };

  /** Cliente con una clave propia: el límite de 120 peticiones por minuto es por clave. */
  const as = async (person: Pick<McpPerson, "userId" | "householdId">) => {
    const key = await mcp.createKey(person.userId);
    const { householdId } = person;
    return {
      // oxlint-disable-next-line typescript/no-explicit-any -- respuesta JSON libre de una prueba
      ok: (name: string, args: Args = {}) => mcp.ok<any>(key, name, { householdId, ...args }),
      call: (name: string, args: Args = {}) => mcp.callTool<{ error: { code: string; message: string } }>(key, name, { householdId, ...args }),
    };
  };

  /** Un hogar con Ana (OWNER), una perra con una medicación a las 08:00 y un paseo a las 08:00 desde hace diez días. */
  const seeded = async () => {
    const ana = await mcp.household({ modules: ["expenses", "pets"] });
    const { householdId } = ana;
    const ids = { petId: createId(), medicationId: createId(), careTaskId: createId(), supplyId: createId() };
    const createdAt = new Date(Date.now() - 10 * 86_400_000);
    await integrationDb().insertInto("pets_pet").values({ id: ids.petId, householdId, name: "Nube", speciesKey: "dog" }).execute();
    await integrationDb().insertInto("pets_medication").values({ id: ids.medicationId, householdId, petId: ids.petId, name: "Pastilla A", schedule: "DAILY_TIMES", timesOfDay: ["08:00"], startDate: day(-10), createdAt }).execute();
    await integrationDb().insertInto("pets_care_task").values({ id: ids.careTaskId, householdId, petId: ids.petId, kind: "WALK", title: "Paseo", daysOfWeek: [1, 2, 3, 4, 5, 6, 7], timesOfDay: ["08:00"], createdAt }).execute();
    await integrationDb().insertInto("pets_supply").values({ id: ids.supplyId, householdId, petId: ids.petId, name: "Pienso A", category: "FOOD", packageQuantity: 12_000, packageUnit: "GRAM", dailyConsumption: 300, restockMode: "ESTIMATED", createdAt }).execute();
    return { ana, client: await as(ana), ids };
  };
  const contact = async (householdId: string, name: string, kinds = ["vetClinic"]) => {
    const id = createId();
    await integrationDb().insertInto("core_contact").values({ id, householdId, name, kinds, searchText: normalizeText(name) }).execute();
    return id;
  };
  const contacts = async (householdId: string) => (await integrationDb().selectFrom("core_contact").select("name").where("householdId", "=", householdId).orderBy("name").execute()).map((row) => row.name);

  const TABLES = ["pets_pet", "pets_weight_entry", "pets_vaccination", "pets_deworming", "pets_vet_visit", "pets_medication", "pets_medication_dose", "pets_care_task", "pets_care_log", "pets_supply", "pets_supply_purchase", "core_cost", "core_contact", "core_reminder", "core_activity"] as const;
  /** Todo lo que una escritura del módulo podría dejar, de TODA la base de datos. */
  const dump = async () => Object.fromEntries(await Promise.all(TABLES.map(async (table) => [table, await integrationDb().selectFrom(table).selectAll().orderBy("id").execute()] as const)));

  it("RF-MAS-124 y RF-MAS-20 (MCP): el peso se da en kilos, una mascota se encuentra por su nombre y, con varias, no se elige", async () => {
    const { ana, client, ids } = await seeded();
    const key = createId();
    const weight = await client.ok("pets_record_weight", { pet: "nube", weightKg: 12.405, idempotencyKey: key });
    expect(weight).toMatchObject({ petId: ids.petId, weightGrams: 12_405, measuredOn: today() });
    // El reintento del agente no apunta otro.
    expect(await client.ok("pets_record_weight", { pet: "nube", weightKg: 12.405, idempotencyKey: key })).toMatchObject({ id: weight.id });
    expect(await integrationDb().selectFrom("pets_weight_entry").select("id").where("householdId", "=", ana.householdId).execute()).toHaveLength(1);
    expect((await client.ok("pets_list_pets")).items).toMatchObject([{ id: ids.petId, weightGrams: 12_405 }]);
    const other = createId();
    await integrationDb().insertInto("pets_pet").values({ id: other, householdId: ana.householdId, name: "Nubecita", speciesKey: "cat" }).execute();
    const many = await client.call("pets_get_pet", { pet: "nub" });
    expect(many.code).toBe("VALIDATION_ERROR");
    for (const id of [ids.petId, other]) expect(JSON.stringify(many)).toContain(id);
    // La que coincide entera gana.
    expect(await client.ok("pets_get_pet", { pet: "Nube" })).toMatchObject({ id: ids.petId });
    expect((await client.call("pets_get_pet", { pet: "Trufa" })).code).toBe("NOT_FOUND");
    expect((await client.call("pets_record_weight", { pet: "Nube", weightKg: 5 })).isError).toBe(true);
  });

  it("RF-MAS-124 y RF-MAS-42 (MCP): una toma se marca con la hora que tocaba; sin ella no se adivina, y si ya estaba dice quién fue", async () => {
    const { ana, client, ids } = await seeded();
    const berta = await mcp.join(ana.householdId, "MEMBER", "Berta");
    const guess = await client.call("pets_log_dose", dose({ time: undefined }));
    expect(guess.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(guess)).toContain("08:00");
    const first = await client.ok("pets_log_dose", dose());
    expect(first).toMatchObject({ medicationId: ids.medicationId, status: "GIVEN", scheduledAt: zonedInstant(day(-1), "08:00", TZ).toISOString(), alreadyLogged: false });
    expect(await (await as(berta)).ok("pets_log_dose", dose({ status: "SKIPPED" }))).toMatchObject({ id: first.id, alreadyLogged: true, status: "GIVEN", loggedByMemberId: first.loggedByMemberId });
    expect((await client.call("pets_log_dose", dose({ time: "09:00" }))).code).toBe("VALIDATION_ERROR");
    expect(await client.ok("pets_log_dose", dose({ time: undefined, date: undefined, unscheduled: true }))).toMatchObject({ scheduledAt: null });
    expect(await integrationDb().selectFrom("pets_medication_dose").select("id").where("householdId", "=", ana.householdId).execute()).toHaveLength(2);
    const sheet = await client.ok("pets_get_pet", { pet: "Nube" });
    expect(sheet).toMatchObject({ medications: [{ id: ids.medicationId }], careTasks: [{ id: ids.careTaskId }], carePlans: [] });
  });

  it("RF-MAS-46 f y RF-NUC-175 (MCP): de una toma sin confirmar hay que decir cuándo se dio, y una pauta no se marca sin su registro", async () => {
    const { ana, client, ids } = await seeded();
    const due = zonedInstant(day(-1), "08:00", TZ);
    const own = { householdId: ana.householdId, refModule: "pets", title: "Aviso A", updatedAt: new Date() };
    const doseReminder = createId();
    await integrationDb().insertInto("core_reminder").values({ ...own, id: doseReminder, kind: "pets.medication.dose", dedupeKey: `pets:medication:${ids.medicationId}:08:00`, refType: "medication", refId: ids.medicationId, dueAt: due, status: "UNCONFIRMED", missedPolicy: "CONFIRM", overdueNotifyMinutes: 60 }).execute();
    const asked = await client.call("pets_log_dose", dose());
    expect(asked.code).toBe("DONE_AT_REQUIRED");
    expect(JSON.stringify(asked)).toContain("Pregunta a la persona");
    expect(JSON.stringify(asked)).toContain("loggedAt");
    const fromCore = await client.call("core_complete_reminder", { reminderId: doseReminder });
    expect(fromCore.code).toBe("DONE_AT_REQUIRED");
    expect(JSON.stringify(fromCore)).toContain(due.toISOString());
    const loggedAt = new Date(due.getTime() + 20 * 60_000).toISOString();
    expect(await client.ok("pets_log_dose", dose({ loggedAt }))).toMatchObject({ loggedAt, alreadyLogged: false });

    const planId = createId();
    const planReminder = createId();
    await integrationDb().insertInto("pets_care_plan").values({ id: planId, householdId: ana.householdId, petId: ids.petId, kind: "VACCINATION", name: "Pauta A", intervalValue: 1, intervalUnit: "YEAR", nextDueDate: today() }).execute();
    await integrationDb().insertInto("core_reminder").values({ ...own, id: planReminder, kind: "pets.carePlan", refType: "carePlan", refId: planId, dueDate: today() }).execute();
    expect((await client.call("core_complete_reminder", { reminderId: planReminder })).code).toBe("REMINDER_NEEDS_RECORD");
    expect(await integrationDb().selectFrom("core_reminder").select("status").where("id", "=", planReminder).executeTakeFirstOrThrow()).toEqual({ status: "PENDING" });
  });

  it("RF-MAS-124, RF-MAS-102 y RF-MAS-103 (MCP): marca una rutina por su título o apunta un cuidado suelto; con varias horas, pide cuál", async () => {
    const { ana, client, ids } = await seeded();
    const mark = (extra: Args = {}) => ({ routine: "paseo", date: day(-1), idempotencyKey: createId(), ...extra });
    expect(await client.ok("pets_log_care", mark())).toMatchObject({ careTaskId: ids.careTaskId, slot: "08:00", forDate: day(-1), status: "DONE", alreadyLogged: false });
    expect(await client.ok("pets_log_care", mark())).toMatchObject({ alreadyLogged: true });
    expect(await client.ok("pets_log_care", { pet: "Nube", kind: "WALK", title: "Paseo extra", idempotencyKey: createId() })).toMatchObject({ careTaskId: null, petId: ids.petId, title: "Paseo extra" });
    expect((await client.call("pets_log_care", { pet: "Nube", idempotencyKey: createId() })).code).toBe("VALIDATION_ERROR");
    expect((await client.call("pets_log_care", mark({ kind: "WALK" }))).code).toBe("VALIDATION_ERROR");
    await integrationDb().updateTable("pets_care_task").set({ timesOfDay: ["08:00", "20:00"] }).where("id", "=", ids.careTaskId).execute();
    const which = await client.call("pets_log_care", mark());
    expect(which.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(which)).toContain("20:00");
    expect(await integrationDb().selectFrom("pets_care_log").select("id").where("householdId", "=", ana.householdId).execute()).toHaveLength(2);
  });

  it("RF-MAS-124 y RF-MAS-50 (MCP): una visita enlaza o crea su clínica, guarda el peso y su coste crea el gasto; los costes cuadran", async () => {
    const { ana, client, ids } = await seeded();
    const clinic = await contact(ana.householdId, "Clínica Norte");
    const visit = (extra: Args = {}) => ({ pet: "Nube", idempotencyKey: createId(), ...extra });
    const linked = await client.ok("pets_record_vet_visit", visit({ vet: "clinica norte", weightKg: 12.4, amountCents: 4_500 }));
    expect(linked).toMatchObject({ petId: ids.petId, status: "COMPLETED", visitDate: today(), contactId: clinic, weightGrams: 12_400, cost: { amountCents: 4_500, amountFormatted: "45,00\u00a0€" } });
    expect(await integrationDb().selectFrom("expenses_expense").select("amountCents").where("householdId", "=", ana.householdId).execute()).toEqual([{ amountCents: 4_500 }]);
    expect(await client.ok("pets_get_cost_summary", { pet: "Nube" })).toMatchObject({ totalCents: 4_500, byOrigin: [{ origin: "VET", amountCents: 4_500 }] });
    await contact(ana.householdId, "Clínica Sur");
    const before = await dump();
    expect((await client.call("pets_record_vet_visit", visit({ vet: "Clínica" }))).code).toBe("VALIDATION_ERROR");
    expect((await client.call("pets_record_vet_visit", visit({ createExpense: false }))).code).toBe("VALIDATION_ERROR");
    // Si el registro falla, la clínica nueva tampoco se queda.
    expect((await client.call("pets_record_vaccination", visit({ name: "Vacuna A", vet: "Fantasma", carePlanId: createId() }))).isError).toBe(true);
    expect(await dump()).toEqual(before);
    expect(await client.ok("pets_record_vaccination", visit({ name: "Vacuna A", vet: "Clínica Este" }))).toMatchObject({ name: "Vacuna A", administeredOn: today(), contact: { name: "Clínica Este" } });
    expect(await contacts(ana.householdId)).toEqual(["Clínica Este", "Clínica Norte", "Clínica Sur"]);
  });

  it("RF-MAS-124 y RF-MAS-31 (MCP): una vacuna y una desparasitación con su pauta la avanzan y cambian los próximos cuidados", async () => {
    const { ana, client, ids } = await seeded();
    const plans = [createId(), createId()] as const;
    await integrationDb()
      .insertInto("pets_care_plan")
      .values([
        { id: plans[0], householdId: ana.householdId, petId: ids.petId, kind: "VACCINATION", name: "Pauta A", intervalUnit: "MONTH", intervalValue: 12, manualDueDate: day(-3), nextDueDate: day(-3) },
        { id: plans[1], householdId: ana.householdId, petId: ids.petId, kind: "DEWORMING_INTERNAL", name: "Pauta B", intervalUnit: "MONTH", intervalValue: 3, manualDueDate: day(5), nextDueDate: day(5) },
      ])
      .execute();
    expect((await client.ok("pets_list_upcoming_care")).items).toMatchObject([{ title: "Pauta A", status: "OVERDUE" }, { title: "Pauta B" }]);
    await client.ok("pets_record_vaccination", { pet: "Nube", name: "Vacuna A", carePlanId: plans[0], idempotencyKey: createId() });
    await client.ok("pets_record_deworming", { pet: "Nube", type: "INTERNAL", carePlanId: plans[1], idempotencyKey: createId() });
    expect((await client.ok("pets_list_upcoming_care", { pet: "Nube", days: 20 })).items).toEqual([]);
    expect((await client.ok("pets_list_upcoming_care", { pet: "Nube", days: 120 })).items).toMatchObject([{ title: "Pauta B" }]);
  });

  it("RF-MAS-124, RF-MAS-92 y RF-MAS-111 (MCP): una compra se apunta por el nombre del suministro, crea su gasto y no se repite", async () => {
    const { ana, client, ids } = await seeded();
    const buy = (extra: Args = {}) => ({ supply: "pienso a", idempotencyKey: createId(), ...extra });
    const once = buy({ packages: 2, amountCents: 5_990 });
    const purchase = await client.ok("pets_record_supply_purchase", once);
    expect(purchase).toMatchObject({ supplyId: ids.supplyId, supplyName: "Pienso A", petId: ids.petId, purchasedOn: today(), packages: 2, cost: { amountCents: 5_990, status: "LINKED" } });
    expect(await client.ok("pets_record_supply_purchase", once)).toMatchObject({ id: purchase.id });
    const supply = () => integrationDb().selectFrom("pets_supply").select(["lastPurchasedOn", "estimatedRunOutDate"]).where("id", "=", ids.supplyId).executeTakeFirst();
    expect(await supply()).toEqual({ lastPurchasedOn: today(), estimatedRunOutDate: day(80) });
    expect(await integrationDb().selectFrom("expenses_expense").select("amountCents").where("householdId", "=", ana.householdId).execute()).toEqual([{ amountCents: 5_990 }]);

    const other = createId();
    await integrationDb().insertInto("pets_supply").values({ id: other, householdId: ana.householdId, name: "Pienso B", category: "FOOD", packageUnit: "GRAM", restockMode: "MANUAL" }).execute();
    const before = await dump();
    const many = await client.call("pets_record_supply_purchase", buy({ supply: "pienso" }));
    expect(many.code).toBe("VALIDATION_ERROR");
    for (const id of [ids.supplyId, other]) expect(JSON.stringify(many)).toContain(id);
    expect((await client.call("pets_record_supply_purchase", buy({ supply: "Arena" }))).code).toBe("NOT_FOUND");
    expect((await client.call("pets_record_supply_purchase", buy({ createExpense: false }))).code).toBe("VALIDATION_ERROR");
    expect((await client.call("pets_record_supply_purchase", buy({ purchasedOn: day(5) }))).code).toBe("VALIDATION_ERROR");
    expect(await dump()).toEqual(before);
  });

  it("RF-MAS-124 y RNF-MAS-02 (MCP): LIMITED lee, pesa y marca; lo demás, FORBIDDEN y sin dejar nada, tampoco la clínica", async () => {
    const { ana, ids } = await seeded();
    const limited = await as(await mcp.join(ana.householdId, "LIMITED", "Nora"));
    const before = await dump();
    expect((await limited.call("pets_record_vet_visit", { ...argsOf("pets_record_vet_visit", ids), vet: "Nueva" })).code).toBe("FORBIDDEN");
    for (const name of toolNames().filter((tool) => !LIMITED_TOOLS.includes(tool))) expect((await limited.call(name, argsOf(name, ids))).code, name).toBe("FORBIDDEN");
    expect(await dump()).toEqual(before);
    for (const name of LIMITED_TOOLS) await limited.ok(name, argsOf(name, ids));
  });

  it("RNF-NUC-01, RF-NUC-147 y RNF-MAS-01 (MCP): con lo de otro hogar responden NOT_FOUND, y con el módulo desactivado MODULE_DISABLED; no escriben nada", async () => {
    const [home, other] = [await seeded(), await seeded()];
    const before = await dump();
    for (const name of toolNames()) {
      const args = argsOf(name, other.ids);
      const client = await as(home.ana);
      if (Object.keys(args).length > 0) expect((await client.call(name, args)).code, name).toBe("NOT_FOUND");
      expect((await client.call(name, { ...args, householdId: other.ana.householdId })).code, `${name} en otro hogar`).toBe("NOT_FOUND");
    }
    expect(JSON.stringify(await home.client.ok("pets_list_pets"))).not.toContain(other.ids.petId);
    await mcp.setModule(home.ana.householdId, "pets", false);
    for (const name of toolNames()) expect((await (await as(home.ana)).call(name, argsOf(name, home.ids))).code, name).toBe("MODULE_DISABLED");
    expect(await dump()).toEqual(before);
  });

  it("RF-NUC-147: cada herramienta registrada de Mascotas se ha ejecutado de verdad en este fichero", async () => {
    const { client, ids } = await seeded();
    for (const name of toolNames()) await client.ok(name, argsOf(name, ids));
    expect(toolNames()).toHaveLength(11);
    expect(toolNames().filter((name) => !mcp.succeeded.has(name))).toEqual([]);
  });
});
