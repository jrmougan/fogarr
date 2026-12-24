import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { addMonths, monthDates, monthOf } from "@fogarr/module-expenses/domain/budgets";
import type { BudgetList, Expense, ImportResult } from "@fogarr/module-expenses/domain/types";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { alertBudgets, sweepBudgetAlerts } from "@/modules/expenses/server/budget-alerts.service";
import { materializeRecurring } from "@/modules/expenses/server/recurring.job";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Presupuestos por miembro y sus avisos (docs/spec/02-gastos.md, RF-GAS-50) contra PostgreSQL REAL: las
// escrituras van por la API y cada entrega del bus la ejecuta aquí mismo el trabajo de verdad.

const TYPE = "expenses.budget.thresholdReached";
const TZ = "Europe/Madrid";
const FOOD = "sys_food";

describe.skipIf(!integrationDatabaseAvailable())("gastos: presupuestos por miembro y avisos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const mcp = createMcpHarness(() => app);
  const db = () => integrationDb();
  const today = () => todayIn(TZ, new Date());
  const month = () => monthOf(today());

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_budget_alerts");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: "https://fogarr.test",
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_SMTP_URL: "smtp://127.0.0.1:9",
        FOGARR_MAIL_FROM: "fogarr@fogarr.test",
      }),
    );
    app = createApp(deps);
    await seedExpenses({ db: db() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function api<T = Record<string, unknown>>(who: McpPerson, method: string, url: string, body?: unknown, householdId = who.householdId): Promise<T> {
    const response = await app.request(`/api/v1/households/${householdId}${url}`, {
      method,
      headers: { authorization: `Bearer ${who.key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    expect(response.status, `${method} ${url}: ${text}`).toBeLessThan(300);
    return JSON.parse(text) as T;
  }

  interface Home {
    id: string;
    ana: McpPerson;
    bea: McpPerson;
  }
  /** Ana (`OWNER`) y Bea. */
  async function home(modules: readonly string[] = ["expenses"]): Promise<Home> {
    const ana = await mcp.household({ modules });
    return { id: ana.householdId, ana, bea: await mcp.join(ana.householdId, "MEMBER", "Bea") };
  }
  /** Un miembro sin cuenta. */
  async function kid(h: Home, displayName = "Nico"): Promise<string> {
    const id = createId();
    await db().insertInto("core_member").values({ id, householdId: h.id, userId: null, displayName, role: "LIMITED", joinedAt: new Date(Date.UTC(2031, 0, 1)) }).execute();
    return id;
  }
  const limit = (h: Home, amountCents: number, categoryId = FOOD) => api(h.ana, "PUT", `/expenses/budgets/${categoryId}`, { amountCents });
  const spend = (h: Home, amountCents: number, body: Record<string, unknown> = {}, who = h.ana) =>
    api<Expense>(who, "POST", "/expenses/expenses", { description: "Compra", amountCents, categoryId: FOOD, ...body });
  const category = async (h: Home, name: string) => String((await api(h.ana, "POST", "/expenses/categories", { name, emoji: "🎁", icon: "Gift", hex: "#f87171" }))["id"]);

  const pending = (h: { id: string }) => db().selectFrom("core_event_outbox").selectAll().where("householdId", "=", h.id).where("consumer", "=", "expenses").orderBy("createdAt").orderBy("id").execute();
  type Delivery = Awaited<ReturnType<typeof pending>>[number];
  async function deliver(row: Delivery, now = new Date()): Promise<void> {
    const job = deps.jobs.jobs.find((candidate) => candidate.name === `event.${row.event}.expenses`);
    if (!job) throw new Error(`no existe el trabajo de ${row.event}`);
    const data = { deliveryId: row.id, householdId: row.householdId, event: row.event, payload: row.payload, actorKind: row.actorKind, actorMemberId: row.actorMemberId, occurredAt: row.occurredAt.toISOString() };
    await (await job.handler())(data, { id: createId(), attempt: 1, signal: new AbortController().signal, now });
  }
  /** Entrega lo pendiente del hogar, como el bus, y dice qué eventos eran. */
  async function run(h: { id: string }): Promise<string[]> {
    const rows = await pending(h);
    for (const row of rows) {
      await deliver(row);
      await db().deleteFrom("core_event_outbox").where("id", "=", row.id).execute();
    }
    return rows.map((row) => row.event);
  }
  const saved = (h: { id: string }) =>
    db().selectFrom("core_notification").select(["recipientMemberId", "params", "refType", "emailStatus", "pushStatus"]).where("householdId", "=", h.id).where("type", "=", TYPE).orderBy("createdAt").orderBy("dedupeKey").execute();
  /** Porcentajes avisados a una persona, en orden. */
  const alerts = async (h: Home, who = h.ana) => (await saved(h)).filter((row) => row.recipientMemberId === who.memberId).map((row) => (row.params as { percent: number }).percent);
  const jobRun = (now = new Date()) => ({ id: createId(), attempt: 1, signal: new AbortController().signal, now });

  describe("consumo por miembro", () => {
    const list = (h: Home, query = "") => api<BudgetList>(h.ana, "GET", `/expenses/budgets${query}`);

    it("RF-GAS-50 CA1: la parte de cada miembro, en orden canónico y sin quien no tiene, suma lo gastado; solo cuenta esa categoría y ese mes", async () => {
      const h = await home();
      const nico = await kid(h);
      await limit(h, 100_000);
      await limit(h, 5_000, "sys_transport");
      const all = [h.ana.memberId, h.bea.memberId, nico].map((memberId) => ({ memberId }));
      await spend(h, 1_000, { split: { strategy: "EQUAL", participants: all } });
      await spend(h, 2_001, { split: { strategy: "EQUAL", participants: all.slice(1) } });
      await spend(h, 9_999, { categoryId: "sys_entertainment" });
      await spend(h, 700, { date: monthDates(addMonths(month(), -1)).to, split: { strategy: "EXCLUSIVE", participants: [{ memberId: h.bea.memberId }] } });

      const item = (await list(h)).items.find((candidate) => candidate.budget.categoryId === FOOD);
      expect(item?.spentCents).toBe(3_001);
      expect(item?.members?.map((row) => row.memberId)).toEqual([h.ana.memberId, h.bea.memberId, nico]);
      expect(item?.members?.reduce((sum, row) => sum + row.shareCents, 0)).toBe(3_001);
      const stored = await db().selectFrom("expenses_split").innerJoin("expenses_expense", "expenses_expense.id", "expenses_split.expenseId").select(["memberId", "expenses_split.amountCents"]).where("expenses_split.householdId", "=", h.id).where("categoryId", "=", FOOD).where("date", ">=", monthDates(month()).from).execute();
      for (const { memberId, shareCents } of item?.members ?? []) expect(shareCents).toBe(stored.filter((row) => row.memberId === memberId).reduce((sum, row) => sum + row.amountCents, 0));
      expect((await list(h)).items.find((candidate) => candidate.budget.categoryId === "sys_transport")).toMatchObject({ spentCents: 0, members: [] });
    });

    it("RF-GAS-50 CA1: la parte de un menor con tutores es suya, y quien ya salió sigue contando", async () => {
      const h = await home();
      const nico = await kid(h);
      await api(h.ana, "PUT", `/expenses/member-profiles/${nico}/guardians`, { guardianMemberIds: [h.ana.memberId] });
      await limit(h, 100_000);
      await spend(h, 900, { split: { strategy: "EXCLUSIVE", participants: [{ memberId: nico }] } }, h.bea);
      await spend(h, 400, { split: { strategy: "EXCLUSIVE", participants: [{ memberId: h.bea.memberId }] } });
      await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", h.bea.memberId).execute();
      expect((await list(h)).items[0]?.members).toEqual([
        { memberId: h.bea.memberId, shareCents: 400 },
        { memberId: nico, shareCents: 900 },
      ]);
    });
  });

  describe("avisos al 80 % y al 100 %", () => {
    it("RF-GAS-50 CA2, RF-GAS-60 CA2: avisa al llegar justo al 80 % y otra vez al 100 %, también a quien apuntó el gasto, por los canales del núcleo", async () => {
      const h = await home();
      // Ana tiene un móvil emparejado y Bea ha pedido el correo de Gastos.
      await db()
        .insertInto("core_device")
        .values({ id: createId(), userId: h.ana.userId, name: "Móvil", platform: "IOS", appVersion: "1.0.0", apiRevision: 18, accessTokenHash: createId(), accessTokenExpiresAt: new Date(Date.now() + 3_600_000), refreshTokenHash: createId(), pushProvider: "EXPO", pushToken: "ExponentPushToken[presupuesto-de-prueba]" })
        .execute();
      await db().insertInto("core_notification_preference").values({ id: createId(), householdId: h.id, userId: h.bea.userId, scope: "expenses", channel: "EMAIL", enabled: true }).execute();
      await limit(h, 10_000);
      await spend(h, 7_999);
      await run(h);
      expect(await saved(h)).toEqual([]);
      await spend(h, 1);
      await run(h);
      expect(await alerts(h)).toEqual([80]);
      expect(await alerts(h, h.bea)).toEqual([80]);
      await spend(h, 500);
      await run(h);
      expect(await alerts(h)).toEqual([80]);
      await spend(h, 1_500, {}, h.bea);
      await run(h);
      expect(await alerts(h)).toEqual([80, 100]);
      await spend(h, 5_000);
      await run(h);
      expect(await alerts(h)).toEqual([80, 100]);

      for (const row of await saved(h)) {
        const mine = row.recipientMemberId === h.ana.memberId;
        expect(row).toMatchObject({ refType: "budget", pushStatus: mine ? "PENDING" : "SKIPPED", emailStatus: mine ? "SKIPPED" : "PENDING" });
      }
      const inbox = await api<{ items: Array<{ type: string; title: string; body: string; path: string | null }> }>(h.bea, "GET", "/notifications");
      const texts = inbox.items.filter((item) => item.type === TYPE).map((item) => ({ ...item, body: item.body.replace(/\s/g, " "), title: item.title.replace(/\s/g, " ") }));
      const name = (await api<{ items: Array<{ id: string; name: string }> }>(h.ana, "GET", "/expenses/categories")).items.find((item) => item.id === FOOD)?.name;
      const monthName = new Intl.DateTimeFormat("es", { month: "long", timeZone: "Europe/Madrid" }).format(new Date());
      expect(texts).toMatchObject([
        { title: "Presupuesto al 100 %", body: `${name}: 100,00 € de 100,00 € en ${monthName}`, path: `/h/${h.id}/expenses/budgets` },
        { title: "Presupuesto al 80 %", body: `${name}: 80,00 € de 100,00 € en ${monthName}`, path: `/h/${h.id}/expenses/budgets` },
      ]);
    });

    it("RF-GAS-50 CA2: un gasto que salta del 50 % al 120 % da un solo aviso, el del 100 %, y el del 80 % no llega después", async () => {
      const h = await home();
      await limit(h, 10_000);
      await spend(h, 5_000);
      const { id } = await spend(h, 7_000);
      await run(h);
      expect(await alerts(h)).toEqual([100]);
      await api(h.ana, "PATCH", `/expenses/expenses/${id}`, { amountCents: 3_500 });
      expect(await run(h)).toEqual(["expenses.expense.updated"]);
      expect(await alerts(h)).toEqual([100]);
    });

    it("RF-GAS-50 CA2: borrar el gasto y volver a pasarse no avisa otra vez, ni aunque se borre el aviso", async () => {
      const h = await home();
      await limit(h, 10_000);
      const { id } = await spend(h, 10_000);
      await run(h);
      await api(h.ana, "DELETE", `/expenses/expenses/${id}`);
      await db().deleteFrom("core_notification").where("householdId", "=", h.id).execute();
      await spend(h, 12_000);
      await run(h);
      expect(await saved(h)).toEqual([]);
    });

    it("RF-GAS-50 CA2: un gasto de otro mes no avisa; editarlo para que caiga en éste, sí; y el mes siguiente se vuelve a avisar", async () => {
      const h = await home();
      await limit(h, 10_000);
      const { id } = await spend(h, 20_000, { date: monthDates(addMonths(month(), -1)).to });
      await run(h);
      expect(await saved(h)).toEqual([]);
      await api(h.ana, "PATCH", `/expenses/expenses/${id}`, { date: today() });
      await run(h);
      expect(await alerts(h)).toEqual([100]);

      const next = addMonths(month(), 1);
      await db().updateTable("expenses_expense").set({ date: `${next}-02` }).where("id", "=", id).execute();
      expect(await alertBudgets({ householdId: h.id, db: tenantDb(db(), h.id), now: new Date(`${next}-03T12:00:00Z`) })).toBe(1);
      expect(await alerts(h)).toEqual([100, 100]);
    });

    it("RF-GAS-50 CA2: el mes en curso es el de la zona horaria del hogar", async () => {
      const h = await home();
      await limit(h, 10_000);
      await spend(h, 10_000, { date: today() });
      const last = monthDates(month()).to;
      // A las 23:30 UTC del último día, en Madrid ya es el mes siguiente.
      expect(await alertBudgets({ householdId: h.id, db: tenantDb(db(), h.id), now: new Date(`${last}T23:30:00Z`) })).toBe(0);
      await db().updateTable("core_household").set({ timezone: "UTC" }).where("id", "=", h.id).execute();
      expect(await alertBudgets({ householdId: h.id, db: tenantDb(db(), h.id), now: new Date(`${last}T23:30:00Z`) })).toBe(1);
    });

    it("RF-GAS-50 CA2: fijar o bajar el límite también avisa; subirlo o quitarlo, no", async () => {
      const h = await home();
      await spend(h, 8_500);
      await limit(h, 20_000);
      await run(h);
      expect(await saved(h)).toEqual([]);
      await limit(h, 10_000);
      expect(await run(h)).toEqual(["expenses.budget.changed"]);
      expect(await alerts(h)).toEqual([80]);
      await limit(h, 50_000);
      await limit(h, 10_000);
      await api(h.ana, "DELETE", `/expenses/budgets/${FOOD}`);
      await run(h);
      expect(await alerts(h)).toEqual([80]);
    });

    it("RF-GAS-50 CA2: dos entregas a la vez, o la misma repetida, dan un solo aviso", async () => {
      const h = await home();
      await limit(h, 10_000);
      await limit(h, 10_000, "sys_transport");
      await run(h);
      await spend(h, 6_000);
      await spend(h, 6_000);
      await spend(h, 9_000, { categoryId: "sys_transport" });
      const rows = await pending(h);
      expect(rows).toHaveLength(3);
      await Promise.all([...rows, ...rows].map((row) => deliver(row)));
      for (const row of rows) await deliver(row);
      expect((await alerts(h)).sort()).toEqual([100, 80]);
      expect(await db().selectFrom("expenses_budget_alert").select(["categoryId", "percent"]).where("householdId", "=", h.id).orderBy("categoryId").orderBy("percent").execute()).toEqual([
        { categoryId: FOOD, percent: 80 },
        { categoryId: FOOD, percent: 100 },
        { categoryId: "sys_transport", percent: 80 },
      ]);
    });

    it("RF-GAS-50 CA2: avisa lo que entra por otro camino: importación, serie recurrente, coste de otro módulo y borrar una categoría pasando sus gastos", async () => {
      const imported = await home();
      await limit(imported, 10_000);
      await run(imported);
      const rows = [5_000, 5_500].map((amountCents, index) => ({ date: today(), amountCents, description: `Cargo ${index}`, categoryId: FOOD }));
      expect((await api<ImportResult>(imported.ana, "POST", "/expenses/imports", { rows })).created).toBe(2);
      expect(await run(imported)).toEqual(["expenses.import.completed"]);
      expect(await alerts(imported)).toEqual([100]);

      const recurring = await home();
      // El primero, del mes pasado; la siguiente ocurrencia toca hoy.
      const past = monthDates(addMonths(month(), -1)).to;
      await spend(recurring, 9_000, { date: past, recurrence: { unit: "MONTH", every: 1 } });
      await db().updateTable("expenses_recurring_series").set({ nextRunDate: today() }).where("householdId", "=", recurring.id).execute();
      await limit(recurring, 10_000);
      await run(recurring);
      expect(await saved(recurring)).toEqual([]);
      await materializeRecurring(null, jobRun());
      expect(await run(recurring)).toContain("expenses.expense.created");
      expect(await alerts(recurring)).toEqual([80]);

      const garage = await home(["expenses", "vehicles"]);
      const vehicle = await api(garage.ana, "POST", "/vehicles/vehicles", { name: "Coche", type: "CAR", energy: "PETROL" });
      const refuel = await api(garage.ana, "POST", `/vehicles/vehicles/${String(vehicle["id"])}/refuels`, { quantityMilli: 40_000, amountCents: 6_000 });
      const expense = await db().selectFrom("expenses_expense").select("categoryId").where("householdId", "=", garage.id).executeTakeFirstOrThrow();
      await limit(garage, 7_500, expense.categoryId);
      await run(garage);
      expect(await alerts(garage)).toEqual([80]);
      await api(garage.ana, "PATCH", `/vehicles/vehicles/${String(vehicle["id"])}/refuels/${String(refuel["id"])}`, { amountCents: 7_500, quantityMilli: 40_000 });
      expect(await run(garage)).toContain("expenses.expense.updated");
      expect(await alerts(garage)).toEqual([80, 100]);

      const merged = await home();
      const old = await category(merged, "Caprichos");
      await limit(merged, 10_000);
      await spend(merged, 5_000);
      await spend(merged, 6_000, { categoryId: old });
      await run(merged);
      expect(await saved(merged)).toEqual([]);
      await api(merged.ana, "DELETE", `/expenses/categories/${old}`, { reassignTo: FOOD });
      expect(await run(merged)).toEqual(["expenses.category.deleted"]);
      expect(await alerts(merged)).toEqual([100]);
    });

    it("RF-GAS-50 CA2, RF-GAS-08: un gasto personal que pasa a un hogar compartido cuenta en su presupuesto y avisa allí", async () => {
      const h = await home();
      const personal = createId();
      await db().insertInto("core_household").values({ id: personal, name: "Ana", type: "PERSONAL", timezone: TZ, currency: "EUR", locale: "es" }).execute();
      await db().insertInto("core_household_module").values({ householdId: personal, moduleId: "expenses", enabled: true }).execute();
      await db().insertInto("core_member").values({ id: createId(), householdId: personal, userId: h.ana.userId, displayName: "Ana", role: "OWNER" }).execute();
      await limit(h, 10_000);
      await run(h);
      const own = await api<Expense>(h.ana, "POST", "/expenses/expenses", { description: "Compra", amountCents: 9_000, categoryId: FOOD }, personal);
      await api(h.ana, "POST", `/expenses/expenses/${own.id}/share`, { targetHouseholdId: h.id }, personal);
      expect(await run(h)).toEqual(["expenses.expense.created"]);
      await run({ id: personal });
      expect(await alerts(h)).toEqual([80]);
      expect(await saved({ id: personal })).toEqual([]);
    });

    it("RF-GAS-60 CA1, RF-GAS-50 CA2: no recibe nada quien no tiene cuenta, quien no puede ver presupuestos ni quien ya salió", async () => {
      const h = await home();
      await kid(h);
      const others = await Promise.all((["LIMITED", "GUEST", "MEMBER", "MEMBER"] satisfies MemberRole[]).map((role) => mcp.join(h.id, role)));
      const [limited, , denied, gone] = others as [McpPerson, McpPerson, McpPerson, McpPerson];
      await db().insertInto("core_member_module_access").values({ householdId: h.id, memberId: denied.memberId, moduleId: "expenses", access: "NONE" }).execute();
      await db().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", gone.memberId).execute();
      await limit(h, 10_000);
      await spend(h, 10_000);
      await run(h);
      expect((await saved(h)).map((row) => row.recipientMemberId).sort()).toEqual([h.ana.memberId, h.bea.memberId, limited.memberId].sort());
    });

    it("RF-GAS-50 CA2: otro hogar con la misma categoría de sistema ni cuenta ni recibe nada, y la categoría propia va con su nombre", async () => {
      const [h, other] = [await home(), await home()];
      await limit(h, 10_000);
      await limit(other, 10_000);
      await spend(other, 5_000);
      await spend(h, 5_000);
      const own = await category(h, "Regalos");
      await limit(h, 1_000, own);
      await spend(h, 800, { categoryId: own });
      await run(h);
      await run(other);
      expect((await saved(h)).map((row) => row.params)).toMatchObject([{ percent: 80, category: "Regalos" }, { percent: 80, category: "Regalos" }]);
      expect(await saved(other)).toEqual([]);
    });

    it("RF-GAS-50 CA2: en un hogar que no está activo no se avisa; el repaso diario lo hace cuando vuelve, una vez", async () => {
      const h = await home();
      await limit(h, 10_000);
      await spend(h, 9_000);
      for (const status of ["SETTLING", "ARCHIVED"] as const) {
        await mcp.setStatus(h.id, status);
        for (const row of await pending(h)) await deliver(row);
        await sweepBudgetAlerts(null, jobRun());
        expect(await saved(h)).toEqual([]);
        expect(await db().selectFrom("expenses_budget_alert").select("id").where("householdId", "=", h.id).execute()).toEqual([]);
      }
      await mcp.setStatus(h.id, "ACTIVE");
      await sweepBudgetAlerts(null, jobRun());
      await sweepBudgetAlerts(null, jobRun());
      expect(await alerts(h)).toEqual([80]);
    });

    it("RF-GAS-50 CA2: un gasto con fecha de mañana, ya del mes que viene, lo avisa el repaso diario al empezar ese mes", async () => {
      const h = await home();
      await limit(h, 10_000);
      const { id } = await spend(h, 9_000);
      const first = monthDates(addMonths(month(), 1)).from;
      await db().updateTable("expenses_expense").set({ date: first }).where("id", "=", id).execute();
      await run(h);
      expect(await saved(h)).toEqual([]);
      await sweepBudgetAlerts(null, jobRun(new Date(`${first}T08:00:00Z`)));
      expect(await alerts(h)).toEqual([80]);
    });
  });
});
