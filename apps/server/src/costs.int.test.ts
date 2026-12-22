import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COST_EXPENSE_FIXED, ForbiddenError, NotFoundError, PolicyError, ValidationError, type EntityRef, type MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { getCostFor, linkCosts, listCosts, listCostsBySubject, lockCostSource, recordCost, removeCost, sumCostsBySubject, syncFromProvider, updateCost, type RecordCostInput } from "@/core/costs";
import { costLockKey } from "@/core/costs/config";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type CostProvider, type HouseholdContext, type ModuleRegistry } from "@/core/kernel";
import { registerCostSource, withCostableTestEntity } from "@/core/testing/costable";
import { createTestHousehold, holdHouseholdKey, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, withoutSyncGuard, type FreshDatabase, type TestHousehold } from "@/core/testing/integration";
import { registry as installed } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Servicio de costes del núcleo contra PostgreSQL REAL, con el arranque de verdad y un
// `CostProvider` FALSO: el de Gastos tiene sus propias pruebas. El falso guarda sus «gastos» en
// `lists_list` para que la base de datos deshaga lo suyo como desharía un gasto, y avisa de
// vuelta (`syncFromProvider`) en cada cambio, como Gastos.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const t = (key: string) => key;

interface FakeExpense {
  source: string;
  amountCents: number;
  date: string;
  description: string;
  paidByMemberId: string | null;
}

const fake = {
  calls: [] as Array<{ name: "create" | "update" | "remove" | "release" | "describe"; args: unknown }>,
  /** Lanza este error DESPUÉS de haber escrito. Puede depender del coste. */
  fail: null as ((source: string) => Error | null) | null,
  settled: false,
};
const callsOf = (name: string) => fake.calls.filter((call) => call.name === name);

const readExpense = async (ctx: Pick<HouseholdContext, "db">, id: string): Promise<FakeExpense> =>
  JSON.parse((await ctx.db.selectFrom("lists_list").select("description").where("id", "=", id).executeTakeFirstOrThrow()).description ?? "null") as FakeExpense;
function failIfAsked(source: string): void {
  const error = fake.fail?.(source);
  if (error) throw error;
}

const sourceRef = (entityId: string): EntityRef => ({ moduleId: "vehicles", entityType: "refuel", entityId });

const provider: CostProvider = {
  async create(ctx, cost, attachmentIds) {
    fake.calls.push({ name: "create", args: { cost, attachmentIds } });
    const source = cost.source.entityId;
    const existing = await ctx.db.selectFrom("lists_list").select("id").where("name", "=", source).executeTakeFirst();
    if (existing) return { providerRefId: existing.id, existed: true };
    const id = createId();
    const expense: FakeExpense = { source, amountCents: cost.amountCents, date: cost.date, description: cost.description, paidByMemberId: cost.paidByMemberId };
    await ctx.db.insertInto("lists_list").values({ id, name: source, description: JSON.stringify(expense) }).execute();
    failIfAsked(source);
    return { providerRefId: id, existed: false };
  },
  async claim() {
    throw new Error("Aquí no se imputa ningún gasto: `cost-allocations.int.test.ts`");
  },
  async update(ctx, id, changes) {
    fake.calls.push({ name: "update", args: changes });
    const next = { ...(await readExpense(ctx, id)), ...changes };
    await ctx.db.updateTable("lists_list").set({ description: JSON.stringify(next) }).where("id", "=", id).execute();
    await syncFromProvider(ctx, id, sourceRef(next.source), changes);
    failIfAsked(next.source);
  },
  async remove(ctx, id, options) {
    fake.calls.push({ name: "remove", args: options });
    if (options?.keep || fake.settled) return { deleted: false };
    const { source } = await readExpense(ctx, id);
    await ctx.db.deleteFrom("lists_list").where("id", "=", id).execute();
    await syncFromProvider(ctx, id, sourceRef(source), { deleted: true });
    return { deleted: true };
  },
  async release(ctx, source) {
    fake.calls.push({ name: "release", args: source });
    const found = await ctx.db.selectFrom("lists_list").select("id").where("name", "=", source.entityId).executeTakeFirst();
    return { released: found !== undefined };
  },
  async describe(_ctx, ids) {
    fake.calls.push({ name: "describe", args: ids });
    return ids.map((id) => ({ providerRefId: id, href: `/expenses/${id}`, editHref: `/expenses/${id}/edit`, settled: fake.settled, splitSummary: "A partes iguales", documentCount: 0 }));
  },
};

/** El registro real con las entidades de prueba, el proveedor falso y un suscriptor de los eventos de coste. */
function testRegistry(): ModuleRegistry {
  const manifests = withCostableTestEntity([...installed.manifests]).map((manifest) => {
    if (manifest.descriptor.id === "expenses") return { ...manifest, providers: { ...manifest.providers, costs: async () => provider } };
    if (manifest.descriptor.id === "vehicles") {
      const consumes = ["recorded", "updated", "removed", "detached"].map((verb) => ({ event: `core.cost.${verb}`, handler: async () => async () => {} }));
      return { ...manifest, consumes };
    }
    // La mascota se ve con LIMITED; sus costes (`pets.cost.read`), desde MEMBER.
    if (manifest.descriptor.id === "pets") return { ...manifest, resolvers: { ...manifest.resolvers, vetVisit: async () => async (_ctx: HouseholdContext, ids: string[]) => ids.map((id) => ({ id, title: "Visita" })) } };
    return manifest;
  });
  return defineRegistry(manifests);
}

describe.skipIf(!integrationDatabaseAvailable())("costes de los módulos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  const registry = testRegistry();
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-costs-"));

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_costs");
    // El proveedor de mentira guarda sus gastos en `lists_list` sin ser Listas: aquí no se vigila la
    // sincronización (`@/core/testing/sync-guard`).
    await withoutSyncGuard(["lists_list"]);
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    fake.calls = [];
    fake.fail = null;
    fake.settled = false;
  });

  // ------------------------------------------------------------------------- Andamiaje

  interface Home extends TestHousehold {
    /** Contexto RECIÉN leído (estado del hogar, módulos y rol al día). */
    ctx(): Promise<HouseholdContext>;
    vehicle: EntityRef;
  }
  async function vehicleIn(householdId: string): Promise<EntityRef> {
    const id = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id, householdId, type: "CAR", name: "León" }).execute();
    return { moduleId: "vehicles", entityType: "vehicle", entityId: id };
  }
  const contextOf = async (userId: string, householdId: string) =>
    (await loadHouseholdContext({ kind: "user", userId, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [] })).ctx;
  async function newHome(options: { role?: MemberRole; modules?: string[] } = {}): Promise<Home> {
    const ids = await createTestHousehold({ ...(options.role ? { role: options.role } : {}), modules: options.modules ?? ["expenses", "lists", "vehicles", "pets"] });
    return { ...ids, vehicle: await vehicleIn(ids.householdId), ctx: () => contextOf(ids.userId, ids.householdId) };
  }
  async function addMember(home: Home, status: "ACTIVE" | "LEFT" = "ACTIVE"): Promise<string> {
    const id = createId();
    await integrationDb()
      .insertInto("core_member")
      .values({ id, householdId: home.householdId, displayName: "Nico", role: "LIMITED", status, ...(status === "LEFT" ? { leftAt: new Date() } : {}) })
      .execute();
    return id;
  }
  const newSource = (home: Home) => registerCostSource(home.householdId, createId());
  const input = (home: Home, overrides: Partial<RecordCostInput> = {}): RecordCostInput => ({
    source: newSource(home),
    subject: home.vehicle,
    amountCents: 5000,
    date: "2026-12-10",
    description: "Repostaje",
    ...overrides,
  });
  const setExpenses = (home: Home, enabled: boolean) =>
    integrationDb().updateTable("core_household_module").set({ enabled }).where("householdId", "=", home.householdId).where("moduleId", "=", "expenses").execute();
  const setStatus = (home: Home, status: "ACTIVE" | "SETTLING" | "ARCHIVED") => integrationDb().updateTable("core_household").set({ status }).where("id", "=", home.householdId).execute();
  const rowsOf = (home: Home) => integrationDb().selectFrom("core_cost").selectAll().where("householdId", "=", home.householdId).execute();
  async function rowOf(source: EntityRef) {
    return integrationDb().selectFrom("core_cost").selectAll().where("sourceId", "=", source.entityId).executeTakeFirstOrThrow();
  }
  /** Los «gastos» que hay de verdad en la base de datos. */
  async function expensesOf(home: Home): Promise<Array<FakeExpense & { id: string }>> {
    const rows = await integrationDb().selectFrom("lists_list").select(["id", "description"]).where("householdId", "=", home.householdId).execute();
    return rows.map((row) => ({ id: row.id, ...(JSON.parse(row.description ?? "null") as FakeExpense) }));
  }
  /** Eventos de coste del hogar, sin orden: `["recorded:MODULE", …]`. */
  async function eventsOf(home: Home): Promise<string[]> {
    const rows = await integrationDb().selectFrom("core_event_outbox").select(["event", "payload"]).where("householdId", "=", home.householdId).where("consumer", "=", "vehicles").where("event", "like", "core.cost.%").execute();
    return rows.map((row) => `${row.event.replace("core.cost.", "")}:${(row.payload as { origin: string }).origin}`).sort();
  }
  /** Como Gastos: transacción, clave del origen, cambio del gasto y aviso al núcleo. */
  async function fromExpenses(home: Home, source: EntityRef, change: Parameters<typeof syncFromProvider>[3]): Promise<void> {
    const ctx = await home.ctx();
    const { providerRefId } = await rowOf(source);
    await ctx.db.transaction(async (tx) => {
      await lockCostSource(tx, source);
      await syncFromProvider({ ...ctx, db: tx }, providerRefId ?? "", source, change);
    });
  }

  // -------------------------------------------------------------------------- recordCost

  it("RF-NUC-126, RF-NUC-129: con Gastos activo crea el gasto y lo enlaza; sin pagador, paga quien lo registra; repetirlo no escribe, no llama ni emite nada", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const data = input(home, { description: "  Repostaje  ", categoryHint: "vehicle" });
    const cost = await recordCost(ctx, data, t);
    const [expense] = await expensesOf(home);
    expect(cost).toMatchObject({ status: "LINKED", amountCents: 5000, currency: "EUR", description: "Repostaje", categoryHint: "vehicle", paidByMemberId: home.memberId, source: data.source, subject: home.vehicle });
    expect(cost.link).toEqual({ href: `/h/${home.householdId}/expenses/${expense?.id}`, editHref: `/h/${home.householdId}/expenses/${expense?.id}/edit`, settled: false, splitSummary: "A partes iguales", documentCount: 0 });
    expect(cost).not.toHaveProperty("warning");
    expect(expense).toMatchObject({ amountCents: 5000, paidByMemberId: home.memberId });
    expect(callsOf("create")).toMatchObject([{ args: { attachmentIds: [], cost: { id: cost.id } } }]);
    expect(await eventsOf(home)).toEqual(["recorded:MODULE"]);

    const again = await recordCost(await home.ctx(), data, t);
    // `createExpense: false` sobre uno enlazado no lo desenlaza.
    await recordCost(await home.ctx(), { ...data, createExpense: false }, t);
    expect(again).toEqual(cost);
    expect(callsOf("create")).toHaveLength(1);
    expect(callsOf("update")).toHaveLength(0);
    expect(await eventsOf(home)).toEqual(["recorded:MODULE"]);
    expect(await getCostFor(ctx, data.source, t)).toEqual(cost);
  });

  it("RF-NUC-126 (concurrencia): dos `recordCost` simultáneos del mismo origen dejan un coste, un gasto y un evento de alta", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const data = input(home);
    const held = await holdHouseholdKey(home.householdId, costLockKey(data.source));
    const both = [recordCost(ctx, data, t), recordCost(ctx, { ...data, amountCents: 6000 }, t)];
    await waitForLockWaiters(2);
    await held.release();
    const [a, b] = await Promise.all(both);
    expect(a?.id).toBe(b?.id);
    const rows = await rowsOf(home);
    const expenses = await expensesOf(home);
    expect(rows).toHaveLength(1);
    expect(expenses).toHaveLength(1);
    expect(expenses[0]?.amountCents).toBe(rows[0]?.amountCents);
    expect(await eventsOf(home)).toEqual(["recorded:MODULE", "updated:MODULE"]);
  });

  it("RF-NUC-126: los datos se validan (422 con su campo) y no queda nada escrito", async () => {
    const home = await newHome();
    const other = await newHome();
    const ctx = await home.ctx();
    const left = await addMember(home, "LEFT");
    const foreign = registerCostSource(other.householdId, createId());
    const cases: Array<[string, Partial<RecordCostInput>]> = [
      ["amountCents", { amountCents: -1 }],
      ["amountCents", { amountCents: 1.5 }],
      ["amountCents", { amountCents: 2_147_483_648 }],
      ["date", { date: "2026-02-30" }],
      ["description", { description: "   " }],
      ["description", { description: "x".repeat(201) }],
      ["paidByMemberId", { paidByMemberId: left }],
      ["paidByMemberId", { paidByMemberId: other.memberId }],
      ["source", { source: foreign }],
      ["source", { source: { moduleId: "vehicles", entityType: "refuel", entityId: "no-existe" } }],
      // Existe, pero no es `costable`.
      ["source", { source: home.vehicle }],
      ["subject", { subject: other.vehicle }],
      ["subject", { subject: { moduleId: "expenses", entityType: "expense", entityId: "x" } }],
    ];
    for (const [field, overrides] of cases) {
      const error = await recordCost(ctx, input(home, overrides), t).catch((caught: unknown) => caught);
      expect(error, `${field} ${JSON.stringify(overrides)}`).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).data).toEqual({ field });
    }
    expect(await rowsOf(home)).toEqual([]);
    expect(callsOf("create")).toHaveLength(0);
  });

  it("RF-NUC-129: si el proveedor rechaza tras haber escrito, se deshace solo lo suyo; la operación de origen se guarda, con su aviso", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    for (const [error, reason] of [
      [new PolicyError("HOUSEHOLD_NOT_WRITABLE", "no"), "POLICY"],
      [new ForbiddenError("no"), "FORBIDDEN"],
    ] as const) {
      fake.fail = () => error;
      const origin = createId();
      const cost = await ctx.db.transaction(async (tx) => {
        await tx.insertInto("pets_pet").values({ id: origin, name: "Origen", speciesKey: "dog" }).execute();
        return recordCost({ ...ctx, db: tx }, input(home), t);
      });
      // El pagador queda como se pidió: sin indicar.
      expect(cost).toMatchObject({ status: "UNLINKED", link: null, paidByMemberId: null, warning: { code: "COST_NOT_LINKED", reason } });
      expect(await integrationDb().selectFrom("pets_pet").select("id").where("id", "=", origin).execute()).toHaveLength(1);
    }
    expect(await expensesOf(home)).toEqual([]);
    expect(await rowsOf(home)).toHaveLength(2);
    expect(await eventsOf(home)).toEqual(["recorded:MODULE", "recorded:MODULE"]);
    // El aviso es de la escritura: al leerlo después no está.
    expect((await listCostsBySubject(ctx, home.vehicle, undefined, t))[0]).not.toHaveProperty("warning");
  });

  it("RF-NUC-129: cualquier otro error del proveedor se propaga y revierte también la operación de origen", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    for (const error of [new ValidationError("no"), new Error("fallo inesperado")]) {
      fake.fail = () => error;
      const origin = createId();
      await expect(
        ctx.db.transaction(async (tx) => {
          await tx.insertInto("pets_pet").values({ id: origin, name: "Origen", speciesKey: "dog" }).execute();
          await recordCost({ ...ctx, db: tx }, input(home), t);
        }),
      ).rejects.toBe(error);
      expect(await integrationDb().selectFrom("pets_pet").select("id").where("id", "=", origin).execute()).toEqual([]);
    }
    expect(await rowsOf(home)).toEqual([]);
    expect(await expensesOf(home)).toEqual([]);
    expect(await eventsOf(home)).toEqual([]);
  });

  it("RF-NUC-129 (hogar archivado o saldando): `recordCost` no lanza; el rechazo lo decide el proveedor y el coste queda sin enlazar", async () => {
    const home = await newHome();
    fake.fail = () => new PolicyError("HOUSEHOLD_NOT_WRITABLE", "no");
    for (const status of ["SETTLING", "ARCHIVED"] as const) {
      await setStatus(home, status);
      expect(await recordCost(await home.ctx(), input(home), t)).toMatchObject({ status: "UNLINKED", warning: { reason: "POLICY" } });
    }
  });

  it("RF-NUC-126: con Gastos desactivado guarda el coste y suma; activarlo después, o volver a guardar, no crea gastos retroactivos; pedirlo sí", async () => {
    const home = await newHome();
    await setExpenses(home, false);
    const data = input(home);
    const cost = await recordCost(await home.ctx(), data, t);
    expect(cost).toMatchObject({ status: "UNLINKED", link: null });
    expect(cost).not.toHaveProperty("warning");
    expect(await sumCostsBySubject(await home.ctx(), home.vehicle)).toEqual({ totalCents: 5000, count: 1 });

    await setExpenses(home, true);
    expect(await recordCost(await home.ctx(), { ...data, amountCents: 5500 }, t)).toMatchObject({ status: "UNLINKED", amountCents: 5500 });
    await updateCost(await home.ctx(), data.source, { description: "Otra" }, t);
    expect(fake.calls).toEqual([]);
    expect(await updateCost(await home.ctx(), data.source, { createExpense: true }, t)).toMatchObject({ status: "LINKED", paidByMemberId: home.memberId });
    expect(await expensesOf(home)).toMatchObject([{ amountCents: 5500, description: "Otra" }]);
  });

  it("RF-NUC-126: `createExpense: false` o un coste de 0 € quedan sin gasto y sin aviso, aunque se pida", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    for (const overrides of [{ createExpense: false }, { amountCents: 0 }, { amountCents: 0, createExpense: true }]) {
      const data = input(home, overrides);
      for (let i = 0; i < 2; i += 1) {
        const cost = await recordCost(ctx, data, t);
        expect(cost.status).toBe("UNLINKED");
        expect(cost).not.toHaveProperty("warning");
      }
    }
    expect(fake.calls).toEqual([]);
  });

  // ------------------------------------------------------------- Cambios, sincronización y borrado

  it("RF-NUC-128: cambiar un coste enlazado lleva al gasto SOLO lo que cambia, y el aviso de vuelta no repite el evento", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const payer = await addMember(home);
    const data = input(home, { categoryHint: "vehicle", paidByMemberId: payer });
    await recordCost(ctx, data, t);
    // Ausentes (categoría, pagador) no cambian.
    const { categoryHint: _c, paidByMemberId: _p, ...rest } = data;
    const cost = await recordCost(ctx, { ...rest, amountCents: 7000 }, t);
    expect(cost).toMatchObject({ status: "LINKED", amountCents: 7000, categoryHint: "vehicle", paidByMemberId: payer });
    expect(callsOf("update").map((call) => call.args)).toEqual([{ amountCents: 7000 }]);
    expect(await expensesOf(home)).toMatchObject([{ amountCents: 7000, paidByMemberId: payer }]);
    expect(await eventsOf(home)).toEqual(["recorded:MODULE", "updated:MODULE"]);

    // La categoría y la entidad a la que se imputa son solo del coste; el pagador no se puede vaciar.
    const other = await vehicleIn(home.householdId);
    await recordCost(ctx, { ...data, amountCents: 7000, subject: other, categoryHint: "home" }, t);
    expect(await updateCost(ctx, data.source, { paidByMemberId: null }, t)).toMatchObject({ subject: other, categoryHint: "home", paidByMemberId: payer, status: "LINKED" });
    expect(callsOf("update")).toHaveLength(1);
    expect(await eventsOf(home)).toHaveLength(3);
    await expect(updateCost(ctx, newSource(home), { amountCents: 1 }, t)).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateCost(ctx, data.source, { paidByMemberId: "nadie" }, t)).rejects.toMatchObject({ data: { field: "paidByMemberId" } });
  });

  it("RF-NUC-128 (cambio que el gasto no admite): lanza un error con el motivo y no se guarda nada, ni la operación del módulo; lo que no toca importe, fecha ni pagador se guarda siempre", async () => {
    const home = await newHome();
    const data = input(home);
    await recordCost(await home.ctx(), data, t);
    const before = await rowOf(data.source);
    const ctx = await home.ctx();
    const rejections = [
      [new PolicyError("HOUSEHOLD_NOT_WRITABLE", "no"), "COST_LOCKED_SETTLING"],
      [new ForbiddenError("no"), "COST_LOCKED_FORBIDDEN"],
      [new PolicyError(COST_EXPENSE_FIXED, "no"), "COST_LOCKED_SPLIT"],
    ] as const;
    for (const [error, code] of rejections) {
      fake.fail = () => error;
      for (const run of [
        (tx: HouseholdContext) => updateCost(tx, data.source, { amountCents: 8000, description: "Otra" }, t),
        (tx: HouseholdContext) => updateCost(tx, data.source, { date: "2026-12-11" }, t),
        (tx: HouseholdContext) => recordCost(tx, { ...data, amountCents: 8000 }, t),
      ]) {
        const operation = ctx.db.transaction(async (tx) => {
          await tx.updateTable("vehicles_vehicle").set({ name: "Cambiado" }).where("id", "=", home.vehicle.entityId).execute();
          await run({ ...ctx, db: tx });
        });
        await expect(operation, code).rejects.toMatchObject({ code, status: 409 });
      }
      // Aunque el módulo capturase el error y confirmase, coste y gasto siguen iguales.
      await ctx.db.transaction(async (tx) => {
        await updateCost({ ...ctx, db: tx }, data.source, { amountCents: 8000 }, t).catch(() => undefined);
      });
      // Sin tocar importe, fecha ni pagador (repetirlos no es tocarlos): se guarda.
      const renamed = await updateCost(ctx, data.source, { amountCents: 5000, description: `Nota ${code}`, categoryHint: code.toLowerCase() }, t);
      expect(renamed).toMatchObject({ status: "LINKED", description: `Nota ${code}`, amountCents: 5000 });
      expect(renamed).not.toHaveProperty("warning");
    }
    // 0 €: ni se llama a Gastos.
    fake.fail = null;
    const calls = callsOf("update").length;
    await expect(updateCost(ctx, data.source, { amountCents: 0 }, t)).rejects.toMatchObject({ code: "COST_LOCKED_ZERO" });
    expect(callsOf("update")).toHaveLength(calls);

    expect(await rowOf(data.source)).toMatchObject({ status: "LINKED", providerRefId: before.providerRefId, amountCents: 5000, date: before.date });
    expect(await expensesOf(home)).toMatchObject([{ amountCents: 5000, date: before.date, description: "Repostaje" }]);
    expect((await integrationDb().selectFrom("vehicles_vehicle").select("name").where("id", "=", home.vehicle.entityId).executeTakeFirstOrThrow()).name).toBe("León");
  });

  it("RF-NUC-126 (Gastos desactivado): cambiar el importe de un coste enlazado se guarda, lo desenlaza y avisa; «Pasar a Gastos» reutiliza después el mismo gasto", async () => {
    const home = await newHome();
    const data = input(home);
    await recordCost(await home.ctx(), data, t);
    await setExpenses(home, false);
    // Un cambio que no toca importe, fecha ni pagador no lo desenlaza.
    const renamed = await updateCost(await home.ctx(), data.source, { description: "Repostaje largo", categoryHint: "home" }, t);
    expect(renamed).toMatchObject({ status: "LINKED", link: null, description: "Repostaje largo" });
    expect(renamed).not.toHaveProperty("warning");
    const inactive = await updateCost(await home.ctx(), data.source, { amountCents: 8000 }, t);
    expect(inactive).toMatchObject({ status: "UNLINKED", amountCents: 8000, warning: { code: "COST_NOT_LINKED", reason: "INACTIVE" } });
    expect(await rowOf(data.source)).toMatchObject({ providerModule: null, providerRefId: null });
    expect(await expensesOf(home)).toMatchObject([{ amountCents: 5000 }]);

    await setExpenses(home, true);
    expect(await linkCosts(await home.ctx(), { costIds: [inactive.id] })).toEqual({ linked: [inactive.id], failed: [], remaining: 0 });
    // Sin la descripción: la del gasto puede haberse retocado.
    expect(callsOf("update").at(-1)?.args).toEqual({ amountCents: 8000, date: "2026-12-10", paidByMemberId: home.memberId });
    expect(await expensesOf(home)).toMatchObject([{ amountCents: 8000, description: "Repostaje" }]);
  });

  it("RF-NUC-128: editar el gasto en Gastos cambia el coste (sin su descripción) y lo emite como PROVIDER; si nada cambia de valor, ni escribe ni emite", async () => {
    const home = await newHome();
    const data = input(home);
    await recordCost(await home.ctx(), data, t);
    const before = await rowOf(data.source);
    await fromExpenses(home, data.source, { amountCents: 5000, date: "2026-12-10", paidByMemberId: home.memberId, description: "Retocada" });
    expect(await rowOf(data.source)).toEqual(before);
    expect(await eventsOf(home)).toEqual(["recorded:MODULE"]);

    await fromExpenses(home, data.source, { amountCents: 4200, date: "2026-12-09", description: "Retocada" });
    expect(await rowOf(data.source)).toMatchObject({ amountCents: 4200, date: "2026-12-09", description: "Repostaje", status: "LINKED" });
    expect(await eventsOf(home)).toEqual(["recorded:MODULE", "updated:PROVIDER"]);
    expect(callsOf("update")).toEqual([]);
  });

  it("RF-NUC-128: borrar el gasto deja el coste en DETACHED con su último importe; volver a guardar no rehace el gasto, pedirlo sí", async () => {
    const home = await newHome();
    const data = input(home);
    await recordCost(await home.ctx(), data, t);
    const expenseId = (await rowOf(data.source)).providerRefId ?? "";
    await fromExpenses(home, data.source, { deleted: true });
    await integrationDb().deleteFrom("lists_list").where("id", "=", expenseId).execute();
    expect(await rowOf(data.source)).toMatchObject({ status: "DETACHED", amountCents: 5000, providerModule: null, providerRefId: null });
    expect(await eventsOf(home)).toEqual(["detached:PROVIDER", "recorded:MODULE"]);

    expect(await recordCost(await home.ctx(), { ...data, amountCents: 5100 }, t)).toMatchObject({ status: "DETACHED", amountCents: 5100 });
    expect(await expensesOf(home)).toEqual([]);
    expect(await recordCost(await home.ctx(), { ...data, amountCents: 5100, createExpense: true }, t)).toMatchObject({ status: "LINKED" });
    expect(await expensesOf(home)).toMatchObject([{ amountCents: 5100 }]);
  });

  it("RF-NUC-128: borrar el coste borra su gasto, salvo liquidado, a petición o con Gastos desactivado, y emite un solo evento", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const removed = async (prepare: () => Promise<unknown> | void, options?: { deleteExpense?: boolean }) => {
      const data = input(home);
      await recordCost(ctx, data, t);
      await prepare();
      const result = await removeCost(ctx, data.source, options);
      expect(await getCostFor(ctx, data.source, t)).toBeNull();
      return result.expense;
    };
    expect(await removeCost(ctx, newSource(home))).toEqual({ expense: "none" });
    expect(await removed(() => undefined)).toBe("deleted");
    expect(await eventsOf(home)).toEqual(["recorded:MODULE", "removed:MODULE"]);
    expect(await removed(() => undefined, { deleteExpense: false })).toBe("kept");
    expect(callsOf("remove").at(-1)?.args).toEqual({ keep: true });
    expect(await removed(() => void (fake.settled = true))).toBe("kept");
    const calls = callsOf("remove").length;
    expect(await removed(() => setExpenses(home, false))).toBe("kept");
    expect(callsOf("remove")).toHaveLength(calls);
    // Sin gasto: nada que borrar.
    expect(await removed(() => undefined)).toBe("none");
  });

  it("RF-NUC-126 (aislamiento): un hogar no lee, cambia ni borra los costes de otro", async () => {
    const home = await newHome();
    const other = await newHome();
    const data = input(home);
    const cost = await recordCost(await home.ctx(), data, t);
    const foreign = await other.ctx();
    expect(await getCostFor(foreign, data.source, t)).toBeNull();
    expect(await listCostsBySubject(foreign, home.vehicle, undefined, t)).toEqual([]);
    expect(await sumCostsBySubject(foreign, home.vehicle)).toEqual({ totalCents: 0, count: 0 });
    await expect(updateCost(foreign, data.source, { amountCents: 1 }, t)).rejects.toBeInstanceOf(NotFoundError);
    expect(await removeCost(foreign, data.source)).toEqual({ expense: "none" });
    await expect(listCosts(foreign, { subjectModule: "vehicles", subjectType: "vehicle", subjectId: home.vehicle.entityId }, t)).rejects.toBeInstanceOf(NotFoundError);
    await foreign.db.transaction((tx) => syncFromProvider({ ...foreign, db: tx }, (cost.link?.href ?? "").split("/").at(-1) ?? "", data.source, { deleted: true }));

    // Un id ajeno o inexistente: 404 de toda la petición, sin enlazar el propio.
    const own = await recordCost(foreign, input(other, { createExpense: false }), t);
    await expect(linkCosts(foreign, { costIds: [own.id, cost.id] })).rejects.toBeInstanceOf(NotFoundError);
    await expect(linkCosts(foreign, { subject: home.vehicle })).rejects.toBeInstanceOf(NotFoundError);
    expect(await getCostFor(foreign, own.source as EntityRef, t)).toMatchObject({ status: "UNLINKED" });
    expect(await getCostFor(await home.ctx(), data.source, t)).toEqual(cost);
  });

  // ------------------------------------------------------------------------------- Rutas

  it("RF-NUC-126, RF-NUC-127: `costs.list` pagina de más reciente a más antiguo, pinta todos los gastos con una llamada y suma el filtro completo", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const dates = ["2026-12-01", "2026-12-02", "2026-12-02", "2026-12-03", "2026-12-04"];
    for (const [index, date] of dates.entries()) await recordCost(ctx, input(home, { date, amountCents: index * 100, ...(index === 4 ? {} : { createExpense: false }) }), t);
    await recordCost(ctx, input(home, { subject: await vehicleIn(home.householdId) }), t);
    const query = { subjectModule: "vehicles", subjectType: "vehicle", subjectId: home.vehicle.entityId } as const;
    fake.calls = [];
    const all = await listCosts(ctx, query, t);
    expect(all.items.map((cost) => cost.date)).toEqual([...dates].reverse());
    expect(all.summary).toEqual({ count: 5, totalCents: 1000, linkableCount: 3 });
    expect(callsOf("describe")).toHaveLength(1);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listCosts(ctx, { ...query, limit: 2, cursor }, t);
      expect(page.summary.count).toBe(5);
      seen.push(...page.items.map((cost) => cost.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(all.items.map((cost) => cost.id));

    // Rango con los dos extremos incluidos, también para el módulo de origen.
    const range = { from: "2026-12-02", to: "2026-12-03" };
    expect((await listCosts(ctx, { ...query, ...range }, t)).summary).toEqual({ count: 3, totalCents: 600, linkableCount: 3 });
    expect(await sumCostsBySubject(ctx, home.vehicle, range)).toEqual({ totalCents: 600, count: 3 });
    expect(await listCostsBySubject(ctx, home.vehicle, range, t)).toHaveLength(3);
    await expect(listCosts(ctx, { ...query, from: "ayer" }, t)).rejects.toMatchObject({ data: { field: "from" } });
    for (const wrong of [{ subjectId: "no-existe" }, { subjectType: "nave" }, { subjectModule: "lists" as const, subjectType: "list" }]) {
      await expect(listCosts(ctx, { ...query, ...wrong }, t)).rejects.toBeInstanceOf(NotFoundError);
    }
  });

  it("RF-NUC-127 (permiso): sin el permiso de ver costes del módulo, 403 al listar y al enlazar; con el módulo desactivado, 404", async () => {
    const home = await newHome({ role: "LIMITED" });
    const petId = createId();
    await integrationDb().insertInto("pets_pet").values({ id: petId, householdId: home.householdId, name: "Luna", speciesKey: "dog" }).execute();
    const pet: EntityRef = { moduleId: "pets", entityType: "pet", entityId: petId };
    const ctx = await home.ctx();
    const query = { subjectModule: "pets", subjectType: "pet", subjectId: petId } as const;
    const cost = await recordCost(ctx, { source: { moduleId: "pets", entityType: "vetVisit", entityId: createId() }, subject: pet, amountCents: 100, date: "2026-12-10", description: "Veterinario", createExpense: false }, t);
    await expect(listCosts(ctx, query, t)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(linkCosts(ctx, { subject: pet })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(linkCosts(ctx, { costIds: [cost.id] })).rejects.toBeInstanceOf(ForbiddenError);
    expect(fake.calls).toEqual([]);

    await integrationDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", home.householdId).where("moduleId", "=", "pets").execute();
    await expect(listCosts(await home.ctx(), query, t)).rejects.toBeInstanceOf(NotFoundError);
    await expect(linkCosts(await home.ctx(), { costIds: [cost.id] })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("RF-NUC-127: en bloque enlaza lo que puede, dice lo que falla, conserva el avance y repetirlo no duplica gastos", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const gone = await addMember(home);
    const good = await recordCost(ctx, input(home, { createExpense: false, date: "2026-12-02" }), t);
    const bad = await recordCost(ctx, input(home, { createExpense: false, date: "2026-12-01", paidByMemberId: gone }), t);
    const zero = await recordCost(ctx, input(home, { amountCents: 0 }), t);
    const policy = await recordCost(ctx, input(home, { createExpense: false }), t);
    fake.fail = (source) => (source === bad.source.entityId ? new ValidationError("pagador") : source === policy.source.entityId ? new PolicyError("X", "no") : null);

    const first = await linkCosts(ctx, { costIds: [good.id, bad.id, zero.id, policy.id, good.id] });
    expect(first).toEqual({
      linked: [good.id],
      failed: [
        { costId: bad.id, reason: "INVALID" },
        { costId: zero.id, reason: "INVALID" },
        { costId: policy.id, reason: "POLICY" },
      ],
      remaining: 0,
    });
    // Los que fallan ya están en `failed`: `remaining` son los que no se han intentado.
    expect(await linkCosts(ctx, { subject: home.vehicle })).toEqual({ linked: [], failed: [{ costId: bad.id, reason: "INVALID" }, { costId: policy.id, reason: "POLICY" }], remaining: 0 });
    fake.fail = null;
    expect(await linkCosts(ctx, { subject: home.vehicle })).toEqual({ linked: [bad.id, policy.id], failed: [], remaining: 0 });
    expect(await linkCosts(ctx, { costIds: [good.id] })).toEqual({ linked: [good.id], failed: [], remaining: 0 });
    expect(await expensesOf(home)).toHaveLength(3);
    expect(await eventsOf(home)).toEqual([...Array<string>(4).fill("recorded:MODULE"), ...Array<string>(3).fill("updated:MODULE")]);
  });

  it("RF-NUC-127 (concurrencia): dos «Pasar a Gastos» a la vez crean un solo gasto por coste", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const costs = [];
    for (let i = 0; i < 4; i += 1) costs.push(await recordCost(ctx, input(home, { createExpense: false }), t));
    const results = await Promise.all([linkCosts(ctx, { costIds: costs.map((cost) => cost.id) }), linkCosts(ctx, { costIds: costs.map((cost) => cost.id).reverse() })]);
    for (const result of results) expect(result.linked.toSorted()).toEqual(costs.map((cost) => cost.id).toSorted());
    expect(await expensesOf(home)).toHaveLength(4);
    expect(callsOf("create")).toHaveLength(4);
  });

  it("RF-NUC-127 (muchos): enlaza como mucho 100 por petición y los que fallan siempre no impiden llegar a los que van detrás", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    // Los 110 más antiguos fallan siempre; detrás hay 105 que no.
    const rows = Array.from({ length: 215 }, (_, index) => ({ index, source: newSource(home) }));
    await integrationDb()
      .insertInto("core_cost")
      .values(
        rows.map(({ index, source }) => ({
          id: createId(),
          householdId: home.householdId,
          sourceModule: "vehicles",
          sourceType: "refuel",
          sourceId: source.entityId,
          subjectModule: "vehicles",
          subjectType: "vehicle",
          subjectId: home.vehicle.entityId,
          amountCents: 100,
          currency: "EUR",
          date: index < 110 ? "2026-01-01" : "2026-01-02",
          description: "Coste",
        })),
      )
      .execute();
    const failing = new Set(rows.slice(0, 110).map(({ source }) => source.entityId));
    fake.fail = (source) => (failing.has(source) ? new ValidationError("pagador") : null);
    const first = await linkCosts(ctx, { subject: home.vehicle });
    expect([first.linked.length, first.failed.length, first.remaining]).toEqual([100, 110, 5]);
    const second = await linkCosts(ctx, { subject: home.vehicle });
    expect([second.linked.length, second.failed.length, second.remaining]).toEqual([5, 110, 0]);

    // Un permiso que falta solo para ESOS gastos (son de otra persona) no detiene a los de detrás.
    const reachable = await recordCost(ctx, { ...input(home, { createExpense: false }), date: "2026-01-03" }, t);
    fake.fail = (source) => (failing.has(source) ? new ForbiddenError("no") : null);
    expect((await linkCosts(ctx, { subject: home.vehicle })).linked).toEqual([reachable.id]);

    // Si los rechaza todos por el estado del hogar, se para en los 100 primeros y responde el rechazo.
    fake.calls = [];
    fake.fail = () => new PolicyError("HOUSEHOLD_NOT_WRITABLE", "saldando");
    await setStatus(home, "SETTLING");
    await expect(linkCosts(await home.ctx(), { subject: home.vehicle })).rejects.toBeInstanceOf(PolicyError);
    expect(callsOf("create")).toHaveLength(100);
  }, 30_000);

  it("RF-NUC-127: 409 si Gastos no está activo o el hogar está archivado, 422 sin exactamente uno de `costIds` y `subject`", async () => {
    const home = await newHome();
    const cost = await recordCost(await home.ctx(), input(home, { createExpense: false }), t);
    await expect(linkCosts(await home.ctx(), {})).rejects.toBeInstanceOf(ValidationError);
    await expect(linkCosts(await home.ctx(), { costIds: [cost.id], subject: home.vehicle })).rejects.toBeInstanceOf(ValidationError);
    const refusal = new PolicyError("HOUSEHOLD_NOT_WRITABLE", "saldando");
    fake.fail = () => refusal;
    await expect(linkCosts(await home.ctx(), { costIds: [cost.id] })).rejects.toBe(refusal);
    await setExpenses(home, false);
    await expect(linkCosts(await home.ctx(), { costIds: [cost.id] })).rejects.toMatchObject({ code: "COST_PROVIDER_INACTIVE", status: 409 });
    await setStatus(home, "ARCHIVED");
    await expect(linkCosts(await home.ctx(), { costIds: [cost.id] })).rejects.toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE" });
  });

  it("RF-NUC-127 (HTTP): las dos rutas responden por la API con su contrato y sus errores", async () => {
    const app = createApp(deps);
    const call = async (method: string, url: string, body?: unknown, cookie?: string) => {
      const response = await app.request(url, {
        method,
        headers: { origin: ORIGIN, "x-forwarded-for": "198.51.100.7", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, json: (await response.json()) as Record<string, unknown>, cookie: response.headers.getSetCookie().find((value) => value.startsWith("__Secure-fogarr_session="))?.split(";")[0] ?? "" };
    };
    // El asistente exige una instalación vacía de usuarios: aquí basta una cuenta con contraseña.
    const home = await newHome();
    const email = `${home.userId}@fogarr.test`;
    const { createAuthService } = await import("@/core/auth");
    const { toAuthEnv } = await import("@/core/config");
    const auth = createAuthService(toAuthEnv(loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789" })), { provisionSso: async () => { throw new Error("sin SSO en esta prueba"); } });
    await integrationDb().updateTable("core_user").set({ email }).where("id", "=", home.userId).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: home.userId, accountId: home.userId, providerId: "credential", password: await auth.hashPassword(PASSWORD) }).execute();
    const { cookie } = await call("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });

    const cost = await recordCost(await home.ctx(), input(home, { createExpense: false }), t);
    const base = `/api/v1/households/${home.householdId}/costs`;
    const listUrl = `${base}?subjectModule=vehicles&subjectType=vehicle&subjectId=${home.vehicle.entityId}`;
    expect(await call("POST", `${base}/link`, { costIds: [cost.id] }, cookie)).toMatchObject({ status: 200, json: { linked: [cost.id], failed: [], remaining: 0 } });
    expect(await call("GET", listUrl, undefined, cookie)).toMatchObject({ status: 200, json: { items: [{ id: cost.id, status: "LINKED" }], nextCursor: null, summary: { count: 1, totalCents: 5000, linkableCount: 0 } } });
    expect((await call("GET", listUrl)).status).toBe(401);
    await setExpenses(home, false);
    expect(await call("POST", `${base}/link`, { subject: home.vehicle }, cookie)).toMatchObject({ status: 409, json: { code: "COST_PROVIDER_INACTIVE", message: "Gastos no está activo en este hogar" } });
  });
});
