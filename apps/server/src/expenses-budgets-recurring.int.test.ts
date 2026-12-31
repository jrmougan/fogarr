import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { addMonths, anyOverlap, monthDates, monthOf } from "@fogarr/module-expenses/domain/budgets";
import { occurrenceDate } from "@fogarr/module-expenses/domain/recurring";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import type { HouseholdJobScope } from "@/core/jobs";
import { configurePush, notifyFrom } from "@/core/notifications";
import { holdHouseholdKey, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { budgetLockKey } from "@/modules/expenses/server/locks";
import { materializeRecurring } from "@/modules/expenses/server/recurring.job";
import { materializeHousehold } from "@/modules/expenses/server/recurring.service";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";

// Presupuestos y gastos recurrentes de extremo a extremo contra PostgreSQL REAL
// (docs/spec/02-gastos.md, apartado 3.7, y lo que de 3.1 y 3.6 dependía de ellos): el arranque
// de verdad (`bootstrap` + `createApp`) en memoria, sobre una base de datos recién migrada.
// Cada prueba trabaja en un hogar NUEVO. La materialización se ejecuta de dos formas: hogar a
// hogar (`materializeHousehold`, con el reloj que la prueba quiera) y con el manejador REAL del
// trabajo (`materializeRecurring`), que recorre todos los hogares de la instancia. El
// aislamiento de las rutas nuevas lo recorre además la batería genérica de
// `households.int.test.ts`.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const TZ = "Europe/Madrid";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface User {
  id: string;
  name: string;
  cookie: string;
  get(path: string): Promise<Reply>;
  send(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
}

describe.skipIf(!integrationDatabaseAvailable())("gastos: presupuestos y gastos recurrentes (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-recurring-"));

  async function call(method: string, url: string, body?: unknown, options: { cookie?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN, ...options.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  async function openSession(email: string): Promise<string> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ipCounter += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }

  const userOf = (id: string, name: string, cookie: string): User => ({
    id,
    name,
    cookie,
    get: (url) => call("GET", url, undefined, { cookie }),
    send: (method, url, body = {}, headers = {}) => call(method, url, body, { cookie, headers }),
  });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  /** Mete a alguien en un hogar con un `joinedAt` creciente: el orden canónico de la prueba es el de llegada. */
  let joinTick = 0;
  async function join(householdId: string, displayName: string, role: MemberRole, user?: User): Promise<string> {
    const id = createId();
    joinTick += 1;
    await integrationDb()
      .insertInto("core_member")
      .values({ id, householdId, userId: user?.id ?? null, displayName, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, joinTick)) })
      .execute();
    return id;
  }


  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;
  let berta: User;

  interface Home {
    id: string;
    /** Ana (OWNER), Dani (ADMIN), Carlos (MEMBER), Eva (LIMITED) y Nico, un niño sin cuenta. */
    m: { ana: string; dani: string; carlos: string; eva: string; nico: string };
    E(rest?: string): string;
  }

  /** Un hogar nuevo con sus cinco miembros, en ese orden canónico. */
  async function newHome(name: string): Promise<Home> {
    const reply = await ana.send("POST", "/api/v1/households", { name, type: "HOME" });
    expect(reply.status, reply.text).toBe(201);
    const id = String(reply.json?.["id"]);
    const owner = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", id).executeTakeFirstOrThrow()).id;
    const m = {
      ana: owner,
      dani: await join(id, "Dani", "ADMIN", dani),
      carlos: await join(id, "Carlos", "MEMBER", carlos),
      eva: await join(id, "Eva", "LIMITED", eva),
      nico: await join(id, "Nico", "LIMITED"),
    };
    return { id, m, E: (rest = "") => H(id, `/expenses${rest}`) };
  }

  const today = () => todayIn(TZ, new Date());
  const thisMonth = () => monthOf(today());
  const setStatus = (home: Home, status: "ACTIVE" | "SETTLING" | "ARCHIVED") => integrationDb().updateTable("core_household").set({ status }).where("id", "=", home.id).execute();

  async function expense(home: Home, user: User, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await user.send("POST", home.E("/expenses"), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as Record<string, unknown>;
  }

  interface CategoryView {
    id: string;
    key: string;
    name: string;
    isSystem: boolean;
  }
  async function categoriesOf(home: Home): Promise<CategoryView[]> {
    const reply = await ana.get(home.E("/categories"));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json?.["items"] ?? []) as CategoryView[];
  }
  async function customCategory(home: Home, name: string): Promise<string> {
    const reply = await ana.send("POST", home.E("/categories"), { name, emoji: "🎁", icon: "Gift", hex: "#f87171" });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json?.["id"]);
  }

  interface BudgetsView {
    month: string;
    currentMonth: string;
    items: Array<{ budget: { id: string; categoryId: string; amountCents: number; validFrom: string; validTo: string | null }; spentCents: number; percentage: number; status: string }>;
    unbudgeted: Array<{ categoryId: string; spentCents: number }>;
  }
  async function budgets(home: Home, month?: string, user: User = ana): Promise<BudgetsView> {
    const reply = await user.get(home.E(`/budgets${month ? `?month=${month}` : ""}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as BudgetsView;
  }
  /** `[importe, gastado, porcentaje, estado]` del presupuesto de una categoría en un mes, o `null`. */
  async function budgetOf(home: Home, categoryId: string, month?: string) {
    const item = (await budgets(home, month)).items.find((candidate) => candidate.budget.categoryId === categoryId);
    return item ? [item.budget.amountCents, item.spentCents, item.percentage, item.status] : null;
  }
  const setBudget = (home: Home, user: User, categoryId: string, body: Record<string, unknown>) => user.send("PUT", home.E(`/budgets/${categoryId}`), body);
  const budgetRows = (home: Home) =>
    integrationDb().selectFrom("expenses_budget").select(["categoryId", "amountCents", "validFrom", "validTo"]).where("householdId", "=", home.id).orderBy("categoryId").orderBy("validFrom").execute();

  /** Ninguna regla de una categoría se solapa con otra de la misma categoría. */
  async function assertNoOverlap(home: Home): Promise<void> {
    const rows = await budgetRows(home);
    for (const [index, rule] of rows.entries()) {
      for (const other of rows.slice(index + 1)) {
        if (other.categoryId !== rule.categoryId) continue;
        expect(anyOverlap([rule], [other]), `solape en ${rule.categoryId}: ${JSON.stringify([rule, other])}`).toBe(false);
      }
    }
  }


  interface SeriesView {
    id: string;
    description: string;
    amountCents: number;
    categoryId: string;
    paidByMemberId: string;
    splitStrategy: string;
    allParticipants: boolean;
    splits: Array<{ memberId: string; amountCents: number | null; inputValue: number | null }>;
    unit: string;
    every: number;
    anchorDay: number | null;
    startDate: string;
    nextRunDate: string;
    status: string;
    failureCode: string | null;
    createdByMemberId: string | null;
  }
  async function seriesList(home: Home, user: User = ana): Promise<SeriesView[]> {
    const reply = await user.get(home.E("/recurring"));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json?.["items"] ?? []) as SeriesView[];
  }
  async function seriesOf(home: Home, id: unknown): Promise<SeriesView> {
    const reply = await ana.get(home.E(`/recurring/${String(id)}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as SeriesView;
  }

  /** Lo que el trabajo recibe de un hogar (`forEachHousehold`), construido a mano para ESE hogar. */
  async function scopeOf(home: Home, now: Date): Promise<HouseholdJobScope> {
    const household = await integrationDb().selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).where("id", "=", home.id).executeTakeFirstOrThrow();
    return { householdId: home.id, household, db: tenantDb(integrationDb(), home.id), actor: { kind: "system", memberId: null }, now };
  }
  /** Materializa las series de UN hogar, como hace el trabajo en cada vuelta. */
  const materialize = async (home: Home, now: Date = new Date()) => materializeHousehold(await scopeOf(home, now));
  /** El trabajo REAL (`expenses.recurring.materialize`), sobre todos los hogares de la instancia. */
  const runJob = (now: Date = new Date()) => materializeRecurring(null, { id: createId(), attempt: 1, signal: new AbortController().signal, now });
  /** Mediodía UTC de una fecha civil: en Europe/Madrid es ese mismo día. */
  const noonOf = (date: string) => new Date(`${date}T12:00:00.000Z`);

  /** Gastos de una serie, por fecha programada. */
  async function occurrences(home: Home, seriesId: unknown) {
    return integrationDb()
      .selectFrom("expenses_expense")
      .select(["id", "description", "amountCents", "currency", "date", "occurrenceDate", "categoryId", "paidByMemberId", "createdByMemberId", "splitStrategy", "notes", "receiptAttachmentId"])
      .where("householdId", "=", home.id)
      .where("seriesId", "=", String(seriesId))
      .orderBy("occurrenceDate")
      .execute();
  }
  const datesOf = async (home: Home, seriesId: unknown) => (await occurrences(home, seriesId)).map((row) => row.occurrenceDate);
  async function partsOf(home: Home, expenseId: string): Promise<Record<string, number>> {
    const rows = await integrationDb().selectFrom("expenses_split").select(["memberId", "amountCents"]).where("householdId", "=", home.id).where("expenseId", "=", expenseId).execute();
    return Object.fromEntries(rows.map((row) => [row.memberId, row.amountCents]));
  }
  /** Avisos «Gasto recurrente sin crear» guardados en un hogar, del más antiguo al más reciente. */
  const failureNotices = (home: Home) =>
    integrationDb()
      .selectFrom("core_notification")
      .select(["recipientMemberId", "refId", "params", "pushStatus", "emailStatus", "dedupeKey"])
      .where("householdId", "=", home.id)
      .where("type", "=", "expenses.recurring.failed")
      .orderBy("createdAt")
      .orderBy("id")
      .execute();
  const comeBack = (memberId: string) => integrationDb().updateTable("core_member").set({ status: "ACTIVE", leftAt: null }).where("id", "=", memberId).execute();
  const leave = (memberId: string) => integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", memberId).execute();

  async function activity(home: Home): Promise<Array<Record<string, unknown>>> {
    const reply = await ana.get(H(home.id, "/activity?limit=100"));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json?.["items"] ?? []) as Array<Record<string, unknown>>;
  }

  /**
   * Invariantes del apartado 4.4 sobre la base de datos del hogar: las partes de cada gasto
   * suman su importe, cada asiento suma cero, todo gasto con más de un implicado tiene
   * exactamente un asiento `expense:<id>` y el saldo de la API coincide con Σ pagado − Σ partes
   * (y suma cero).
   */
  async function assertInvariants(home: Home): Promise<void> {
    const db = integrationDb();
    // `fogarr verify-ledger` regenera el libro desde partes y liquidaciones: debe coincidir con el publicado.
    expect(await verifyHouseholdLedger(db, home.id)).toEqual([]);
    const rows = await db.selectFrom("expenses_expense").select(["id", "amountCents", "paidByMemberId", "date"]).where("householdId", "=", home.id).execute();
    const splits = await db.selectFrom("expenses_split").select(["expenseId", "memberId", "amountCents"]).where("householdId", "=", home.id).execute();
    const transactions = await db.selectFrom("expenses_ledger_transaction").select(["id", "dedupeKey", "expenseId", "amountCents", "postedDate"]).where("householdId", "=", home.id).execute();
    const entries = await db.selectFrom("expenses_ledger_entry").select(["transactionId", "amountCents"]).where("householdId", "=", home.id).execute();
    const expected = new Map<string, number>();
    const add = (memberId: string, cents: number) => expected.set(memberId, (expected.get(memberId) ?? 0) + cents);
    for (const row of rows) {
      const own = splits.filter((split) => split.expenseId === row.id);
      expect(own.reduce((sum, split) => sum + split.amountCents, 0), `partes de ${row.id}`).toBe(row.amountCents);
      const posted = transactions.filter((transaction) => transaction.expenseId === row.id);
      const shared = own.some((split) => split.memberId !== row.paidByMemberId && split.amountCents > 0);
      expect(posted.map((transaction) => transaction.dedupeKey), `asiento de ${row.id}`).toEqual(shared ? [`expense:${row.id}`] : []);
      for (const transaction of posted) {
        expect(transaction.amountCents).toBe(row.amountCents);
        expect(transaction.postedDate).toBe(row.date);
        expect(entries.filter((entry) => entry.transactionId === transaction.id).reduce((sum, entry) => sum + entry.amountCents, 0), `asiento ${transaction.dedupeKey}`).toBe(0);
      }
      add(row.paidByMemberId, row.amountCents);
      for (const split of own) add(split.memberId, -split.amountCents);
    }
    const reply = await ana.get(home.E("/balances"));
    expect(reply.status, reply.text).toBe(200);
    const members = (reply.json?.["members"] ?? []) as Array<{ memberId: string; balanceCents: number }>;
    expect(members.reduce((sum, row) => sum + row.balanceCents, 0), "Σ saldos").toBe(0);
    const fromApi = new Map(members.map((row) => [row.memberId, row.balanceCents]));
    for (const [memberId, cents] of expected) expect(fromApi.get(memberId) ?? 0, `saldo de ${memberId}`).toBe(cents);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_recurring");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });

    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa", timezone: TZ, currency: "EUR", locale: "es" },
    });
    expect(setup.status, setup.text).toBe(201);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    [dani, carlos, eva, berta] = (await Promise.all(["Dani", "Carlos", "Eva", "Berta"].map(createUser))) as [User, User, User, User];
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ 3.7 Presupuestos

  describe("presupuestos", () => {
    it("RF-GAS-48: límite mensual por categoría con lo gastado (importe TOTAL de los gastos del mes, en céntimos), el porcentaje y el semáforo; el resto de categorías va en «Sin presupuesto»; coincide con el resumen del listado", async () => {
      const home = await newHome("Presupuesto");
      const categories = await categoriesOf(home);
      const [food, other] = [categories[0] as CategoryView, categories[1] as CategoryView];
      const month = thisMonth();
      const { from, to } = monthDates(month);

      // Sin presupuestos: todas las categorías están en «Sin presupuesto» (CA4), con lo gastado.
      const empty = await budgets(home);
      expect(empty).toMatchObject({ month, currentMonth: month, items: [], nextCursor: null });
      expect(empty.unbudgeted.map((row) => row.categoryId)).toEqual(categories.map((category) => category.id));

      const set = await setBudget(home, carlos, food.id, { amountCents: 10_000 });
      expect(set.status, set.text).toBe(200);
      expect(set.json).toMatchObject({ categoryId: food.id, amountCents: 10_000, validFrom: `${month}-01`, validTo: null });
      expect(await budgetOf(home, food.id)).toEqual([10_000, 0, 0, "OK"]);

      // CA1: cuenta el importe total del gasto (no la parte de nadie), lo pague quien lo pague.
      await expense(home, ana, { description: "Compra", amountCents: 7_999, categoryId: food.id, date: from });
      expect(await budgetOf(home, food.id)).toEqual([10_000, 7_999, 79, "OK"]);
      await expense(home, dani, { description: "Pan", amountCents: 1, categoryId: food.id, date: today(), split: { strategy: "EXCLUSIVE", participants: [{ memberId: home.m.carlos }] } });
      expect(await budgetOf(home, food.id)).toEqual([10_000, 8_000, 80, "WARNING"]);
      await expense(home, carlos, { description: "Más compra", amountCents: 2_000, categoryId: food.id });
      expect(await budgetOf(home, food.id)).toEqual([10_000, 10_000, 100, "WARNING"]);
      const last = await expense(home, carlos, { description: "Un céntimo de más", amountCents: 1, categoryId: food.id });
      expect(await budgetOf(home, food.id)).toEqual([10_000, 10_001, 100, "OVER"]);

      // Otra categoría y otro mes no cuentan.
      await expense(home, ana, { description: "Otra cosa", amountCents: 5_000, categoryId: other.id });
      await expense(home, ana, { description: "Mes pasado", amountCents: 3_333, categoryId: food.id, date: addToPlainDate(from, { days: -1 }) });
      expect(await budgetOf(home, food.id)).toEqual([10_000, 10_001, 100, "OVER"]);
      const view = await budgets(home);
      expect(view.unbudgeted.find((row) => row.categoryId === other.id)).toEqual({ categoryId: other.id, spentCents: 5_000 });
      expect(view.unbudgeted.some((row) => row.categoryId === food.id)).toBe(false);
      expect(view.unbudgeted.length).toBe(categories.length - 1);

      // Lo gastado es lo que da el resumen del listado con esa categoría y esas fechas.
      const listing = await ana.get(home.E(`/expenses?categoryIds=${food.id}&from=${from}&to=${to}`));
      expect(listing.json?.["summary"]).toMatchObject({ totalCents: 10_001 });

      // Editar y borrar gastos mueve lo gastado.
      expect((await carlos.send("PATCH", home.E(`/expenses/${String(last["id"])}`), { amountCents: 500 })).status).toBe(200);
      expect(await budgetOf(home, food.id)).toEqual([10_000, 10_500, 105, "OVER"]);
      expect((await carlos.send("DELETE", home.E(`/expenses/${String(last["id"])}`))).status).toBe(200);
      expect(await budgetOf(home, food.id)).toEqual([10_000, 10_000, 100, "WARNING"]);
    });

    it("RF-GAS-48 CA2, CA3: un importe que no es un entero de céntimos mayor que cero responde 422; una categoría que no ve el hogar, 404; un mes mal escrito, 422; nada queda escrito", async () => {
      const home = await newHome("Validación de presupuestos");
      const other = await newHome("Otro hogar");
      const [category] = await categoriesOf(home);
      const foreign = await customCategory(other, "Ajena");
      for (const amountCents of [0, -100, 10.5, 100_000_000]) {
        const reply = await setBudget(home, ana, String(category?.id), { amountCents });
        expect(reply.status, String(amountCents)).toBe(422);
        expect(reply.json?.["code"]).toBe("INVALID_AMOUNT");
      }
      expect((await setBudget(home, ana, String(category?.id), { amountCents: "100" })).status).toBe(400);
      for (const categoryId of [foreign, createId()]) {
        expect((await setBudget(home, ana, categoryId, { amountCents: 1000 })).status).toBe(404);
        expect((await ana.send("DELETE", home.E(`/budgets/${categoryId}`))).status).toBe(404);
      }
      for (const fromMonth of ["2026-13", "diciembre", "2026-12-01"]) {
        expect((await setBudget(home, ana, String(category?.id), { amountCents: 1000, fromMonth })).json?.["code"], fromMonth).toBe("INVALID_MONTH");
        expect((await ana.get(home.E(`/budgets?month=${fromMonth}`))).json?.["code"], fromMonth).toBe("INVALID_MONTH");
      }
      // Quitar un presupuesto que no existe: 404.
      expect((await ana.send("DELETE", home.E(`/budgets/${String(category?.id)}`))).status).toBe(404);
      expect(await budgetRows(home)).toEqual([]);
      expect(await budgetRows(other)).toEqual([]);
    });

    it("RF-GAS-49: el presupuesto es una regla persistente: sigue visible los meses siguientes sin hacer nada, cambiar el importe no altera los meses anteriores, se puede consultar cualquier mes pasado y borrar lo cierra desde el mes en curso conservando el histórico", async () => {
      const home = await newHome("Persistente");
      const categories = await categoriesOf(home);
      const [a, b, c] = [String(categories[0]?.id), String(categories[1]?.id), String(categories[2]?.id)];
      const month = thisMonth();
      const before = (months: number) => addMonths(month, -months);

      // CA1: fijado este mes, vale el mes que viene y dentro de un año; no antes.
      expect((await setBudget(home, ana, a, { amountCents: 30_000 })).status).toBe(200);
      expect(await budgetOf(home, a, addMonths(month, 1))).toEqual([30_000, 0, 0, "OK"]);
      expect(await budgetOf(home, a, addMonths(month, 13))).toEqual([30_000, 0, 0, "OK"]);
      expect(await budgetOf(home, a, before(1))).toBeNull();
      // Repetir el mismo importe no escribe nada; cambiarlo en el mismo mes cambia la misma regla.
      expect((await setBudget(home, ana, a, { amountCents: 30_000 })).status).toBe(200);
      expect((await setBudget(home, ana, a, { amountCents: 32_000 })).json).toMatchObject({ amountCents: 32_000, validFrom: `${month}-01`, validTo: null });
      expect(await budgetRows(home)).toEqual([{ categoryId: a, amountCents: 32_000, validFrom: `${month}-01`, validTo: null }]);

      // Un presupuesto que viene de hace tres meses (como si se hubiera fijado entonces).
      for (const categoryId of [b, c]) {
        await integrationDb().insertInto("expenses_budget").values({ id: createId(), householdId: home.id, categoryId, amountCents: 20_000, validFrom: `${before(3)}-01` }).execute();
      }
      await expense(home, ana, { description: "Hace dos meses", amountCents: 19_000, categoryId: b, date: `${before(2)}-15` });
      // CA3: se puede consultar cualquier mes pasado, con lo gastado entonces.
      expect(await budgetOf(home, b, before(2))).toEqual([20_000, 19_000, 95, "WARNING"]);
      expect(await budgetOf(home, b, before(4))).toBeNull();
      expect((await budgets(home, before(2))).currentMonth).toBe(month);

      // CA2: cambiar el importe hoy no altera lo que se muestra para los meses anteriores.
      const changed = await setBudget(home, carlos, b, { amountCents: 45_000 });
      expect(changed.json).toMatchObject({ amountCents: 45_000, validFrom: `${month}-01`, validTo: null });
      expect(await budgetOf(home, b, before(1))).toEqual([20_000, 0, 0, "OK"]);
      expect(await budgetOf(home, b, before(2))).toEqual([20_000, 19_000, 95, "WARNING"]);
      expect(await budgetOf(home, b, month)).toEqual([45_000, 0, 0, "OK"]);
      expect(await budgetOf(home, b, addMonths(month, 5))).toEqual([45_000, 0, 0, "OK"]);
      // No se puede reescribir un mes pasado.
      const past = await setBudget(home, ana, b, { amountCents: 1, fromMonth: before(1) });
      expect(past.status).toBe(422);
      expect(past.json?.["code"]).toBe("INVALID_MONTH");
      // Sí programar un cambio para un mes futuro, sin tocar el actual.
      expect((await setBudget(home, ana, b, { amountCents: 50_000, fromMonth: addMonths(month, 2) })).status).toBe(200);
      expect(await budgetOf(home, b, addMonths(month, 1))).toEqual([45_000, 0, 0, "OK"]);
      expect(await budgetOf(home, b, addMonths(month, 2))).toEqual([50_000, 0, 0, "OK"]);

      // CA4: borrar cierra la regla a partir del mes en curso; los meses anteriores conservan su histórico.
      const removed = await carlos.send("DELETE", home.E(`/budgets/${c}`));
      expect(removed.status, removed.text).toBe(200);
      expect(removed.json).toEqual({ id: c });
      expect(await budgetOf(home, c, month)).toBeNull();
      expect(await budgetOf(home, c, addMonths(month, 3))).toBeNull();
      expect(await budgetOf(home, c, before(1))).toEqual([20_000, 0, 0, "OK"]);
      expect(await budgetOf(home, c, before(3))).toEqual([20_000, 0, 0, "OK"]);
      expect((await budgets(home)).unbudgeted.some((row) => row.categoryId === c)).toBe(true);
      // Con cambios programados: se van también; y el histórico de `b` se queda.
      expect((await ana.send("DELETE", home.E(`/budgets/${b}`))).status).toBe(200);
      expect(await budgetOf(home, b, addMonths(month, 2))).toBeNull();
      expect(await budgetOf(home, b, before(2))).toEqual([20_000, 19_000, 95, "WARNING"]);
      // Quitarlo otra vez: ya no hay nada que quitar.
      expect((await ana.send("DELETE", home.E(`/budgets/${b}`))).status).toBe(404);
      // Y se puede volver a fijar: las reglas de una categoría nunca se solapan.
      expect((await setBudget(home, ana, c, { amountCents: 7_000 })).status).toBe(200);
      const rows = (await budgetRows(home)).filter((row) => row.categoryId === c);
      expect(rows).toEqual([
        { categoryId: c, amountCents: 20_000, validFrom: `${before(3)}-01`, validTo: `${month}-01` },
        { categoryId: c, amountCents: 7_000, validFrom: `${month}-01`, validTo: null },
      ]);
    });

    it("RF-GAS-48, RF-GAS-49 (permisos, pregunta 6): cualquier MEMBER gestiona presupuestos; un LIMITED solo los consulta; las categorías siguen siendo de ADMIN; quien no es del hogar recibe 404; cada cambio queda en la actividad con quien lo hizo", async () => {
      const home = await newHome("Roles de presupuesto");
      const categories = await categoriesOf(home);
      const category = categories[0] as CategoryView;
      const custom = await customCategory(home, "Regalos");

      expect((await setBudget(home, eva, category.id, { amountCents: 1000 })).status).toBe(403);
      expect((await setBudget(home, carlos, category.id, { amountCents: 1000 })).status).toBe(200);
      expect((await setBudget(home, dani, custom, { amountCents: 2500 })).status).toBe(200);
      expect((await setBudget(home, carlos, custom, { amountCents: 3000 })).status).toBe(200);
      expect((await eva.send("DELETE", home.E(`/budgets/${category.id}`))).status).toBe(403);
      expect((await budgets(home, undefined, eva)).items).toHaveLength(2);
      expect((await carlos.send("DELETE", home.E(`/budgets/${category.id}`))).status).toBe(200);
      // Las categorías, solo ADMIN.
      expect((await carlos.send("POST", home.E("/categories"), { name: "De Carlos", emoji: "🎁", icon: "Gift", hex: "#f87171" })).status).toBe(403);
      for (const reply of [await berta.get(home.E("/budgets")), await setBudget(home, berta, category.id, { amountCents: 1 }), await berta.send("DELETE", home.E(`/budgets/${custom}`))]) {
        expect(reply.status).toBe(404);
      }

      const entries = (await activity(home)).filter((item) => item["event"] === "expenses.budget.changed");
      const month = thisMonth();
      expect(entries.map((item) => [item["summary"], (item["actor"] as { memberId: string } | null)?.memberId, item["actorKind"], item["changes"]])).toEqual([
        [`Se quitó el presupuesto de «${category.name}» desde ${month}`, home.m.carlos, "user", { amountCents: { from: 1000, to: null } }],
        [`Se fijó el presupuesto de «Regalos» desde ${month}`, home.m.carlos, "user", { amountCents: { from: 2500, to: 3000 } }],
        [`Se fijó el presupuesto de «Regalos» desde ${month}`, home.m.dani, "user", { amountCents: { from: null, to: 2500 } }],
        [`Se fijó el presupuesto de «${category.name}» desde ${month}`, home.m.carlos, "user", { amountCents: { from: null, to: 1000 } }],
      ]);
    });

    it("RF-GAS-09 (presupuestos y series): con el hogar cerrado para liquidar o archivado, fijar o quitar un presupuesto, crear un gasto recurrente y terminar una serie responden 409 HOUSEHOLD_NOT_WRITABLE; las lecturas siguen valiendo", async () => {
      const home = await newHome("Estados de presupuesto");
      const [category, second] = await categoriesOf(home);
      expect((await setBudget(home, ana, String(category?.id), { amountCents: 1000 })).status).toBe(200);
      const created = await expense(home, ana, { description: "Alquiler", amountCents: 90_000, recurrence: { unit: "MONTH" } });
      const state = async () => JSON.stringify([await budgetRows(home), (await seriesList(home)).map((series) => [series.id, series.status, series.nextRunDate])]);
      const before = await state();
      for (const status of ["SETTLING", "ARCHIVED"] as const) {
        await setStatus(home, status);
        for (const [method, rest, body] of [
          ["PUT", `/budgets/${String(category?.id)}`, { amountCents: 2000 }],
          ["PUT", `/budgets/${String(second?.id)}`, { amountCents: 2000 }],
          ["DELETE", `/budgets/${String(category?.id)}`, {}],
          ["POST", `/recurring/${String(created["seriesId"])}/end`, {}],
          ["POST", "/expenses", { description: "Otro", amountCents: 100, recurrence: { unit: "WEEK" } }],
          ["PATCH", `/expenses/${String(created["id"])}`, { recurrence: null }],
        ] as const) {
          const reply = await ana.send(method, home.E(rest), body);
          expect(reply.status, `${status} ${method} ${rest} → ${reply.text}`).toBe(409);
          expect(reply.json?.["code"], `${status} ${method} ${rest}`).toBe("HOUSEHOLD_NOT_WRITABLE");
        }
        expect((await budgets(home)).items).toHaveLength(1);
        expect(await seriesList(home)).toHaveLength(1);
        expect(await state()).toBe(before);
      }
    });

    it("RF-GAS-46: borrar una categoría reapunta sus gastos, sus series y sus presupuestos a la de destino en una transacción; si el destino ya tiene un presupuesto que solapa, 409 BUDGET_CONFLICT sin cambiar nada (los importes ni se suman ni se pisan)", async () => {
      const home = await newHome("Borrar categoría");
      const month = thisMonth();
      const doomed = await customCategory(home, "Caprichos");
      const target = await customCategory(home, "Ocio");
      const free = await customCategory(home, "Varios");
      const spent = await expense(home, ana, { description: "Cine", amountCents: 1_800, categoryId: doomed });
      const recurring = await expense(home, ana, { description: "Revista", amountCents: 600, categoryId: doomed, recurrence: { unit: "MONTH" } });
      expect((await setBudget(home, ana, doomed, { amountCents: 5_000 })).status).toBe(200);
      expect((await setBudget(home, ana, target, { amountCents: 8_000 })).status).toBe(200);

      // CA2: los dos tienen presupuesto este mes → conflicto, y no cambia nada.
      const snapshot = async () =>
        JSON.stringify([
          await budgetRows(home),
          await integrationDb().selectFrom("expenses_expense").select(["id", "categoryId", "updatedAt"]).where("householdId", "=", home.id).orderBy("id").execute(),
          await integrationDb().selectFrom("expenses_recurring_series").select(["id", "categoryId", "updatedAt"]).where("householdId", "=", home.id).execute(),
          (await categoriesOf(home)).map((category) => category.id),
        ]);
      const before = await snapshot();
      const conflict = await ana.send("DELETE", home.E(`/categories/${doomed}`), { reassignTo: target });
      expect(conflict.status, conflict.text).toBe(409);
      expect(conflict.json?.["code"]).toBe("BUDGET_CONFLICT");
      expect(await snapshot()).toBe(before);
      // También si el del destino empieza más adelante: comparten meses futuros.
      expect((await setBudget(home, ana, free, { amountCents: 100, fromMonth: addMonths(month, 6) })).status).toBe(200);
      const withFuture = await snapshot();
      expect((await ana.send("DELETE", home.E(`/categories/${doomed}`), { reassignTo: free })).json?.["code"]).toBe("BUDGET_CONFLICT");
      expect(await snapshot()).toBe(withFuture);

      // Sin solape (se quita el del destino): gastos, serie y presupuesto pasan al destino.
      expect((await ana.send("DELETE", home.E(`/budgets/${target}`))).status).toBe(200);
      const removed = await ana.send("DELETE", home.E(`/categories/${doomed}`), { reassignTo: target });
      expect(removed.status, removed.text).toBe(200);
      expect((await ana.get(home.E(`/expenses/${String(spent["id"])}`))).json).toMatchObject({ categoryId: target });
      expect(await seriesOf(home, recurring["seriesId"])).toMatchObject({ categoryId: target, status: "ACTIVE" });
      // 600 de la revista + 1800 del cine: el presupuesto reapuntado cuenta los gastos reapuntados.
      expect(await budgetOf(home, target)).toEqual([5_000, 2_400, 48, "OK"]);
      expect((await budgetRows(home)).filter((row) => row.categoryId === doomed)).toEqual([]);
      expect((await categoriesOf(home)).some((category) => category.id === doomed)).toBe(false);
      // Las siguientes ocurrencias de la serie nacen ya en la categoría de destino.
      await materialize(home, noonOf(addToPlainDate(today(), { months: 1 })));
      const created = await occurrences(home, recurring["seriesId"]);
      expect(created).toHaveLength(2);
      expect(created.every((row) => row.categoryId === target)).toBe(true);

      // Un presupuesto del destino YA CERRADO en meses que no coinciden no es conflicto.
      const old = await customCategory(home, "Antigua");
      await integrationDb().insertInto("expenses_budget").values({ id: createId(), householdId: home.id, categoryId: old, amountCents: 900, validFrom: `${addMonths(month, -6)}-01`, validTo: `${addMonths(month, -3)}-01` }).execute();
      const moved = await ana.send("DELETE", home.E(`/categories/${old}`), { reassignTo: target });
      expect(moved.status, moved.text).toBe(200);
      expect(await budgetOf(home, target, addMonths(month, -4))).toEqual([900, 0, 0, "OK"]);
      expect(await budgetOf(home, target, month)).toEqual([5_000, 2_400, 48, "OK"]);
    });
  });

  describe("presupuestos: escrituras simultáneas", () => {
    it("RF-GAS-49 CA6: dos presupuestos fijados a la vez en una categoría sin reglas, desde meses distintos, se aplican de uno en uno (bloqueo por hogar y categoría) y las reglas nunca se solapan", async () => {
      const home = await newHome("Presupuestos simultáneos");
      const category = await customCategory(home, "Simultánea");
      const month = thisMonth();
      // Las dos escrituras esperan a la misma clave; sin ella, ninguna esperaría y las dos
      // insertarían una regla abierta (sin filas que bloquear, `FOR UPDATE` no lo impide).
      const held = await holdHouseholdKey(home.id, budgetLockKey(category));
      const writes = Promise.all([setBudget(home, ana, category, { amountCents: 1_000 }), setBudget(home, carlos, category, { amountCents: 2_000, fromMonth: addMonths(month, 2) })]);
      await waitForLockWaiters(2);
      await held.release();
      for (const reply of await writes) expect(reply.status, reply.text).toBe(200);
      await assertNoOverlap(home);
      expect(await budgetOf(home, category, month)).toEqual([1_000, 0, 0, "OK"]);
      expect(await budgetOf(home, category, addMonths(month, 2))).toEqual([2_000, 0, 0, "OK"]);
      expect((await budgetRows(home)).filter((row) => row.validTo === null)).toHaveLength(1);

      // Y sin fijar el instante: muchas escrituras cruzadas (fijar y quitar) siguen sin solaparse.
      const other = await customCategory(home, "Revuelta");
      const replies = await Promise.all([
        ...[0, 1, 2, 3, 1, 0].map((offset, index) => setBudget(home, index % 2 ? carlos : ana, other, { amountCents: 100 * (index + 1), fromMonth: addMonths(month, offset) })),
        ana.send("DELETE", home.E(`/budgets/${other}`)),
      ]);
      for (const reply of replies) expect([200, 404], reply.text).toContain(reply.status);
      await assertNoOverlap(home);
    });

    it("RF-GAS-46 CA3: borrar una categoría hacia otra mientras alguien fija el presupuesto del destino: o el borrado ve el presupuesto y responde BUDGET_CONFLICT, o el presupuesto ve las reglas ya movidas; nunca quedan dos reglas solapadas en el destino", async () => {
      const home = await newHome("Borrado simultáneo");
      const doomed = await customCategory(home, "Se va");
      const target = await customCategory(home, "Se queda");
      expect((await setBudget(home, ana, doomed, { amountCents: 5_000 })).status).toBe(200);

      const held = await holdHouseholdKey(home.id, budgetLockKey(target));
      const removal = ana.send("DELETE", home.E(`/categories/${doomed}`), { reassignTo: target });
      const budget = setBudget(home, carlos, target, { amountCents: 8_000 });
      await waitForLockWaiters(2);
      await held.release();
      const [removed, set] = [await removal, await budget];
      expect(set.status, set.text).toBe(200);
      if (removed.status === 409) {
        expect(removed.json?.["code"]).toBe("BUDGET_CONFLICT");
        expect((await budgetRows(home)).map((row) => [row.categoryId, row.amountCents]).sort()).toEqual([[doomed, 5_000], [target, 8_000]].sort());
      } else {
        expect(removed.status, removed.text).toBe(200);
        // El presupuesto llegó después: sustituye la regla movida en lugar de añadir otra.
        expect((await budgetRows(home)).map((row) => [row.categoryId, row.amountCents])).toEqual([[target, 8_000]]);
      }
      await assertNoOverlap(home);

      // Fijar el presupuesto de la categoría que se está borrando espera al borrado y responde 404.
      const gone = await customCategory(home, "Desaparece");
      const heldGone = await holdHouseholdKey(home.id, budgetLockKey(gone));
      const goneRemoval = ana.send("DELETE", home.E(`/categories/${gone}`), { reassignTo: target });
      await waitForLockWaiters(1);
      const late = setBudget(home, carlos, gone, { amountCents: 300 });
      await waitForLockWaiters(2);
      await heldGone.release();
      expect((await goneRemoval).status).toBe(200);
      expect((await late).status).toBe(404);
      expect((await budgetRows(home)).some((row) => row.categoryId === gone)).toBe(false);
    });
  });

  // ------------------------------------------------------------------ 3.7 Recurrentes

  describe("gastos recurrentes", () => {
    it("RF-GAS-51: un gasto se marca como recurrente al crearlo; nace una serie con su contenido y su regla, el gasto es su primera ocurrencia y la siguiente queda programada; exige `expenses.recurring.manage`", async () => {
      const home = await newHome("Serie");
      const tag = await ana.send("POST", home.E("/tags"), { name: "Fijos" });
      const start = addToPlainDate(today(), { days: -2 });
      const created = await expense(home, carlos, {
        description: "Internet",
        amountCents: 4_001,
        date: start,
        notes: "Fibra",
        tagIds: [tag.json?.["id"]],
        paidByMemberId: home.m.dani,
        split: { strategy: "SHARES", participants: [{ memberId: home.m.ana, value: 2 }, { memberId: home.m.dani, value: 1 }] },
        recurrence: { unit: "MONTH" },
      });
      expect(created).toMatchObject({ occurrenceDate: start, recurrence: { unit: "MONTH", every: 1, status: "ACTIVE", nextRunDate: addToPlainDate(start, { months: 1 }) } });
      const seriesId = String(created["seriesId"]);
      expect((created["recurrence"] as { seriesId: string }).seriesId).toBe(seriesId);

      const series = await seriesOf(home, seriesId);
      expect(series).toMatchObject({
        description: "Internet",
        amountCents: 4_001,
        currency: "EUR",
        categoryId: created["categoryId"],
        paidByMemberId: home.m.dani,
        splitStrategy: "SHARES",
        allParticipants: false,
        splits: [
          { memberId: home.m.ana, amountCents: 2_667, inputValue: 2 },
          { memberId: home.m.dani, amountCents: 1_334, inputValue: 1 },
        ],
        notes: "Fibra",
        tagIds: [tag.json?.["id"]],
        unit: "MONTH",
        every: 1,
        anchorDay: Number(start.slice(8, 10)),
        startDate: start,
        endDate: null,
        nextRunDate: addToPlainDate(start, { months: 1 }),
        status: "ACTIVE",
        failureCode: null,
        createdByMemberId: home.m.carlos,
      });
      expect((await seriesList(home, eva)).map((item) => item.id)).toEqual([seriesId]);
      // En el listado de gastos va el identificador de la serie, no su resumen.
      const listed = (((await ana.get(home.E("/expenses"))).json?.["items"] ?? []) as Array<Record<string, unknown>>)[0];
      expect(listed).toMatchObject({ seriesId, occurrenceDate: start });
      expect(listed).not.toHaveProperty("recurrence");

      // Semanal y anual, «cada N»: la siguiente fecha sale del ancla.
      const weekly = await expense(home, ana, { description: "Fruta", amountCents: 1_000, date: start, recurrence: { unit: "WEEK", every: 2 } });
      expect(await seriesOf(home, weekly["seriesId"])).toMatchObject({ unit: "WEEK", every: 2, anchorDay: null, nextRunDate: addToPlainDate(start, { weeks: 2 }), allParticipants: true, splits: [] });
      const yearly = await expense(home, ana, { description: "Seguro", amountCents: 30_000, date: start, recurrence: { unit: "YEAR" } });
      expect(await seriesOf(home, yearly["seriesId"])).toMatchObject({ unit: "YEAR", nextRunDate: addToPlainDate(start, { years: 1 }) });

      // Un LIMITED puede registrar gastos, pero no series; una regla mal formada no pasa.
      const denied = await eva.send("POST", home.E("/expenses"), { description: "De Eva", amountCents: 100, recurrence: { unit: "MONTH" } });
      expect(denied.status, denied.text).toBe(403);
      for (const recurrence of [{ unit: "DAY" }, { unit: "MONTH", every: 0 }, { unit: "MONTH", every: 100 }, {}]) {
        expect((await ana.send("POST", home.E("/expenses"), { description: "Mala", amountCents: 100, recurrence })).status, JSON.stringify(recurrence)).toBe(400);
      }
      expect(await seriesList(home)).toHaveLength(3);
      expect((await ana.get(home.E("/expenses"))).json?.["summary"]).toMatchObject({ count: 3 });
      // La serie queda en la actividad, a nombre de quien la creó.
      const entry = (await activity(home)).find((item) => item["event"] === "expenses.recurringSeries.created" && (item["ref"] as { entityId: string }).entityId === seriesId);
      expect(entry).toMatchObject({ summary: "«Internet» pasó a repetirse", actorKind: "user", actor: { memberId: home.m.carlos }, ref: { moduleId: "expenses", entityType: "recurringSeries" } });
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA1, CA4, CA5: el trabajo crea cada ocurrencia atrasada con su fecha programada, copiando descripción, importe, categoría, pagador, reparto, notas y etiquetas (no el ticket); publica su asiento y los saldos cuadran; repetirlo no crea nada", async () => {
      const home = await newHome("Atrasos");
      const tag = await ana.send("POST", home.E("/tags"), { name: "Casa" });
      const category = await customCategory(home, "Alquiler");
      const start = addToPlainDate(today(), { months: -3, days: -4 });
      const first = await expense(home, ana, {
        description: "Alquiler",
        amountCents: 100_000,
        date: start,
        categoryId: category,
        notes: "Transferencia el día que toca",
        tagIds: [tag.json?.["id"]],
        split: { strategy: "PERCENT", participants: [{ memberId: home.m.ana, value: 3_334 }, { memberId: home.m.dani, value: 3_333 }, { memberId: home.m.carlos, value: 3_333 }] },
        recurrence: { unit: "MONTH" },
      });
      const seriesId = String(first["seriesId"]);
      const rule = { unit: "MONTH" as const, every: 1, startDate: start };
      const expected = [0, 1, 2, 3].map((index) => occurrenceDate(rule, index));
      expect(await datesOf(home, seriesId)).toEqual([start]);

      // CA1, CA4: nadie ha abierto fogarr; el trabajo crea las tres atrasadas, cada una con su fecha.
      expect(await materialize(home)).toEqual({ created: 3, failed: 0 });
      expect(await datesOf(home, seriesId)).toEqual(expected);
      expect(await seriesOf(home, seriesId)).toMatchObject({ nextRunDate: occurrenceDate(rule, 4), status: "ACTIVE", failureCode: null });

      // CA5: cada ocurrencia copia el contenido de la serie, al céntimo.
      const rows = await occurrences(home, seriesId);
      for (const row of rows.slice(1)) {
        expect(row).toMatchObject({ description: "Alquiler", amountCents: 100_000, currency: "EUR", date: row.occurrenceDate, categoryId: category, paidByMemberId: home.m.ana, createdByMemberId: home.m.ana, splitStrategy: "PERCENT", notes: "Transferencia el día que toca", receiptAttachmentId: null });
        expect(await partsOf(home, row.id)).toEqual({ [home.m.ana]: 33_340, [home.m.dani]: 33_330, [home.m.carlos]: 33_330 });
        const detail = (await ana.get(home.E(`/expenses/${row.id}`))).json;
        expect(detail).toMatchObject({ seriesId, occurrenceDate: row.occurrenceDate, receiptLineCount: 0, tags: [{ name: "Casa" }], splits: [{ inputValue: 3_334 }, { inputValue: 3_333 }, { inputValue: 3_333 }] });
      }
      // Cuatro alquileres pagados por Ana: Dani y Carlos le deben su tercio de cada uno.
      const balance = (await ana.get(home.E("/balances"))).json?.["members"] as Array<{ memberId: string; balanceCents: number }>;
      expect(Object.fromEntries(balance.filter((row) => row.balanceCents !== 0).map((row) => [row.memberId, row.balanceCents]))).toEqual({ [home.m.ana]: 266_640, [home.m.dani]: -133_320, [home.m.carlos]: -133_320 });
      await assertInvariants(home);

      // Idempotente: otra pasada (y el trabajo real) no crean nada más.
      expect(await materialize(home)).toEqual({ created: 0, failed: 0 });
      await runJob();
      expect(await datesOf(home, seriesId)).toEqual(expected);

      // CA1: al llegar la fecha siguiente, se crea esa y solo esa.
      expect(await materialize(home, noonOf(occurrenceDate(rule, 4)))).toEqual({ created: 1, failed: 0 });
      expect((await datesOf(home, seriesId)).at(-1)).toBe(occurrenceDate(rule, 4));
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA2: una serie anclada al día 31 genera 28 de febrero, 31 de marzo, 30 de abril… sin deriva, y vuelve al 31", async () => {
      const home = await newHome("Fin de mes");
      const first = await expense(home, ana, { description: "Cuota", amountCents: 2_500, date: "2025-01-31", recurrence: { unit: "MONTH" } });
      const seriesId = first["seriesId"];
      expect(await seriesOf(home, seriesId)).toMatchObject({ anchorDay: 31, startDate: "2025-01-31", nextRunDate: "2025-02-28" });
      expect(await materialize(home, noonOf("2025-06-15"))).toEqual({ created: 4, failed: 0 });
      expect(await datesOf(home, seriesId)).toEqual(["2025-01-31", "2025-02-28", "2025-03-31", "2025-04-30", "2025-05-31"]);
      expect(await seriesOf(home, seriesId)).toMatchObject({ nextRunDate: "2025-06-30" });
      // Año bisiesto: la del 29 de febrero de 2024 cae el 28 en 2025 y 2026.
      const leap = await expense(home, ana, { description: "Bisiesto", amountCents: 100, date: "2024-02-29", recurrence: { unit: "YEAR" } });
      expect(await materialize(home, noonOf("2026-03-01"))).toMatchObject({ failed: 0 });
      expect(await datesOf(home, leap["seriesId"])).toEqual(["2024-02-29", "2025-02-28", "2026-02-28"]);
      expect(await seriesOf(home, leap["seriesId"])).toMatchObject({ nextRunDate: "2027-02-28" });
    });

    it("RF-GAS-51 CA3: ejecuciones simultáneas (dos pasadas del mismo hogar y el trabajo real a la vez) no duplican: un solo gasto por serie y fecha programada, y un solo asiento por gasto", async () => {
      const home = await newHome("Concurrencia");
      const start = addToPlainDate(today(), { weeks: -12 });
      const a = await expense(home, ana, { description: "Semanal", amountCents: 1_001, date: start, recurrence: { unit: "WEEK" } });
      const b = await expense(home, dani, { description: "Quincenal", amountCents: 3_000, date: start, split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.dani }, { memberId: home.m.nico }] }, recurrence: { unit: "WEEK", every: 2 } });

      const results = await Promise.all([materialize(home), materialize(home), materialize(home), runJob(), runJob()]);
      const created = results.reduce<number>((sum, result) => sum + (result ? result.created : 0), 0);
      // 12 semanales y 6 quincenales; lo que no creó una pasada lo creó otra (o el trabajo real).
      expect(created).toBeLessThanOrEqual(18);
      const weekly = await datesOf(home, a["seriesId"]);
      const fortnightly = await datesOf(home, b["seriesId"]);
      expect(weekly).toEqual(Array.from({ length: 13 }, (_, index) => addToPlainDate(start, { weeks: index })));
      expect(fortnightly).toEqual(Array.from({ length: 7 }, (_, index) => addToPlainDate(start, { weeks: index * 2 })));
      expect(new Set(weekly).size).toBe(13);
      expect(await seriesOf(home, a["seriesId"])).toMatchObject({ nextRunDate: addToPlainDate(start, { weeks: 13 }), failureCode: null });
      expect(await seriesOf(home, b["seriesId"])).toMatchObject({ nextRunDate: addToPlainDate(start, { weeks: 14 }), failureCode: null });
      await assertInvariants(home);
      // La unicidad está también en la base de datos: un segundo gasto para la misma fecha programada no entra.
      const [existing] = await occurrences(home, a["seriesId"]);
      await expect(
        integrationDb()
          .insertInto("expenses_expense")
          .values({ id: createId(), householdId: home.id, description: "Duplicado", descriptionSearch: "duplicado", amountCents: 1, currency: "EUR", date: start, categoryId: String(existing?.categoryId), paidByMemberId: home.m.ana, splitStrategy: "EQUAL", seriesId: String(a["seriesId"]), occurrenceDate: start })
          .execute(),
      ).rejects.toMatchObject({ code: "23505" });
    });

    it("RF-GAS-51 CA4: tras un parón largo se crean como mucho 60 ocurrencias por serie y ejecución; la siguiente ejecución continúa donde quedó", async () => {
      const home = await newHome("Tope");
      const start = addToPlainDate(today(), { weeks: -100 });
      const first = await expense(home, ana, { description: "Paga", amountCents: 500, date: start, split: { strategy: "EXCLUSIVE", participants: [{ memberId: home.m.nico }] }, recurrence: { unit: "WEEK" } });
      expect(await materialize(home)).toEqual({ created: 60, failed: 0 });
      expect(await seriesOf(home, first["seriesId"])).toMatchObject({ nextRunDate: addToPlainDate(start, { weeks: 61 }) });
      expect(await materialize(home)).toEqual({ created: 40, failed: 0 });
      expect(await materialize(home)).toEqual({ created: 0, failed: 0 });
      const dates = await datesOf(home, first["seriesId"]);
      expect(dates).toHaveLength(101);
      expect(dates.at(-1)).toBe(today());
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA6: con reparto «todos» (sin lista), cada ocurrencia se reparte entre los miembros vigentes ese día; con lista, entre los de la lista, con las mismas partes", async () => {
      const home = await newHome("Todos");
      const start = addToPlainDate(today(), { months: -1 });
      // Sin `split`: el predeterminado del hogar, entre quienes tienen cuenta (Ana, Dani, Carlos y Eva).
      const everyone = await expense(home, ana, { description: "Luz", amountCents: 10_000, date: start, recurrence: { unit: "MONTH" } });
      expect(await partsOf(home, String(everyone["id"]))).toEqual({ [home.m.ana]: 2_500, [home.m.dani]: 2_500, [home.m.carlos]: 2_500, [home.m.eva]: 2_500 });
      expect(await seriesOf(home, everyone["seriesId"])).toMatchObject({ allParticipants: true, splitStrategy: "EQUAL", splits: [] });
      const listed = await expense(home, ana, { description: "Agua", amountCents: 3_000, date: start, split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.dani }] }, recurrence: { unit: "MONTH" } });

      // Cambia el hogar: Eva sale, llega Fran (con cuenta) y a Nico se le incluye en el reparto por defecto.
      await leave(home.m.eva);
      const fran = await join(home.id, "Fran", "MEMBER", berta);
      expect((await ana.send("PUT", home.E(`/member-profiles/${home.m.nico}`), { includeInDefaultSplit: true })).status).toBe(200);

      expect(await materialize(home)).toEqual({ created: 2, failed: 0 });
      const [, second] = await occurrences(home, everyone["seriesId"]);
      expect(await partsOf(home, String(second?.id))).toEqual({ [home.m.ana]: 2_000, [home.m.dani]: 2_000, [home.m.carlos]: 2_000, [home.m.nico]: 2_000, [fran]: 2_000 });
      const [, fixed] = await occurrences(home, listed["seriesId"]);
      expect(await partsOf(home, String(fixed?.id))).toEqual({ [home.m.ana]: 1_500, [home.m.dani]: 1_500 });
      await assertInvariants(home);

      // Por pesos: «todos» usa el peso vigente de cada perfil.
      expect((await ana.send("PUT", home.E("/settings"), { defaultSplitStrategy: "SHARES" })).status).toBe(200);
      const weighted = await expense(home, ana, { description: "Comunidad", amountCents: 6_000, date: start, recurrence: { unit: "MONTH" } });
      expect(await seriesOf(home, weighted["seriesId"])).toMatchObject({ allParticipants: true, splitStrategy: "SHARES" });
      expect((await ana.send("PUT", home.E(`/member-profiles/${home.m.ana}`), { defaultShares: 2 })).status).toBe(200);
      expect(await materialize(home)).toEqual({ created: 1, failed: 0 });
      const [, heavy] = await occurrences(home, weighted["seriesId"]);
      expect(await partsOf(home, String(heavy?.id))).toEqual({ [home.m.ana]: 2_000, [home.m.dani]: 1_000, [home.m.carlos]: 1_000, [home.m.nico]: 1_000, [fran]: 1_000 });
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA7, RF-GAS-09: en un hogar cerrado para liquidar o archivado el trabajo no materializa nada; al volver a ACTIVE recupera lo atrasado", async () => {
      const home = await newHome("Parado");
      const start = addToPlainDate(today(), { weeks: -3 });
      const first = await expense(home, ana, { description: "Limpieza", amountCents: 4_000, date: start, recurrence: { unit: "WEEK" } });
      for (const status of ["SETTLING", "ARCHIVED"] as const) {
        await setStatus(home, status);
        await runJob();
        expect(await materialize(home)).toEqual({ created: 0, failed: 0 });
        expect(await datesOf(home, first["seriesId"]), status).toEqual([start]);
        expect(await seriesOf(home, first["seriesId"])).toMatchObject({ nextRunDate: addToPlainDate(start, { weeks: 1 }), status: "ACTIVE", failureCode: null });
      }
      await setStatus(home, "ACTIVE");
      await runJob();
      expect(await datesOf(home, first["seriesId"])).toEqual([0, 1, 2, 3].map((index) => addToPlainDate(start, { weeks: index })));
      await assertInvariants(home);
    });

    it("RF-GAS-51, RF-NUC-58: con el módulo desactivado en el hogar el trabajo no lo visita y sus rutas responden 404; al reactivarlo recupera lo atrasado", async () => {
      const home = await newHome("Sin módulo");
      const start = addToPlainDate(today(), { weeks: -2 });
      const first = await expense(home, ana, { description: "Gimnasio", amountCents: 3_500, date: start, recurrence: { unit: "WEEK" } });
      const seriesId = String(first["seriesId"]);
      expect((await ana.send("PUT", H(home.id, "/modules/expenses"), { enabled: false })).status).toBe(200);
      await runJob();
      expect(await datesOf(home, seriesId)).toEqual([start]);
      for (const [method, rest, body] of [
        ["GET", "/budgets", undefined],
        ["PUT", `/budgets/${String(first["categoryId"])}`, { amountCents: 100 }],
        ["DELETE", `/budgets/${String(first["categoryId"])}`, {}],
        ["GET", "/recurring", undefined],
        ["GET", `/recurring/${seriesId}`, undefined],
        ["POST", `/recurring/${seriesId}/end`, {}],
      ] as const) {
        const reply = method === "GET" ? await ana.get(home.E(rest)) : await ana.send(method, home.E(rest), body);
        expect(reply.status, `${method} ${rest}`).toBe(404);
      }
      expect((await ana.send("PUT", H(home.id, "/modules/expenses"), { enabled: true })).status).toBe(200);
      await runJob();
      expect(await datesOf(home, seriesId)).toEqual([0, 1, 2].map((index) => addToPlainDate(start, { weeks: index })));
    });

    it("RF-GAS-51 (miembro que salió): si quien paga, o alguien de la lista del reparto, ya no es miembro, la ocurrencia no se crea, la serie queda marcada con el motivo y a la espera sin avanzar, y a nadie se le carga nada; al resolverse, recupera lo atrasado", async () => {
      const home = await newHome("Salidas");
      const start = addToPlainDate(today(), { weeks: -2 });
      const paidByCarlos = await expense(home, ana, { description: "Paga Carlos", amountCents: 2_000, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "WEEK" } });
      const withEva = await expense(home, ana, { description: "Con Eva", amountCents: 900, date: start, split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 300 }, { memberId: home.m.eva, value: 600 }] }, recurrence: { unit: "WEEK" } });
      const healthy = await expense(home, ana, { description: "Sana", amountCents: 700, date: start, split: { strategy: "EXCLUSIVE", participants: [{ memberId: home.m.dani }] }, recurrence: { unit: "WEEK" } });
      await leave(home.m.carlos);
      await leave(home.m.eva);
      const before = (await ana.get(home.E("/balances"))).json;

      // Dos pasadas: el fallo no se duplica ni cambia de fecha, y las series sanas siguen su curso.
      expect(await materialize(home)).toEqual({ created: 2, failed: 2 });
      const failedAt = (await integrationDb().selectFrom("expenses_recurring_series").select("failedAt").where("id", "=", String(paidByCarlos["seriesId"])).executeTakeFirstOrThrow()).failedAt;
      expect(await materialize(home, new Date(Date.now() + 60_000))).toEqual({ created: 0, failed: 2 });
      expect((await integrationDb().selectFrom("expenses_recurring_series").select("failedAt").where("id", "=", String(paidByCarlos["seriesId"])).executeTakeFirstOrThrow()).failedAt).toEqual(failedAt);
      expect(await seriesOf(home, paidByCarlos["seriesId"])).toMatchObject({ status: "ACTIVE", failureCode: "PAYER_LEFT", nextRunDate: addToPlainDate(start, { weeks: 1 }) });
      expect(await seriesOf(home, withEva["seriesId"])).toMatchObject({ status: "ACTIVE", failureCode: "PARTICIPANT_LEFT", nextRunDate: addToPlainDate(start, { weeks: 1 }) });
      expect(await seriesOf(home, healthy["seriesId"])).toMatchObject({ failureCode: null, nextRunDate: addToPlainDate(start, { weeks: 3 }) });
      expect(await datesOf(home, paidByCarlos["seriesId"])).toEqual([start]);
      expect(await datesOf(home, withEva["seriesId"])).toEqual([start]);
      // Los saldos de quienes salieron no se han movido.
      const after = ((await ana.get(home.E("/balances"))).json?.["members"] ?? []) as Array<{ memberId: string; balanceCents: number }>;
      for (const memberId of [home.m.carlos, home.m.eva]) {
        expect(after.find((row) => row.memberId === memberId)?.balanceCents).toBe(((before?.["members"] ?? []) as typeof after).find((row) => row.memberId === memberId)?.balanceCents);
      }
      await assertInvariants(home);

      // Carlos vuelve: su serie recupera lo atrasado y se limpia el motivo. La de Eva sigue a la espera.
      await integrationDb().updateTable("core_member").set({ status: "ACTIVE", leftAt: null }).where("id", "=", home.m.carlos).execute();
      expect(await materialize(home)).toEqual({ created: 2, failed: 1 });
      expect(await seriesOf(home, paidByCarlos["seriesId"])).toMatchObject({ failureCode: null, nextRunDate: addToPlainDate(start, { weeks: 3 }) });
      expect(await datesOf(home, paidByCarlos["seriesId"])).toHaveLength(3);
      // Lo único que se puede hacer con la otra es terminarla: deja de intentarse.
      expect((await ana.send("POST", home.E(`/recurring/${String(withEva["seriesId"])}/end`))).json).toMatchObject({ status: "ENDED", failureCode: null });
      expect(await materialize(home)).toEqual({ created: 0, failed: 0 });
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA13, RF-GAS-60 CA4: una serie cuyo pagador salió deja, tras tres ejecuciones, UN aviso por OWNER y ADMIN con cuenta y ninguno a los demás ni al hogar vecino; la bandeja lo sirve con su texto y su destino", async () => {
      const home = await newHome("Aviso");
      const neighbour = await newHome("Aviso vecino");
      // Quien salió era administrador: ya no recibe nada.
      await integrationDb().updateTable("core_member").set({ role: "ADMIN" }).where("id", "=", home.m.carlos).execute();
      const start = addToPlainDate(today(), { weeks: -2 });
      const stuck = await expense(home, ana, { description: "Alquiler", amountCents: 2_000, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "WEEK" } });
      await expense(neighbour, ana, { description: "Sana", amountCents: 700, date: start, recurrence: { unit: "WEEK" } });
      await leave(home.m.carlos);

      const now = Date.now();
      for (const hours of [0, 1, 2]) expect(await materialize(home, new Date(now + hours * 3_600_000))).toEqual({ created: 0, failed: 1 });
      await runJob();

      const notices = await failureNotices(home);
      expect(notices.map((notice) => notice.recipientMemberId).sort()).toEqual([home.m.ana, home.m.dani].sort());
      const { failedAt } = await integrationDb().selectFrom("expenses_recurring_series").select("failedAt").where("id", "=", String(stuck["seriesId"])).executeTakeFirstOrThrow();
      for (const notice of notices) {
        expect(notice).toMatchObject({ refId: stuck["seriesId"], params: { description: "Alquiler" }, dedupeKey: `expenses.recurring:${String(stuck["seriesId"])}:failed:${failedAt?.toISOString()}` });
      }
      expect(await failureNotices(neighbour)).toEqual([]);

      // Sin el aviso del gasto del que nació la serie, que apuntó Ana.
      const besidesExpenses = (reply: { json: unknown }) => (reply.json as { items: Array<{ type: string }> }).items.filter((item) => item.type !== "expenses.expense.created");
      for (const user of [ana, dani]) {
        const inbox = await user.get(H(home.id, "/notifications"));
        expect(inbox.status, inbox.text).toBe(200);
        expect(besidesExpenses(inbox)).toEqual([
          expect.objectContaining({
            type: "expenses.recurring.failed",
            title: "Gasto recurrente sin crear",
            body: "No se pudo crear «Alquiler». Revisa quién lo paga y entre quiénes se reparte",
            path: `/h/${home.id}/expenses/recurring`,
          }),
        ]);
      }
      expect(besidesExpenses(await eva.get(H(home.id, "/notifications")))).toEqual([]);
    });

    it("RF-GAS-51 CA13, RF-GAS-60 CA4: hay un aviso nuevo si cambia el motivo y si la serie vuelve a fallar tras crear una ocurrencia, también cuando la crea y falla por lo mismo en la misma pasada", async () => {
      const home = await newHome("Aviso nuevo");
      const start = addToPlainDate(today(), { weeks: -3 });
      const { seriesId } = await expense(home, ana, {
        description: "Luz",
        amountCents: 900,
        date: start,
        paidByMemberId: home.m.carlos,
        split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 300 }, { memberId: home.m.eva, value: 600 }] },
        recurrence: { unit: "WEEK" },
      });
      let clock = Date.now();
      const pass = () => materialize(home, new Date((clock += 3_600_000)));
      // Dos destinatarios (Ana y Dani): cada fallo nuevo suma dos filas.
      const count = async () => (await failureNotices(home)).length;

      await leave(home.m.carlos);
      await leave(home.m.eva);
      await pass();
      expect(await seriesOf(home, seriesId)).toMatchObject({ failureCode: "PAYER_LEFT" });
      expect(await count()).toBe(2);

      // Cambia el motivo: vuelve quien paga, falta quien participa.
      await comeBack(home.m.carlos);
      await pass();
      await pass();
      expect(await seriesOf(home, seriesId)).toMatchObject({ failureCode: "PARTICIPANT_LEFT" });
      expect(await count()).toBe(4);

      // Se resuelve, pero Eva vuelve a salir en cuanto se crea la primera atrasada: la misma
      // pasada que limpia la marca falla en la siguiente fecha por el MISMO motivo.
      await comeBack(home.m.eva);
      const scope = await scopeOf(home, new Date((clock += 3_600_000)));
      const leavesAfterEachOccurrence: typeof scope.db = {
        ...scope.db,
        transaction: async (fn) => {
          const outcome = await scope.db.transaction(fn);
          await leave(home.m.eva);
          return outcome;
        },
      };
      expect(await materializeHousehold({ ...scope, db: leavesAfterEachOccurrence })).toEqual({ created: 1, failed: 1 });
      expect(await seriesOf(home, seriesId)).toMatchObject({ failureCode: "PARTICIPANT_LEFT", nextRunDate: addToPlainDate(start, { weeks: 2 }) });
      expect(await count()).toBe(6);
      await pass();
      expect(await count()).toBe(6);

      // Y en pasadas distintas: recupera lo atrasado sin avisar y, al volver a fallar, avisa.
      await comeBack(home.m.eva);
      expect(await pass()).toEqual({ created: 2, failed: 0 });
      expect(await count()).toBe(6);
      await leave(home.m.eva);
      clock += 7 * 24 * 3_600_000;
      expect(await pass()).toEqual({ created: 0, failed: 1 });
      expect(await count()).toBe(8);
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA13 (descripción larga): con una descripción de 200 emojis el aviso la lleva recortada y las demás series del hogar siguen su curso", async () => {
      const home = await newHome("Aviso largo");
      const start = addToPlainDate(today(), { weeks: -1 });
      const long = await expense(home, ana, { description: "🏠".repeat(200), amountCents: 900, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "WEEK" } });
      await expense(home, ana, { description: "Sana", amountCents: 700, date: start, recurrence: { unit: "WEEK" } });
      await leave(home.m.carlos);
      expect(await materialize(home)).toEqual({ created: 1, failed: 1 });
      expect(await seriesOf(home, long["seriesId"])).toMatchObject({ failureCode: "PAYER_LEFT" });
      const notices = await failureNotices(home);
      expect(notices).toHaveLength(2);
      expect(notices[0]?.params).toEqual({ description: "🏠".repeat(100) });
    });

    it("RF-GAS-51 CA13 y CA3: dos materializaciones simultáneas que fallan a la vez dejan un solo aviso por destinatario", async () => {
      const home = await newHome("Aviso simultáneo");
      const start = addToPlainDate(today(), { weeks: -1 });
      const { seriesId } = await expense(home, ana, { description: "Agua", amountCents: 900, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "WEEK" } });
      await leave(home.m.carlos);

      // Las dos leen la serie sin marcar y esperan por su fila: solo entonces se sueltan. Con
      // relojes distintos, la clave del aviso no tapa una marca repetida.
      const now = Date.now();
      const passes = await integrationDb()
        .transaction()
        .execute(async (trx) => {
          await trx.selectFrom("expenses_recurring_series").select("id").where("id", "=", String(seriesId)).forUpdate().execute();
          const running = [materialize(home, new Date(now)), materialize(home, new Date(now + 1_000))];
          await waitForLockWaiters(2);
          return { running };
        });
      expect(await Promise.all(passes.running)).toEqual([{ created: 0, failed: 1 }, { created: 0, failed: 1 }]);
      expect((await failureNotices(home)).map((notice) => notice.recipientMemberId).sort()).toEqual([home.m.ana, home.m.dani].sort());
    });

    it("RF-GAS-51 CA13, RF-GAS-60 CA4 (al actualizar): una serie que ya estaba marcada y nunca avisó avisa UNA vez, conserva desde cuándo falla y no repite con más pasadas, simultáneas o no, ni al borrarse el aviso; si se recupera y vuelve a fallar, avisa otra vez", async () => {
      const home = await newHome("Aviso al actualizar");
      const start = addToPlainDate(today(), { weeks: -2 });
      const { seriesId } = await expense(home, ana, { description: "Alquiler", amountCents: 2_000, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "WEEK" } });
      await leave(home.m.carlos);
      // Como la dejó la versión anterior: marcada, sin aviso y sin `failureNotifiedAt` (lo que deja la migración).
      const failedAt = new Date(Date.now() - 120 * 86_400_000);
      await integrationDb().updateTable("expenses_recurring_series").set({ failureCode: "PAYER_LEFT", failedAt }).where("id", "=", String(seriesId)).execute();
      const row = () => integrationDb().selectFrom("expenses_recurring_series").select(["failureCode", "failedAt", "failureNotifiedAt"]).where("id", "=", String(seriesId)).executeTakeFirstOrThrow();
      expect((await row()).failureNotifiedAt).toBeNull();

      let clock = Date.now();
      const tick = () => new Date((clock += 3_600_000));
      const running = await integrationDb()
        .transaction()
        .execute(async (trx) => {
          await trx.selectFrom("expenses_recurring_series").select("id").where("id", "=", String(seriesId)).forUpdate().execute();
          const passes = [materialize(home, tick()), materialize(home, tick())];
          await waitForLockWaiters(2);
          return { passes };
        });
      expect(await Promise.all(running.passes)).toEqual([{ created: 0, failed: 1 }, { created: 0, failed: 1 }]);
      const notices = await failureNotices(home);
      expect(notices.map((notice) => notice.recipientMemberId).sort()).toEqual([home.m.ana, home.m.dani].sort());
      expect(await row()).toMatchObject({ failureCode: "PAYER_LEFT", failedAt });

      await materialize(home, tick());
      expect(await failureNotices(home)).toHaveLength(2);
      // La retención borra el aviso a los 90 días y la serie sigue igual.
      await integrationDb().deleteFrom("core_notification").where("householdId", "=", home.id).where("type", "=", "expenses.recurring.failed").execute();
      await materialize(home, tick());
      expect(await failureNotices(home)).toEqual([]);

      // Se recupera (crea lo atrasado y limpia la marca) y, semanas después, falla por lo mismo.
      await comeBack(home.m.carlos);
      expect((await materialize(home, tick())).failed).toBe(0);
      expect((await row()).failureCode).toBeNull();
      await leave(home.m.carlos);
      clock += 8 * 86_400_000;
      for (const at of [tick(), tick()]) expect((await materialize(home, at)).failed).toBe(1);
      expect(await failureNotices(home)).toHaveLength(2);
    });

    it("RF-GAS-51 CA13, RF-GAS-60 CA4: el aviso es solo de dentro de fogarr: ni push ni correo, aunque el destinatario tenga un dispositivo con avisos; los demás tipos siguen saliendo por push", async () => {
      const home = await newHome("Aviso sin push");
      const start = addToPlainDate(today(), { weeks: -1 });
      await expense(home, ana, { description: "Gas", amountCents: 900, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "WEEK" } });
      await leave(home.m.carlos);
      const deviceId = createId();
      await integrationDb()
        .insertInto("core_device")
        .values({
          id: deviceId,
          userId: ana.id,
          name: "Móvil de Ana",
          platform: "IOS",
          appVersion: "1.0.0",
          apiRevision: 18,
          accessTokenHash: createId(),
          accessTokenExpiresAt: new Date(Date.now() + 3_600_000),
          refreshTokenHash: createId(),
          pushProvider: "EXPO",
          pushToken: "ExponentPushToken[recurrente-de-prueba]",
        })
        .execute();
      const unused = () => Promise.reject(new Error("esta prueba no envía nada"));
      configurePush({ mode: "expo", provider: { batchSize: 100, receiptsBatchSize: 100, send: unused, receipts: unused }, kickDelaysMs: [] });
      try {
        await materialize(home);
        const notices = await failureNotices(home);
        expect(notices).toHaveLength(2);
        for (const notice of notices) expect(notice).toMatchObject({ pushStatus: "SKIPPED", emailStatus: "SKIPPED" });

        // Control: otro aviso al mismo destinatario sí queda pendiente de entregar por push.
        await notifyFrom(
          { householdId: home.id, db: tenantDb(integrationDb(), home.id), actorMemberId: null, now: new Date() },
          { type: "expenses.receiptScan.failed", recipients: [home.m.ana], titleKey: "expenses.notifications.receiptScanFailed.title", bodyKey: "expenses.notifications.receiptScanFailed.body", params: { description: "Gas" } },
        );
        const control = await integrationDb().selectFrom("core_notification").select("pushStatus").where("householdId", "=", home.id).where("type", "=", "expenses.receiptScan.failed").executeTakeFirstOrThrow();
        expect(control.pushStatus).toBe("PENDING");
      } finally {
        configurePush({});
        await integrationDb().deleteFrom("core_device").where("id", "=", deviceId).execute();
      }
    });

    it("RF-GAS-51 CA8, RF-GAS-05 CA3: terminar una serie (o quitar la recurrencia del gasto) la deja ENDED sin borrarla y conserva sus ocurrencias; borrar una ocurrencia no afecta a la serie ni se vuelve a crear", async () => {
      const home = await newHome("Terminar");
      const start = addToPlainDate(today(), { weeks: -3 });
      const first = await expense(home, carlos, { description: "Clases", amountCents: 1_500, date: start, recurrence: { unit: "WEEK" } });
      const seriesId = String(first["seriesId"]);
      expect(await materialize(home)).toEqual({ created: 3, failed: 0 });

      // RF-GAS-05 CA3: borrar una ocurrencia (también la primera) no toca la serie.
      const rows = await occurrences(home, seriesId);
      expect((await carlos.send("DELETE", home.E(`/expenses/${String(rows[1]?.id)}`))).status).toBe(200);
      expect((await carlos.send("DELETE", home.E(`/expenses/${String(first["id"])}`))).status).toBe(200);
      expect(await seriesOf(home, seriesId)).toMatchObject({ status: "ACTIVE", nextRunDate: addToPlainDate(start, { weeks: 4 }) });
      expect(await materialize(home)).toEqual({ created: 0, failed: 0 });
      expect(await datesOf(home, seriesId)).toEqual([addToPlainDate(start, { weeks: 2 }), addToPlainDate(start, { weeks: 3 })]);
      // Editar la fecha de una ocurrencia no cambia su fecha programada.
      const kept = String(rows[2]?.id);
      expect((await carlos.send("PATCH", home.E(`/expenses/${kept}`), { date: addToPlainDate(start, { weeks: 2, days: 1 }) })).json).toMatchObject({ date: addToPlainDate(start, { weeks: 2, days: 1 }), occurrenceDate: addToPlainDate(start, { weeks: 2 }) });

      // CA8: quien no puede gestionar series no la termina; terminarla dos veces no falla.
      expect((await eva.send("POST", home.E(`/recurring/${seriesId}/end`))).status).toBe(403);
      const ended = await carlos.send("POST", home.E(`/recurring/${seriesId}/end`));
      expect(ended.status, ended.text).toBe(200);
      expect(ended.json).toMatchObject({ id: seriesId, status: "ENDED" });
      expect((await dani.send("POST", home.E(`/recurring/${seriesId}/end`))).json).toMatchObject({ status: "ENDED" });
      expect(await materialize(home, noonOf(addToPlainDate(today(), { months: 2 })))).toEqual({ created: 0, failed: 0 });
      expect(await datesOf(home, seriesId)).toHaveLength(2);
      expect((await ana.get(home.E(`/expenses/${kept}`))).json).toMatchObject({ seriesId, recurrence: { status: "ENDED" } });
      expect((await activity(home)).filter((item) => item["event"] === "expenses.recurringSeries.ended").map((item) => [item["summary"], (item["actor"] as { memberId: string }).memberId, item["changes"]])).toEqual([
        ["«Clases» dejó de repetirse", home.m.carlos, { status: { from: "ACTIVE", to: "ENDED" } }],
      ]);
      expect((await ana.send("POST", home.E(`/recurring/${createId()}/end`))).status).toBe(404);

      // Desde el gasto: `recurrence: null` termina su serie; una regla lo convierte en recurrente.
      const other = await expense(home, ana, { description: "Revista", amountCents: 600, date: start, recurrence: { unit: "MONTH" } });
      expect((await eva.send("PATCH", home.E(`/expenses/${String(other["id"])}`), { recurrence: null })).status).toBe(403);
      const off = await ana.send("PATCH", home.E(`/expenses/${String(other["id"])}`), { recurrence: null });
      expect(off.status, off.text).toBe(200);
      expect(off.json).toMatchObject({ seriesId: other["seriesId"], recurrence: { status: "ENDED" }, updatedAt: other["updatedAt"] });
      expect(await seriesOf(home, other["seriesId"])).toMatchObject({ status: "ENDED" });
      // Un gasto sin serie viva puede pasar a repetirse: es la primera ocurrencia de una serie NUEVA, con su reparto tal cual.
      const plain = await expense(home, ana, { description: "Parking", amountCents: 5_000, date: start, split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.dani }] } });
      expect(plain).toMatchObject({ seriesId: null, occurrenceDate: null, recurrence: null });
      const on = await ana.send("PATCH", home.E(`/expenses/${String(plain["id"])}`), { recurrence: { unit: "YEAR" } });
      expect(on.json).toMatchObject({ occurrenceDate: start, recurrence: { unit: "YEAR", status: "ACTIVE", nextRunDate: addToPlainDate(start, { years: 1 }) } });
      expect(await seriesOf(home, on.json?.["seriesId"])).toMatchObject({ allParticipants: false, splits: [{ memberId: home.m.ana, amountCents: 2_500 }, { memberId: home.m.dani, amountCents: 2_500 }] });
      // La misma regla otra vez no hace nada; otra distinta, con la serie viva, es un conflicto.
      expect((await ana.send("PATCH", home.E(`/expenses/${String(plain["id"])}`), { recurrence: { unit: "YEAR" } })).json).toMatchObject({ seriesId: on.json?.["seriesId"] });
      const clash = await ana.send("PATCH", home.E(`/expenses/${String(plain["id"])}`), { recurrence: { unit: "WEEK" } });
      expect(clash.status).toBe(409);
      expect(clash.json?.["code"]).toBe("ALREADY_RECURRING");
      const again = await ana.send("PATCH", home.E(`/expenses/${String(other["id"])}`), { recurrence: { unit: "WEEK" } });
      expect(again.json?.["seriesId"]).not.toBe(other["seriesId"]);
      expect(await seriesList(home)).toHaveLength(4);
      await assertInvariants(home);
    });

    it("RF-GAS-51 (actor): el gasto que crea el trabajo queda en la actividad a nombre del SISTEMA, sin miembro, y figura como registrado por quien creó la serie, que puede editarlo y borrarlo como propio", async () => {
      const home = await newHome("Actor");
      const start = addToPlainDate(today(), { weeks: -1 });
      // Eva (LIMITED) no puede crear series: la crea Carlos. Luego Carlos pasa a LIMITED.
      const first = await expense(home, carlos, { description: "Cuota del club", amountCents: 1_200, date: start, recurrence: { unit: "WEEK" } });
      expect(await materialize(home)).toEqual({ created: 1, failed: 0 });
      const [, occurrence] = await occurrences(home, first["seriesId"]);
      expect(occurrence).toMatchObject({ createdByMemberId: home.m.carlos, occurrenceDate: today() });

      const entries = (await activity(home)).filter((item) => (item["ref"] as { entityId?: string } | null)?.entityId === occurrence?.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ event: "expenses.expense.created", module: "expenses", actorKind: "system", actor: null, summary: "Se creó el gasto recurrente «Cuota del club»", changes: null });
      const row = await integrationDb().selectFrom("core_activity").select(["actorKind", "actorMemberId"]).where("householdId", "=", home.id).where("refId", "=", String(occurrence?.id)).executeTakeFirstOrThrow();
      expect(row).toEqual({ actorKind: "system", actorMemberId: null });
      // El primer gasto, en cambio, lo registró Carlos.
      expect((await activity(home)).find((item) => (item["ref"] as { entityId?: string } | null)?.entityId === first["id"] && item["event"] === "expenses.expense.created")).toMatchObject({ actorKind: "user", actor: { memberId: home.m.carlos } });

      // Es «suyo»: con permisos solo sobre lo propio puede editarlo; otro LIMITED, no.
      await integrationDb().updateTable("core_member").set({ role: "LIMITED" }).where("id", "=", home.m.carlos).execute();
      expect((await eva.send("PATCH", home.E(`/expenses/${String(occurrence?.id)}`), { description: "De Eva" })).status).toBe(403);
      expect((await carlos.send("PATCH", home.E(`/expenses/${String(occurrence?.id)}`), { description: "Cuota (corregida)" })).status).toBe(200);
      expect((await carlos.send("DELETE", home.E(`/expenses/${String(occurrence?.id)}`))).status).toBe(200);
    });

    it("RF-GAS-51 (zona horaria): «hoy» es el día en la zona horaria del hogar: a las 23:30 UTC de la víspera ya toca en Madrid y todavía no en Los Ángeles", async () => {
      const home = await newHome("Zonas");
      const firstOfMonth = `${thisMonth()}-01`;
      const next = addToPlainDate(firstOfMonth, { months: 1 });
      const first = await expense(home, ana, { description: "Día 1", amountCents: 100, date: firstOfMonth, recurrence: { unit: "MONTH" } });
      expect(await seriesOf(home, first["seriesId"])).toMatchObject({ nextRunDate: next });
      // 23:30 UTC del último día del mes: en Madrid (UTC+1 o +2) ya es día 1.
      const eve = new Date(`${addToPlainDate(next, { days: -1 })}T23:30:00.000Z`);
      const setZone = (timezone: string) => integrationDb().updateTable("core_household").set({ timezone }).where("id", "=", home.id).execute();
      await setZone("America/Los_Angeles");
      expect(await materialize(home, eve)).toEqual({ created: 0, failed: 0 });
      await setZone(TZ);
      expect(await materialize(home, eve)).toEqual({ created: 1, failed: 0 });
      expect(await datesOf(home, first["seriesId"])).toEqual([firstOfMonth, next]);
    });

    it("RF-GAS-51 CA12: «Terminar y crear otra igual» termina la serie y crea en la misma transacción la que la sustituye, sin gasto inicial y desde la próxima fecha pendiente: ninguna fecha programada tiene dos gastos", async () => {
      const home = await newHome("Sustituir");
      const tag = await ana.send("POST", home.E("/tags"), { name: "Fijos" });
      const start = addToPlainDate(today(), { months: -2, days: -3 });
      const first = await expense(home, ana, {
        description: "Gimnasio",
        amountCents: 3_000,
        date: start,
        tagIds: [tag.json?.["id"]],
        split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.dani }] },
        recurrence: { unit: "MONTH" },
      });
      const oldId = String(first["seriesId"]);
      expect(await materialize(home)).toEqual({ created: 2, failed: 0 });
      const rule = { unit: "MONTH" as const, every: 1, startDate: start };
      const pending = occurrenceDate(rule, 3);
      expect(await seriesOf(home, oldId)).toMatchObject({ nextRunDate: pending });
      const before = await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).execute();

      // El importe estaba mal y ahora paga Dani a medias con Carlos. Sin `startDate`: la próxima pendiente.
      const reply = await dani.send("POST", home.E(`/recurring/${oldId}/recreate`), {
        description: "Gimnasio (tarifa nueva)",
        amountCents: 3_500,
        paidByMemberId: home.m.dani,
        tagIds: [tag.json?.["id"]],
        notes: "Desde la subida",
        split: { strategy: "CUSTOM", participants: [{ memberId: home.m.dani, value: 2_000 }, { memberId: home.m.carlos, value: 1_500 }] },
        unit: "MONTH",
      });
      expect(reply.status, reply.text).toBe(201);
      const ended = reply.json?.["ended"] as SeriesView;
      const created = reply.json?.["created"] as SeriesView;
      expect(ended).toMatchObject({ id: oldId, status: "ENDED", nextRunDate: pending });
      expect(created).toMatchObject({
        description: "Gimnasio (tarifa nueva)",
        amountCents: 3_500,
        paidByMemberId: home.m.dani,
        splitStrategy: "CUSTOM",
        allParticipants: false,
        splits: [
          { memberId: home.m.dani, amountCents: 2_000, inputValue: 2_000 },
          { memberId: home.m.carlos, amountCents: 1_500, inputValue: 1_500 },
        ],
        unit: "MONTH",
        every: 1,
        startDate: pending,
        nextRunDate: pending,
        // Conserva el ancla de la antigua (anexo A.7): si `pending` es un día 28 recortado, la nueva sigue siendo del día de `start`.
        anchorDay: Number(start.slice(8, 10)),
        status: "ACTIVE",
        createdByMemberId: home.m.dani,
      });
      // No nace ningún gasto: la primera ocurrencia la crea el trabajo en su fecha.
      expect(await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).execute()).toHaveLength(before.length);
      expect(await materialize(home)).toEqual({ created: 0, failed: 0 });

      // Llega la fecha pendiente y las dos siguientes: solo la serie nueva crea, con su contenido.
      expect(await materialize(home, noonOf(occurrenceDate(rule, 5)))).toEqual({ created: 3, failed: 0 });
      const oldDates = await datesOf(home, oldId);
      const newDates = await datesOf(home, created.id);
      expect(oldDates).toEqual([0, 1, 2].map((index) => occurrenceDate(rule, index)));
      expect(newDates).toEqual([3, 4, 5].map((index) => occurrenceDate(rule, index)));
      expect(new Set([...oldDates, ...newDates]).size).toBe(oldDates.length + newDates.length);
      for (const row of await occurrences(home, created.id)) {
        expect(row).toMatchObject({ amountCents: 3_500, paidByMemberId: home.m.dani, createdByMemberId: home.m.dani, splitStrategy: "CUSTOM", notes: "Desde la subida" });
        expect(await partsOf(home, row.id)).toEqual({ [home.m.dani]: 2_000, [home.m.carlos]: 1_500 });
      }
      await assertInvariants(home);

      // Actividad: la antigua terminó y la nueva empezó, a nombre de Dani.
      const events = (await activity(home)).filter(
        (item) => ["expenses.recurringSeries.ended", "expenses.recurringSeries.created"].includes(String(item["event"])) && (item["actor"] as { memberId?: string } | null)?.memberId === home.m.dani,
      );
      expect(events.map((item) => [item["event"], (item["ref"] as { entityId: string }).entityId]).sort()).toEqual([
        ["expenses.recurringSeries.created", created.id],
        ["expenses.recurringSeries.ended", oldId],
      ]);

      // Una serie ya terminada no se vuelve a sustituir.
      const again = await dani.send("POST", home.E(`/recurring/${oldId}/recreate`), { description: "Otra", amountCents: 100, unit: "MONTH" });
      expect(again.status, again.text).toBe(409);
      expect(again.json).toMatchObject({ code: "SERIES_ENDED" });
    });

    it("RF-GAS-51 CA12 y CA10: una serie atascada porque quien pagaba salió se sustituye con otro pagador desde su fecha pendiente (pasada): el trabajo crea las atrasadas en la nueva; sin `split`, «todos»", async () => {
      const home = await newHome("Atascada");
      const start = addToPlainDate(today(), { months: -3, days: -1 });
      const first = await expense(home, carlos, { description: "Agua", amountCents: 6_000, date: start, paidByMemberId: home.m.carlos, recurrence: { unit: "MONTH" } });
      const oldId = String(first["seriesId"]);
      await leave(home.m.carlos);
      expect(await materialize(home)).toEqual({ created: 0, failed: 1 });
      const stuck = await seriesOf(home, oldId);
      expect(stuck).toMatchObject({ failureCode: "PAYER_LEFT", nextRunDate: addToPlainDate(start, { months: 1 }) });

      const reply = await ana.send("POST", home.E(`/recurring/${oldId}/recreate`), { description: "Agua", amountCents: 6_000, paidByMemberId: home.m.ana, unit: "MONTH", startDate: stuck.nextRunDate });
      expect(reply.status, reply.text).toBe(201);
      const created = reply.json?.["created"] as SeriesView;
      expect(created).toMatchObject({ allParticipants: true, splits: [], startDate: stuck.nextRunDate, failureCode: null });
      expect(reply.json?.["ended"]).toMatchObject({ status: "ENDED", failureCode: null });
      expect(await materialize(home)).toEqual({ created: 3, failed: 0 });
      expect(await datesOf(home, oldId)).toEqual([start]);
      expect(await datesOf(home, created.id)).toEqual([1, 2, 3].map((index) => addToPlainDate(start, { months: index })));
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA12 (anexo A.7): una serie del 31 sustituida desde su fecha de febrero sigue siendo del 31: la nueva crea las mismas fechas que habría creado la antigua", async () => {
      const home = await newHome("Fin de mes");
      // Un día 31 pasado: el de diciembre del año anterior siempre existe.
      const start = `${Number(today().slice(0, 4)) - 1}-12-31`;
      const first = await expense(home, ana, { description: "Alquiler", amountCents: 80_000, date: start, recurrence: { unit: "MONTH" } });
      const oldId = String(first["seriesId"]);
      await materialize(home);
      const old = await seriesOf(home, oldId);
      const rule = { unit: "MONTH" as const, every: 1, startDate: start };
      // La primera fecha de febrero que la antigua tiene pendiente (recortada al 28 o 29).
      let index = 0;
      while (occurrenceDate(rule, index) < old.nextRunDate || occurrenceDate(rule, index).slice(5, 7) !== "02") index += 1;
      const february = occurrenceDate(rule, index);
      expect(Number(february.slice(8, 10))).toBeLessThan(31);

      const reply = await ana.send("POST", home.E(`/recurring/${oldId}/recreate`), { description: "Alquiler", amountCents: 85_000, unit: "MONTH", startDate: february });
      expect(reply.status, reply.text).toBe(201);
      const created = reply.json?.["created"] as SeriesView;
      expect(created).toMatchObject({ startDate: february, nextRunDate: february, anchorDay: 31 });
      expect(await materialize(home, noonOf(occurrenceDate(rule, index + 2)))).toMatchObject({ failed: 0 });
      expect(await datesOf(home, created.id)).toEqual([index, index + 1, index + 2].map((position) => occurrenceDate(rule, position)));
      await assertInvariants(home);
    });

    it("RF-GAS-51 CA12: la primera fecha no puede ser anterior a la pendiente ni pasar de un año; no se reparte por líneas; exige `expenses.recurring.manage`; una serie de otro hogar es 404 y una doble pulsación crea una sola sustituta", async () => {
      const home = await newHome("Límites");
      const other = await newHome("Ajeno límites");
      const start = addToPlainDate(today(), { days: -5 });
      const first = await expense(home, ana, { description: "Prensa", amountCents: 900, date: start, recurrence: { unit: "WEEK" } });
      const oldId = String(first["seriesId"]);
      const pending = addToPlainDate(start, { weeks: 1 });
      const body = { description: "Prensa", amountCents: 1_000, unit: "WEEK" };
      const send = (extra: Record<string, unknown>, user: User = ana, target: Home = home) => user.send("POST", target.E(`/recurring/${oldId}/recreate`), { ...body, ...extra });

      for (const startDate of [addToPlainDate(pending, { days: -1 }), addToPlainDate(pending, { years: 1, days: 1 }), "2026-02-30", "mañana"]) {
        const reply = await send({ startDate });
        expect(reply.status, `${startDate}: ${reply.text}`).toBe(422);
        expect(reply.json).toMatchObject({ code: "INVALID_START_DATE" });
      }
      const itemized = await send({ split: { strategy: "ITEMIZED", participants: [{ memberId: home.m.ana }] } });
      expect(itemized.status, itemized.text).toBe(422);
      expect(itemized.json).toMatchObject({ code: "SPLIT_INVALID" });
      expect((await send({ split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 999 }] } })).json).toMatchObject({ code: "SPLIT_SUM_MISMATCH" });
      expect((await send({}, eva)).status).toBe(403);
      expect((await send({}, ana, other)).status).toBe(404);
      expect((await send({}, berta)).status).toBe(404);
      // Nada de lo anterior ha tocado la serie.
      expect(await seriesOf(home, oldId)).toMatchObject({ status: "ACTIVE", nextRunDate: pending });

      // Doble pulsación: dos envíos a la vez, una sola sustituta.
      const later = addToPlainDate(pending, { years: 1 });
      const replies = await Promise.all([send({ startDate: later }), send({ startDate: later })]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([201, 409]);
      const live = (await seriesList(home)).filter((series) => series.status !== "ENDED");
      expect(live).toHaveLength(1);
      expect(live[0]).toMatchObject({ startDate: later, amountCents: 1_000 });
    });

    it("RF-GAS-51 CA12 y CA3: sustituir una serie mientras el trabajo crea su ocurrencia pendiente no duplica la fecha: la crea una serie o la otra, nunca las dos", async () => {
      for (let round = 0; round < 4; round += 1) {
        const home = await newHome(`Carrera ${round}`);
        const first = await expense(home, ana, { description: "Luz", amountCents: 5_000, date: addToPlainDate(today(), { months: -1 }), recurrence: { unit: "MONTH" } });
        const oldId = String(first["seriesId"]);
        const pending = (await seriesOf(home, oldId)).nextRunDate;
        expect(pending <= today()).toBe(true);
        const [, reply] = await Promise.all([materialize(home), ana.send("POST", home.E(`/recurring/${oldId}/recreate`), { description: "Luz", amountCents: 5_500, unit: "MONTH" })]);
        expect(reply.status, reply.text).toBe(201);
        await materialize(home);
        const createdId = String((reply.json?.["created"] as SeriesView | undefined)?.id);
        const all = [...(await datesOf(home, oldId)), ...(await datesOf(home, createdId))];
        expect(all.filter((date) => date === pending), `ronda ${round}: ${all.join(", ")}`).toHaveLength(1);
        expect(new Set(all).size).toBe(all.length);
        await assertInvariants(home);
      }
    });

    it("RF-GAS-51 (aislamiento): las series y los presupuestos de un hogar no se ven ni se tocan desde otro; el trabajo escribe cada ocurrencia en el hogar de su serie", async () => {
      const home = await newHome("Mío");
      const other = await newHome("Ajeno");
      const start = addToPlainDate(today(), { weeks: -1 });
      const mine = await expense(home, ana, { description: "Mía", amountCents: 1_000, date: start, recurrence: { unit: "WEEK" } });
      const theirs = await expense(other, ana, { description: "Suya", amountCents: 2_000, date: start, recurrence: { unit: "WEEK" } });
      const [category] = await categoriesOf(home);
      expect((await setBudget(home, ana, String(category?.id), { amountCents: 5_000 })).status).toBe(200);

      // Con el identificador de la serie de un hogar, en la ruta del otro: 404.
      expect((await ana.get(other.E(`/recurring/${String(mine["seriesId"])}`))).status).toBe(404);
      expect((await ana.send("POST", other.E(`/recurring/${String(mine["seriesId"])}/end`))).status).toBe(404);
      expect((await seriesList(other)).map((series) => series.id)).toEqual([theirs["seriesId"]]);
      expect((await budgets(other)).items).toEqual([]);
      expect((await berta.get(home.E("/recurring"))).status).toBe(404);

      await runJob();
      for (const [household, expense, amount] of [[home, mine, 1_000], [other, theirs, 2_000]] as const) {
        const rows = await integrationDb().selectFrom("expenses_expense").select(["householdId", "amountCents", "seriesId"]).where("seriesId", "=", String(expense["seriesId"])).execute();
        expect(rows).toHaveLength(2);
        expect(rows.every((row) => row.householdId === household.id && row.amountCents === amount)).toBe(true);
        await assertInvariants(household);
      }
    });
  });
});
