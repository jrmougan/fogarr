import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { detectMapping, IMPORT_MAX_ROWS, normalizeBankRows, parseCsv, type CsvMapping } from "@fogarr/module-expenses/domain/bank-csv";
import { addMonths, monthDates, monthOf } from "@fogarr/module-expenses/domain/budgets";
import { EXPORT_MAX_EXPENSES } from "@fogarr/module-expenses/domain/csv-export";
import { loadEnv } from "@/core/config";
import { logger } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";
import { withoutGenerated } from "@/core/testing/generated";

// Importación de CSV bancario, exportación CSV y analítica de extremo a extremo contra
// PostgreSQL REAL (docs/spec/02-gastos.md, apartado 3.8): el arranque de verdad (`bootstrap` +
// `createApp`) en memoria, sobre una base de datos recién migrada. Cada prueba trabaja en un
// hogar NUEVO. Todos los movimientos son inventados. El aislamiento de las rutas nuevas lo
// recorre además la batería genérica de `households.int.test.ts`.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const TZ = "Europe/Madrid";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
}

interface User {
  id: string;
  name: string;
  cookie: string;
  get(path: string): Promise<Reply>;
  send(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
}

interface ImportRowInput {
  date: string;
  amountCents: number;
  description: string;
  categoryId?: string;
  includeDeleted?: boolean;
}

describe.skipIf(!integrationDatabaseAvailable())("gastos: importación, exportación y analítica (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-csv-"));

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
    return { status: response.status, json, text, headers: response.headers };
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

  /** El hogar personal de Ana (lo crea el asistente). */
  async function personalHome(): Promise<{ id: string; memberId: string; E(rest?: string): string }> {
    const row = await integrationDb()
      .selectFrom("core_household")
      .innerJoin("core_member", "core_member.householdId", "core_household.id")
      .select(["core_household.id", "core_member.id as memberId"])
      .where("core_household.type", "=", "PERSONAL")
      .where("core_member.userId", "=", ana.id)
      .executeTakeFirstOrThrow();
    return { id: row.id, memberId: row.memberId, E: (rest = "") => H(row.id, `/expenses${rest}`) };
  }

  /** Lista de la respuesta bajo `key` (vacía si falta). */
  const listOf = <T = unknown>(reply: Reply, key: string): T[] => (reply.json?.[key] ?? []) as T[];
  const today = () => todayIn(TZ, new Date());
  const thisMonth = () => monthOf(today());
  const daysAgo = (days: number) => addToPlainDate(today(), { days: -days });
  const setStatus = (homeId: string, status: "ACTIVE" | "SETTLING" | "ARCHIVED") => integrationDb().updateTable("core_household").set({ status }).where("id", "=", homeId).execute();
  const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

  async function expense(home: { E(rest?: string): string }, user: User, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await user.send("POST", home.E("/expenses"), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as Record<string, unknown>;
  }

  interface CategoryView {
    id: string;
    key: string;
    name: string;
  }
  async function categoriesOf(home: { E(rest?: string): string }): Promise<CategoryView[]> {
    const reply = await ana.get(home.E("/categories"));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json?.["items"] ?? []) as CategoryView[];
  }
  const categoryByKey = async (home: { E(rest?: string): string }, key: string) => (await categoriesOf(home)).find((category) => category.key === key) as CategoryView;

  const importRows = (home: { E(rest?: string): string }, user: User, rows: ImportRowInput[], extra: Record<string, unknown> = {}) => user.send("POST", home.E("/imports"), { rows, ...extra });

  const expenseRows = (homeId: string) =>
    integrationDb()
      .selectFrom("expenses_expense")
      .select(["id", "description", "amountCents", "date", "categoryId", "paidByMemberId", "createdByMemberId", "splitStrategy", "importFingerprint", "currency"])
      .where("householdId", "=", homeId)
      .orderBy("date")
      .orderBy("description")
      .execute();

  async function partsOf(homeId: string, expenseId: string): Promise<Record<string, number>> {
    const rows = await integrationDb().selectFrom("expenses_split").select(["memberId", "amountCents"]).where("householdId", "=", homeId).where("expenseId", "=", expenseId).execute();
    return Object.fromEntries(rows.map((row) => [row.memberId, row.amountCents]));
  }

  async function activity(homeId: string): Promise<Array<Record<string, unknown>>> {
    const reply = await ana.get(H(homeId, "/activity?limit=100"));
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
    const transactions = await db.selectFrom("expenses_ledger_transaction").select(["id", "dedupeKey", "expenseId", "amountCents", "postedDate"]).where("householdId", "=", home.id).where("kind", "=", "EXPENSE").execute();
    const entries = await db.selectFrom("expenses_ledger_entry").select(["transactionId", "amountCents"]).where("householdId", "=", home.id).execute();
    const groupBy = <T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> => {
      const groups = new Map<K, T[]>();
      for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
      return groups;
    };
    const splitsByExpense = groupBy(splits, (split) => split.expenseId);
    const transactionsByExpense = groupBy(transactions, (transaction) => transaction.expenseId);
    const entriesByTransaction = groupBy(entries, (entry) => entry.transactionId);
    const expected = new Map<string, number>();
    const add = (memberId: string, cents: number) => expected.set(memberId, (expected.get(memberId) ?? 0) + cents);
    for (const row of rows) {
      const own = splitsByExpense.get(row.id) ?? [];
      expect(own.reduce((sum, split) => sum + split.amountCents, 0), `partes de ${row.id}`).toBe(row.amountCents);
      const posted = transactionsByExpense.get(row.id) ?? [];
      const shared = own.some((split) => split.memberId !== row.paidByMemberId && split.amountCents > 0);
      expect(posted.map((transaction) => transaction.dedupeKey), `asiento de ${row.id}`).toEqual(shared ? [`expense:${row.id}`] : []);
      for (const transaction of posted) {
        expect(transaction.amountCents).toBe(row.amountCents);
        expect(transaction.postedDate).toBe(row.date);
        expect((entriesByTransaction.get(transaction.id) ?? []).reduce((sum, entry) => sum + entry.amountCents, 0), `asiento ${transaction.dedupeKey}`).toBe(0);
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

  /** Todo lo que el servidor registra mientras dura `run`, como texto. */
  async function logged(run: () => Promise<void>): Promise<string> {
    const lines: string[] = [];
    const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
    const spies = levels.map((level) =>
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        lines.push(`${level} ${JSON.stringify(args, (_key, value: unknown) => (value instanceof Error ? { message: value.message, stack: value.stack } : value))}`);
      }),
    );
    try {
      await run();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    return lines.join("\n");
  }

  interface SummaryView {
    currency: string;
    from: string;
    to: string;
    currentMonth: string;
    memberId: string;
    months: Array<{ month: string; totalCents: number; shareCents: number; count: number }>;
    categories: Array<{ categoryId: string; totalCents: number; shareCents: number; count: number }>;
    totalCents: number;
    shareCents: number;
    count: number;
    monthlyAverageCents: number;
    month: { month: string; totalCents: number; shareCents: number; count: number; topCategoryId: string | null; previousTotalCents: number };
    balance: Array<{ month: string; balanceCents: number }>;
    topExpenses: Array<{ id: string; description: string; date: string; amountCents: number; categoryId: string }>;
  }
  async function summary(home: { E(rest?: string): string }, user: User = ana, query = ""): Promise<SummaryView> {
    const reply = await user.get(home.E(`/analytics/summary${query}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as SummaryView;
  }
  async function listSummary(home: { E(rest?: string): string }, query: string): Promise<{ count: number; totalCents: number }> {
    const reply = await ana.get(home.E(`/expenses?limit=1&${query}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json?.["summary"] as { count: number; totalCents: number };
  }

  /** Inserta gastos en bloque, de una sola parte (la de quien paga): sin asiento. */
  async function bulkExpenses(home: Home, count: number, make: (index: number) => { amountCents: number; date: string; categoryId: string; description?: string }): Promise<void> {
    const now = new Date();
    for (let start = 0; start < count; start += 2000) {
      const rows = Array.from({ length: Math.min(2000, count - start) }, (_, offset) => ({ id: createId(), ...make(start + offset) }));
      // En una transacción: la base de datos exige al COMMIT que las partes sumen el importe.
      await integrationDb()
        .transaction()
        .execute(async (trx) => {
          await trx
            .insertInto("expenses_expense")
            .values(rows.map((row) => ({ id: row.id, householdId: home.id, description: row.description ?? "Gasto en bloque", descriptionSearch: "gasto en bloque", amountCents: row.amountCents, currency: "EUR", date: row.date, categoryId: row.categoryId, paidByMemberId: home.m.ana, createdByMemberId: home.m.ana, splitStrategy: "EQUAL" as const, createdAt: now, updatedAt: now })))
            .execute();
          await trx
            .insertInto("expenses_split")
            .values(rows.map((row) => ({ id: createId(), householdId: home.id, expenseId: row.id, memberId: home.m.ana, amountCents: row.amountCents, createdAt: now, updatedAt: now })))
            .execute();
        });
    }
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_csv");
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

  // El límite de importaciones (y el de vistas previas) es por usuario: cada prueba empieza con la cuota entera.
  beforeEach(async () => {
    await integrationDb().deleteFrom("core_rate_limit").where("key", "like", "expenses-import%").execute();
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Importación

  describe("importación de CSV bancario", () => {
    it("RF-GAS-53 CA5, RF-GAS-20: importar crea los gastos en el hogar actual, pagados por quien importa y con el reparto predeterminado; partes, asientos y saldos cuadran; la actividad anota una entrada con el número, sin conceptos", async () => {
      const home = await newHome("Importa");
      const food = await categoryByKey(home, "food");
      const other = await categoryByKey(home, "other");
      const rows = [
        { date: daysAgo(3), amountCents: 4510, description: "MERCADO INVENTADO 123" },
        { date: daysAgo(2), amountCents: 1000, description: "Farmacia de prueba", categoryId: food.id },
        { date: daysAgo(1), amountCents: 1, description: "Un céntimo" },
      ];
      const reply = await importRows(home, carlos, rows);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ created: 3, skipped: 0, reincluded: 0 });

      const stored = await expenseRows(home.id);
      expect(stored.map((row) => [row.description, row.amountCents, row.date, row.categoryId])).toEqual([
        ["MERCADO INVENTADO 123", 4510, daysAgo(3), other.id],
        ["Farmacia de prueba", 1000, daysAgo(2), food.id],
        ["Un céntimo", 1, daysAgo(1), other.id],
      ]);
      for (const row of stored) {
        // Paga quien importa (CA5); reparto predeterminado: a partes iguales entre quienes tienen cuenta.
        expect(row).toMatchObject({ paidByMemberId: home.m.carlos, createdByMemberId: home.m.carlos, splitStrategy: "EQUAL", currency: "EUR" });
        expect(row.importFingerprint).toMatch(/^[0-9a-f]{64}$/);
      }
      // 4510 entre cuatro: 1128/1128/1127/1127, con el céntimo sobrante en orden canónico (RF-GAS-16).
      expect(await partsOf(home.id, stored[0]?.id as string)).toEqual({ [home.m.ana]: 1128, [home.m.dani]: 1128, [home.m.carlos]: 1127, [home.m.eva]: 1127 });
      expect(await partsOf(home.id, stored[2]?.id as string)).toEqual({ [home.m.ana]: 1, [home.m.dani]: 0, [home.m.carlos]: 0, [home.m.eva]: 0 });
      await assertInvariants(home);

      // Los gastos importados son gastos corrientes: salen en el listado y se pueden abrir.
      const list = await ana.get(home.E("/expenses"));
      expect(listOf(list, "items").length).toBe(3);
      expect(list.json?.["summary"]).toEqual({ count: 3, totalCents: 5511 });

      const entries = (await activity(home.id)).filter((entry) => entry["event"] === "expenses.import.completed");
      expect(entries).toHaveLength(1);
      expect(JSON.stringify(entries[0])).toContain("3");
      expect(JSON.stringify(entries)).not.toContain("MERCADO");
      expect(withoutGenerated(JSON.stringify(entries))).not.toContain("4510");
      // Una importación no deja una entrada de actividad por gasto.
      expect((await activity(home.id)).filter((entry) => entry["event"] === "expenses.expense.created")).toHaveLength(0);
    });

    it("RF-GAS-53 CA5, RF-GAS-20: con el reparto predeterminado por pesos, cada gasto importado se reparte por pesos", async () => {
      const home = await newHome("Importa por pesos");
      expect((await dani.send("PUT", home.E("/settings"), { defaultSplitStrategy: "SHARES" })).status).toBe(200);
      expect((await dani.send("PUT", home.E(`/member-profiles/${home.m.ana}`), { defaultShares: 3 })).status).toBe(200);
      expect((await dani.send("PUT", home.E(`/member-profiles/${home.m.eva}`), { includeInDefaultSplit: false })).status).toBe(200);
      const reply = await importRows(home, ana, [{ date: daysAgo(1), amountCents: 1000, description: "Con pesos" }]);
      expect(reply.json).toEqual({ created: 1, skipped: 0, reincluded: 0 });
      const [stored] = await expenseRows(home.id);
      expect(stored?.splitStrategy).toBe("SHARES");
      expect(await partsOf(home.id, stored?.id as string)).toEqual({ [home.m.ana]: 600, [home.m.dani]: 200, [home.m.carlos]: 200 });
      await assertInvariants(home);
    });

    it("RF-GAS-53 CA2: reimportar el mismo fichero crea 0 gastos; un extracto que se solapa solo crea los movimientos nuevos", async () => {
      const home = await newHome("Reimporta");
      const rows = [
        { date: daysAgo(5), amountCents: 1200, description: "Panadería" },
        { date: daysAgo(4), amountCents: 3300, description: "Gasolinera" },
      ];
      expect((await importRows(home, ana, rows)).json).toEqual({ created: 2, skipped: 0, reincluded: 0 });
      expect((await importRows(home, ana, rows)).json).toEqual({ created: 0, skipped: 2, reincluded: 0 });
      // Otra persona del hogar, el mismo fichero: tampoco duplica (la huella es del hogar).
      expect((await importRows(home, carlos, rows)).json).toEqual({ created: 0, skipped: 2, reincluded: 0 });
      // Mayúsculas y espacios distintos en el concepto: es el mismo movimiento.
      expect((await importRows(home, ana, [{ date: daysAgo(5), amountCents: 1200, description: "  PANADERÍA " }])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
      const overlap = [...rows, { date: daysAgo(3), amountCents: 999, description: "Nuevo" }];
      expect((await importRows(home, ana, overlap)).json).toEqual({ created: 1, skipped: 2, reincluded: 0 });
      expect(await expenseRows(home.id)).toHaveLength(3);
      await assertInvariants(home);
      // Reimportar sin crear nada no deja actividad.
      expect((await activity(home.id)).filter((entry) => entry["event"] === "expenses.import.completed")).toHaveLength(2);
    });

    it("RF-GAS-53 CA3: dos movimientos idénticos el mismo día dentro del mismo fichero se importan los dos, y reimportarlo sigue sin duplicar", async () => {
      const home = await newHome("Idénticos");
      const twin = { date: daysAgo(2), amountCents: 150, description: "Café" };
      const rows = [twin, { date: daysAgo(2), amountCents: 150, description: "Té" }, twin, twin];
      expect((await importRows(home, ana, rows)).json).toEqual({ created: 4, skipped: 0, reincluded: 0 });
      const stored = await expenseRows(home.id);
      expect(stored.filter((row) => row.description === "Café")).toHaveLength(3);
      expect(new Set(stored.map((row) => row.importFingerprint)).size).toBe(4);
      expect((await importRows(home, ana, rows)).json).toEqual({ created: 0, skipped: 4, reincluded: 0 });
      // Un fichero posterior con UN solo «Café» de ese día: ya estaba.
      expect((await importRows(home, ana, [twin])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
      await assertInvariants(home);
    });

    it("RF-GAS-53 CA2: la huella es sha256(«hogar|fecha|céntimos|concepto en minúsculas»); una lápida de `expenses_import_tombstone` cuenta como ya importada", async () => {
      const home = await newHome("Lápida");
      const date = daysAgo(7);
      await integrationDb()
        .insertInto("expenses_import_tombstone")
        .values({ id: createId(), householdId: home.id, importFingerprint: sha256(`${home.id}|${date}|2500|se compartió`), movedExpenseId: createId() })
        .execute();
      const reply = await importRows(home, ana, [
        { date, amountCents: 2500, description: "Se compartió" },
        { date, amountCents: 2500, description: "Sigue aquí" },
      ]);
      expect(reply.json).toEqual({ created: 1, skipped: 1, reincluded: 0 });
      const stored = await expenseRows(home.id);
      expect(stored.map((row) => row.description)).toEqual(["Sigue aquí"]);
      expect(stored[0]?.importFingerprint).toBe(sha256(`${home.id}|${date}|2500|sigue aquí`));
    });

    const tombstonesOf = (homeId: string) =>
      integrationDb().selectFrom("expenses_import_tombstone").select(["importFingerprint", "reason", "movedExpenseId"]).where("householdId", "=", homeId).orderBy("importFingerprint").execute();
    const previewRows = (home: { E(rest?: string): string }, user: User, rows: ImportRowInput[]) => user.send("POST", home.E("/imports/preview"), { rows });

    it("RF-GAS-05 CA6, RF-GAS-53 CA2: borrar un gasto importado escribe su lápida y reimportar el mismo extracto no lo vuelve a crear", async () => {
      const home = await newHome("Borrar importado");
      const rows = [
        { date: daysAgo(3), amountCents: 1999, description: "Suscripción  que ya no quiero" },
        { date: daysAgo(2), amountCents: 450, description: "Panadería" },
      ];
      expect((await importRows(home, dani, rows)).json).toEqual({ created: 2, skipped: 0, reincluded: 0 });
      const doomed = (await expenseRows(home.id)).find((row) => row.description === "Suscripción que ya no quiero");
      // Un gasto creado a mano no tiene huella: borrarlo no deja lápida.
      const manual = await expense(home, dani, { description: "A mano", amountCents: 300, date: daysAgo(1) });
      expect((await dani.send("DELETE", home.E(`/expenses/${String(manual["id"])}`))).status).toBe(200);
      expect(await tombstonesOf(home.id)).toEqual([]);

      const removed = await dani.send("DELETE", home.E(`/expenses/${doomed?.id as string}`));
      expect(removed.status, removed.text).toBe(200);
      expect(await tombstonesOf(home.id)).toEqual([{ importFingerprint: doomed?.importFingerprint, reason: "DELETED", movedExpenseId: null }]);

      // El mismo extracto otra vez: el borrado no vuelve y el otro sigue saltándose.
      expect((await importRows(home, dani, rows)).json).toEqual({ created: 0, skipped: 2, reincluded: 0 });
      expect((await expenseRows(home.id)).map((row) => row.description)).toEqual(["Panadería"]);
      // Otro miembro con permiso, tampoco: la lápida es del hogar.
      expect((await importRows(home, carlos, rows)).json).toEqual({ created: 0, skipped: 2, reincluded: 0 });
      await assertInvariants(home);
    });

    it("RF-GAS-53 CA2: la vista previa marca cada fila como nueva, ya importada, borrada antes o inválida, con las mismas huellas que la importación y sin escribir nada", async () => {
      const home = await newHome("Vista previa");
      const kept = { date: daysAgo(4), amountCents: 1000, description: "Sigue" };
      const gone = { date: daysAgo(4), amountCents: 2000, description: "Borrado" };
      const moved = { date: daysAgo(4), amountCents: 3000, description: "Se compartió" };
      const fresh = { date: daysAgo(4), amountCents: 4000, description: "  Nueva  fila " };
      expect((await importRows(home, dani, [kept, gone])).json).toEqual({ created: 2, skipped: 0, reincluded: 0 });
      const goneId = (await expenseRows(home.id)).find((row) => row.description === "Borrado")?.id as string;
      expect((await dani.send("DELETE", home.E(`/expenses/${goneId}`))).status).toBe(200);
      await integrationDb()
        .insertInto("expenses_import_tombstone")
        .values({ id: createId(), householdId: home.id, importFingerprint: sha256(`${home.id}|${moved.date}|3000|se compartió`), movedExpenseId: createId() })
        .execute();
      const before = await expenseRows(home.id);
      const beforeTombstones = await tombstonesOf(home.id);

      const reply = await previewRows(home, dani, [kept, gone, moved, fresh, { ...kept, date: addToPlainDate(today(), { days: 5 }) }, { ...kept, amountCents: 0 }]);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ rows: [{ status: "IMPORTED" }, { status: "DELETED" }, { status: "IMPORTED" }, { status: "NEW" }, { status: "INVALID" }, { status: "INVALID" }] });
      expect(await expenseRows(home.id)).toEqual(before);
      expect(await tombstonesOf(home.id)).toEqual(beforeTombstones);
      // Sin el permiso de importar, 403; un miembro LIMITED no lo tiene.
      expect((await previewRows(home, eva, [kept])).status).toBe(403);
      // Hogar ajeno: 404.
      expect((await previewRows(home, berta, [kept])).status).toBe(404);
    });

    it("RF-GAS-53 CA2: una fila borrada antes solo vuelve si se incluye de forma explícita; vuelve con la misma huella, su lápida desaparece y borrarla otra vez la reescribe", async () => {
      const home = await newHome("Volver a incluir");
      const row = { date: daysAgo(6), amountCents: 2550, description: "Gimnasio" };
      const moved = { date: daysAgo(6), amountCents: 990, description: "Compartido" };
      expect((await importRows(home, dani, [row])).json).toEqual({ created: 1, skipped: 0, reincluded: 0 });
      const original = (await expenseRows(home.id))[0];
      expect((await dani.send("DELETE", home.E(`/expenses/${original?.id as string}`))).status).toBe(200);
      await integrationDb()
        .insertInto("expenses_import_tombstone")
        .values({ id: createId(), householdId: home.id, importFingerprint: sha256(`${home.id}|${moved.date}|990|compartido`), movedExpenseId: createId() })
        .execute();

      // `includeDeleted` no vale para lo que se pasó a otro hogar (lápida MOVED): sigue saltándose.
      const reply = await importRows(home, dani, [
        { ...row, includeDeleted: true },
        { ...moved, includeDeleted: true },
      ]);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ created: 1, skipped: 1, reincluded: 1 });
      const back = await expenseRows(home.id);
      expect(back.map((item) => item.description)).toEqual(["Gimnasio"]);
      expect(back[0]?.importFingerprint).toBe(original?.importFingerprint);
      expect(back[0]?.id).not.toBe(original?.id);
      expect((await tombstonesOf(home.id)).map((item) => item.reason)).toEqual(["MOVED"]);
      // Ya está importado: otra vez el mismo extracto, con o sin la marca, no lo duplica.
      expect((await importRows(home, dani, [{ ...row, includeDeleted: true }])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
      expect((await previewRows(home, dani, [row])).json).toEqual({ rows: [{ status: "IMPORTED" }] });

      // Borrarlo otra vez vuelve a dejar la lápida.
      expect((await dani.send("DELETE", home.E(`/expenses/${back[0]?.id as string}`))).status).toBe(200);
      expect((await tombstonesOf(home.id)).map((item) => item.reason).sort()).toEqual(["DELETED", "MOVED"]);
      expect((await importRows(home, dani, [row])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
      await assertInvariants(home);
    });

    it("RF-GAS-53 CA5, RF-GAS-03: en el hogar personal cada gasto importado tiene una sola parte por el total, sin asiento, y la huella es del usuario", async () => {
      const personal = await personalHome();
      const date = daysAgo(1);
      const reply = await importRows(personal, ana, [{ date, amountCents: 777, description: "Solo mío" }]);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ created: 1, skipped: 0, reincluded: 0 });
      const [stored] = await expenseRows(personal.id);
      expect(stored).toMatchObject({ paidByMemberId: personal.memberId, amountCents: 777 });
      expect(stored?.importFingerprint).toBe(sha256(`${ana.id}|${date}|777|solo mío`));
      expect(await partsOf(personal.id, stored?.id as string)).toEqual({ [personal.memberId]: 777 });
      expect(await integrationDb().selectFrom("expenses_ledger_transaction").select("id").where("householdId", "=", personal.id).execute()).toEqual([]);
      expect((await importRows(personal, ana, [{ date, amountCents: 777, description: "Solo mío" }])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
    });

    it("RF-GAS-53 CA4: un movimiento importado en killbill (concepto con espacios dobles) no se duplica; el concepto se guarda colapsado", async () => {
      const personal = await personalHome();
      const date = daysAgo(2);
      const cell = "COMPRA  TARJETA   PANADERÍA";
      // Huella tal como la calcula killbill y la copia la migración: concepto recortado, en minúsculas y SIN colapsar.
      await integrationDb()
        .insertInto("expenses_import_tombstone")
        .values({ id: createId(), householdId: personal.id, importFingerprint: sha256(`${ana.id}|${date}|1250|${cell.toLowerCase()}`), movedExpenseId: createId() })
        .execute();
      expect((await importRows(personal, ana, [{ date, amountCents: 1250, description: `  ${cell} ` }])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
      const fresh = await importRows(personal, ana, [{ date, amountCents: 1250, description: "OTRA  COMPRA" }]);
      expect(fresh.json).toEqual({ created: 1, skipped: 0, reincluded: 0 });
      const stored = (await expenseRows(personal.id)).find((row) => row.description === "OTRA COMPRA");
      expect(stored?.importFingerprint).toBe(sha256(`${ana.id}|${date}|1250|otra  compra`));
    });

    it("RF-GAS-53 CA1: validación todo o nada: una sola fila inválida rechaza el lote entero con 422 y no se escribe nada", async () => {
      const home = await newHome("Todo o nada");
      const good = { date: daysAgo(1), amountCents: 100, description: "Buena" };
      const foreign = await categoryByKey(await newHome("Otro hogar"), "food");
      const otherHome = await newHome("Con categoría propia");
      const custom = await ana.send("POST", otherHome.E("/categories"), { name: "Ajena", emoji: "🎁", icon: "Gift", hex: "#f87171" });
      expect(custom.status, custom.text).toBe(201);
      expect(foreign.id).toBeTruthy();

      const cases: Array<[string, ImportRowInput | Record<string, unknown>, string, string | undefined]> = [
        ["31 de febrero", { ...good, date: "2024-02-31" }, "IMPORT_ROW_INVALID", "INVALID_DATE"],
        ["fecha con otro formato", { ...good, date: "05/03/2024" }, "IMPORT_ROW_INVALID", "INVALID_DATE"],
        ["fecha a más de un día en el futuro", { ...good, date: addToPlainDate(today(), { days: 3 }) }, "IMPORT_ROW_INVALID", "INVALID_DATE"],
        ["importe cero", { ...good, amountCents: 0 }, "IMPORT_ROW_INVALID", "INVALID_AMOUNT"],
        ["importe negativo", { ...good, amountCents: -5 }, "IMPORT_ROW_INVALID", "INVALID_AMOUNT"],
        ["importe no entero", { ...good, amountCents: 10.5 }, "IMPORT_ROW_INVALID", "INVALID_AMOUNT"],
        ["importe desorbitado", { ...good, amountCents: 100_000_000 }, "IMPORT_ROW_INVALID", "INVALID_AMOUNT"],
        ["concepto vacío", { ...good, description: "   " }, "IMPORT_ROW_INVALID", "INVALID_DESCRIPTION"],
        ["concepto de más de 200 caracteres", { ...good, description: "x".repeat(201) }, "IMPORT_ROW_INVALID", "INVALID_DESCRIPTION"],
        ["categoría de otro hogar", { ...good, categoryId: String(custom.json?.["id"]) }, "INVALID_CATEGORY", undefined],
        ["categoría inexistente", { ...good, categoryId: createId() }, "INVALID_CATEGORY", undefined],
      ];
      for (const [label, bad, code, reason] of cases) {
        const reply = await importRows(home, ana, [good, bad as ImportRowInput, good]);
        expect(reply.status, `${label}: ${reply.text}`).toBe(422);
        expect(reply.json?.["code"], label).toBe(code);
        if (reason) expect(reply.json?.["data"], label).toEqual({ row: 1, reason });
      }
      // Categoría por defecto ajena, lote vacío y forma inválida.
      const badDefault = await importRows(home, ana, [good], { defaultCategoryId: String(custom.json?.["id"]) });
      expect([badDefault.status, badDefault.json?.["code"]]).toEqual([422, "INVALID_CATEGORY"]);
      const empty = await importRows(home, ana, []);
      expect([empty.status, empty.json?.["code"]]).toEqual([422, "IMPORT_EMPTY"]);
      expect((await ana.send("POST", home.E("/imports"), { rows: [{ date: daysAgo(1), amountCents: "100", description: "Texto" }] })).status).toBeGreaterThanOrEqual(400);
      expect((await ana.send("POST", home.E("/imports"), { rows: "no es una lista" })).status).toBeGreaterThanOrEqual(400);
      expect((await ana.send("POST", home.E("/imports"), {})).status).toBeGreaterThanOrEqual(400);

      expect(await expenseRows(home.id)).toEqual([]);
      expect((await activity(home.id)).filter((entry) => entry["module"] === "expenses")).toEqual([]);
    });

    it("RF-GAS-53 CA1: límite de 2000 filas: 2001 responde 422 `IMPORT_TOO_MANY_ROWS` sin escribir; 2000 se importan en una transacción y todo cuadra", async () => {
      const home = await newHome("Límite");
      const rows = Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, index) => ({ date: daysAgo(index % 300), amountCents: 100 + (index % 977), description: `Movimiento ${index}` }));
      const tooMany = await importRows(home, ana, rows);
      expect([tooMany.status, tooMany.json?.["code"]], tooMany.text.slice(0, 300)).toEqual([422, "IMPORT_TOO_MANY_ROWS"]);
      expect(await expenseRows(home.id)).toEqual([]);

      const exact = rows.slice(0, IMPORT_MAX_ROWS);
      const reply = await importRows(home, ana, exact);
      expect(reply.status, reply.text.slice(0, 300)).toBe(200);
      expect(reply.json).toEqual({ created: IMPORT_MAX_ROWS, skipped: 0, reincluded: 0 });
      const total = exact.reduce((sum, row) => sum + row.amountCents, 0);
      expect(await listSummary(home, "")).toEqual({ count: IMPORT_MAX_ROWS, totalCents: total });
      await assertInvariants(home);
      expect((await importRows(home, ana, exact)).json).toEqual({ created: 0, skipped: IMPORT_MAX_ROWS, reincluded: 0 });
    }, 120_000);

    it("RF-GAS-53, RF-GAS-09: permisos por rol y estado del hogar: LIMITED 403, hogar ajeno 404, sin sesión 401, archivado y «cerrado para liquidar» 409; nada se escribe", async () => {
      const home = await newHome("Permisos de importar");
      const rows = [{ date: daysAgo(1), amountCents: 100, description: "Intento" }];
      const limited = await importRows(home, eva, rows);
      expect([limited.status, limited.json?.["code"]]).toEqual([403, "FORBIDDEN"]);
      const outsider = await importRows(home, berta, rows);
      expect([outsider.status, outsider.json?.["code"]]).toEqual([404, "NOT_FOUND"]);
      expect((await call("POST", home.E("/imports"), { rows })).status).toBe(401);

      await setStatus(home.id, "SETTLING");
      const settling = await importRows(home, ana, rows);
      expect([settling.status, settling.json?.["code"]]).toEqual([409, "HOUSEHOLD_NOT_WRITABLE"]);
      await setStatus(home.id, "ARCHIVED");
      const archived = await importRows(home, ana, rows);
      expect([archived.status, archived.json?.["code"]]).toEqual([409, "HOUSEHOLD_NOT_WRITABLE"]);
      expect(await expenseRows(home.id)).toEqual([]);

      await setStatus(home.id, "ACTIVE");
      expect((await importRows(home, carlos, rows)).json).toEqual({ created: 1, skipped: 0, reincluded: 0 });
      expect((await importRows(home, dani, [{ ...rows[0], description: "De un administrador" } as ImportRowInput])).json).toEqual({ created: 1, skipped: 0, reincluded: 0 });
    });

    it("RF-GAS-53: límite de uso por usuario: la importación número 21 en diez minutos responde 429 con `Retry-After`, y una petición rechazada por inválida no gasta cuota", async () => {
      const home = await newHome("Cuota de importar");
      for (let index = 0; index < 3; index += 1) expect((await importRows(home, carlos, [{ date: "2024-02-31", amountCents: 1, description: "Inválida" }])).status).toBe(422);
      for (let index = 0; index < 20; index += 1) {
        const reply = await importRows(home, carlos, [{ date: daysAgo(1), amountCents: 100 + index, description: `Lote ${index}` }]);
        expect(reply.status, `${index}: ${reply.text}`).toBe(200);
      }
      const limited = await importRows(home, carlos, [{ date: daysAgo(1), amountCents: 999, description: "Uno más" }]);
      expect(limited.status, limited.text).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      // La cuota es de cada usuario: otra persona del hogar sí puede.
      expect((await importRows(home, ana, [{ date: daysAgo(1), amountCents: 999, description: "Uno más" }])).status).toBe(200);
      expect(await expenseRows(home.id)).toHaveLength(21);
    });

    it("RF-GAS-53: nada del contenido del CSV llega a los registros ni a la respuesta de error, ni al importar bien ni al fallar", async () => {
      const home = await newHome("Sin registros");
      const secret = "CONCEPTO-CONFIDENCIAL-7731";
      let failed: Reply | undefined;
      const output = await logged(async () => {
        expect((await importRows(home, ana, [{ date: daysAgo(1), amountCents: 987_654, description: secret }])).status).toBe(200);
        failed = await importRows(home, ana, [{ date: "2024-02-31", amountCents: 987_654, description: secret }]);
        expect((await importRows(home, ana, [{ date: daysAgo(1), amountCents: 987_654, description: secret }])).json).toEqual({ created: 0, skipped: 1, reincluded: 0 });
      });
      expect(failed?.status).toBe(422);
      expect(failed?.text).not.toContain(secret);
      expect(withoutGenerated(failed?.text ?? "")).not.toContain("987654");
      expect(output).not.toContain(secret);
      expect(withoutGenerated(output)).not.toContain("987654");
      expect(output).not.toContain("987_654");
    });

    it("RF-GAS-53: dos importaciones simultáneas del mismo fichero no duplican ni fallan: entre las dos crean cada gasto una vez", async () => {
      const home = await newHome("Carrera de importación");
      const rows = Array.from({ length: 200 }, (_, index) => ({ date: daysAgo(index % 30), amountCents: 500 + index, description: `Carrera ${index}` }));
      const [first, second] = await Promise.all([importRows(home, ana, rows), importRows(home, carlos, rows)]);
      expect([first.status, second.status], `${first.text} ${second.text}`).toEqual([200, 200]);
      expect(Number(first.json?.["created"]) + Number(second.json?.["created"])).toBe(200);
      expect(Number(first.json?.["skipped"]) + Number(second.json?.["skipped"])).toBe(200);
      expect(await expenseRows(home.id)).toHaveLength(200);
      await assertInvariants(home);
    });
  });

  // ------------------------------------------------------------------ Exportación

  describe("exportación CSV", () => {
    const exportOf = (home: { E(rest?: string): string }, user: User, query = "") => user.get(home.E(`/export.csv${query}`));

    it("RF-GAS-54 CA1 a CA3: columnas de paridad, etiquetas y una parte por miembro; fecha civil; fórmulas neutralizadas; comillas RFC 4180; cabeceras de descarga seguras; y lo exportado se vuelve a analizar", async () => {
      const home = await newHome("Exporta");
      const food = await categoryByKey(home, "food");
      const tag = await ana.send("POST", home.E("/tags"), { name: "=etiqueta" });
      expect(tag.status, tag.text).toBe(201);
      await expense(home, ana, {
        description: '=HYPERLINK("http://example.invalid";"pulsa")',
        amountCents: 1000,
        date: daysAgo(2),
        categoryId: food.id,
        notes: "-nota con, coma\ny salto",
        tagIds: [String(tag.json?.["id"])],
        split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 600 }, { memberId: home.m.carlos, value: 400 }] },
      });
      await expense(home, carlos, { description: "Cena", amountCents: 3001, date: daysAgo(1), split: { strategy: "EQUAL", participants: [{ memberId: home.m.dani }, { memberId: home.m.nico }] } });
      // Un gasto de OTRO hogar, que no debe salir.
      const elsewhere = await newHome("Otro hogar exportado");
      await expense(elsewhere, ana, { description: "NO-DEBE-SALIR", amountCents: 4242 });

      const reply = await exportOf(home, carlos);
      expect(reply.status, reply.text).toBe(200);
      expect(reply.headers.get("content-type")).toBe("text/csv;charset=utf-8");
      expect(reply.headers.get("content-disposition")).toBe(`attachment; filename="fogarr-gastos-${today()}.csv"; filename*=UTF-8''fogarr-gastos-${today()}.csv`);
      expect(reply.headers.get("cache-control")).toBe("no-store");
      expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
      expect(reply.text).not.toContain("NO-DEBE-SALIR");
      expect(reply.text.charCodeAt(0)).not.toBe(0xfeff);
      expect(reply.text.endsWith("\r\n")).toBe(true);

      const lines = reply.text.split("\r\n");
      // Las columnas de parte, en orden canónico de miembros y solo de quien tiene parte en algo.
      expect(lines[0]).toBe("fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas,etiquetas,parte_Ana,parte_Dani,parte_Carlos,parte_Nico,comercio,direccion_comercio,nif_comercio,numero_ticket,hora_compra");
      // Más reciente primero; `mi_parte` es la de Carlos, que exporta: 0.00 donde no participa.
      expect(lines[1]).toBe(`${daysAgo(1)},Cena,30.01,${(await categoryByKey(home, "other")).name},Carlos,0.00,,,,15.01,,15.00,,,,,`);
      expect(reply.text).toContain(`${daysAgo(2)},"'=HYPERLINK(""http://example.invalid"";""pulsa"")",10.00,${food.name},Ana,4.00,"'-nota con, coma\ny salto",'=etiqueta,6.00,,4.00,,,,,,\r\n`);
      // Ninguna celda empieza por un carácter de fórmula.
      const parsed = parseCsv(reply.text);
      expect(parsed.delimiter).toBe(",");
      for (const row of parsed.rows) for (const cell of row) expect(cell).not.toMatch(/^[=+\-@\t\r]/);

      // El CSV exportado se puede volver a analizar con el analizador de la importación.
      const mapping = detectMapping(parsed.rows) as CsvMapping;
      expect(mapping).toMatchObject({ firstDataRow: 1, dateColumn: 0, descriptionColumn: 1, amountColumn: 2, dateFormat: "YMD", decimal: "." });
      expect(normalizeBankRows(parsed.rows, mapping).map((row) => [row.date, row.amountCents, row.issue])).toEqual([
        [daysAgo(1), 3001, null],
        [daysAgo(2), 1000, null],
      ]);

      // `mi_parte` depende de quién exporta.
      const asAna = await exportOf(home, ana);
      expect(asAna.text).toContain(`,${food.name},Ana,6.00,`);
    });

    it("RF-GAS-54 CA2, CA4: filtro de fechas (civiles, extremos incluidos), BOM para Excel y liquidaciones confirmadas con la columna `tipo`", async () => {
      const home = await newHome("Exporta opciones");
      await expense(home, ana, { description: "Antiguo", amountCents: 100, date: daysAgo(40) });
      await expense(home, ana, { description: "Borde", amountCents: 200, date: daysAgo(10) });
      await expense(home, ana, { description: "Reciente", amountCents: 300, date: daysAgo(1) });
      const confirmed = await ana.send("POST", home.E("/settlements"), { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 2500, date: daysAgo(5), note: "=nota" });
      expect(confirmed.status, confirmed.text).toBe(201);
      expect(confirmed.json?.["status"]).toBe("CONFIRMED");
      const pending = await carlos.send("POST", home.E("/settlements"), { toMemberId: home.m.dani, amountCents: 999, date: daysAgo(5) });
      expect(pending.json?.["status"]).toBe("PENDING");

      const ranged = await exportOf(home, ana, `?from=${daysAgo(10)}&to=${daysAgo(1)}`);
      expect(ranged.status, ranged.text).toBe(200);
      expect(ranged.text).toContain("Borde");
      expect(ranged.text).toContain("Reciente");
      expect(ranged.text).not.toContain("Antiguo");
      expect(ranged.text).not.toContain("liquidacion");
      expect(ranged.text.split("\r\n")[0]).not.toContain("tipo");

      const bom = await exportOf(home, ana, "?bom=true");
      // `Response.text()` quita la marca: se comprueba en los bytes.
      const raw = await app.request(home.E("/export.csv?bom=true"), { headers: { cookie: ana.cookie, origin: ORIGIN } });
      expect([...new Uint8Array(await raw.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(bom.status).toBe(200);
      const withoutBom = await app.request(home.E("/export.csv"), { headers: { cookie: ana.cookie, origin: ORIGIN } });
      expect([...new Uint8Array(await withoutBom.arrayBuffer()).slice(0, 3)]).toEqual([0x66, 0x65, 0x63]);

      const withSettlements = await exportOf(home, ana, "?includeSettlements=true");
      const lines = withSettlements.text.split("\r\n");
      expect(lines[0]?.endsWith(",tipo,comercio,direccion_comercio,nif_comercio,numero_ticket,hora_compra")).toBe(true);
      expect(lines.filter((line) => line.endsWith(",gasto,,,,,"))).toHaveLength(3);
      // Solo la confirmada (la única que mueve el saldo), con su nota neutralizada.
      expect(lines.filter((line) => line.endsWith(",liquidacion,,,,,"))).toEqual([`${daysAgo(5)},Pago de Carlos a Ana,25.00,Liquidación,Carlos,,'=nota,,,,,,liquidacion,,,,,`]);

      for (const query of ["?from=2024-02-31", "?to=ayer", `?from=${daysAgo(1)}&to=${daysAgo(2)}`]) {
        const invalid = await exportOf(home, ana, query);
        expect([invalid.status, invalid.json?.["code"]], query).toEqual([422, "INVALID_DATE"]);
      }
    });

    it("RF-GAS-54 CA4, RF-GAS-09: exportar funciona en un hogar archivado, en uno «cerrado para liquidar» y en el personal; exige MEMBER; un hogar ajeno responde 404", async () => {
      const home = await newHome("Exporta archivado");
      await expense(home, ana, { description: "Antes de archivar", amountCents: 100 });
      const limited = await exportOf(home, eva);
      expect([limited.status, limited.json?.["code"]]).toEqual([403, "FORBIDDEN"]);
      const outsider = await exportOf(home, berta);
      expect([outsider.status, outsider.json?.["code"]]).toEqual([404, "NOT_FOUND"]);
      expect(outsider.text).not.toContain("Antes de archivar");
      expect((await call("GET", home.E("/export.csv"))).status).toBe(401);

      for (const status of ["SETTLING", "ARCHIVED"] as const) {
        await setStatus(home.id, status);
        const reply = await exportOf(home, carlos);
        expect(reply.status, `${status}: ${reply.text}`).toBe(200);
        expect(reply.text).toContain("Antes de archivar");
        // En un hogar archivado tampoco exporta quien no podría con el hogar activo.
        expect((await exportOf(home, eva)).status, status).toBe(403);
      }

      const personal = await personalHome();
      await expense(personal, ana, { description: "Personal exportado", amountCents: 555 });
      const own = await exportOf(personal, ana, "?includeSettlements=true");
      expect(own.status, own.text).toBe(200);
      expect(own.text).toContain("Personal exportado,5.55,");
      expect(own.text.split("\r\n")[0]).toBe("fecha,descripcion,importe,categoria,pagado_por,mi_parte,notas,etiquetas,parte_Ana,tipo,comercio,direccion_comercio,nif_comercio,numero_ticket,hora_compra");
      expect((await exportOf(personal, berta)).status).toBe(404);
    });

    it("RF-GAS-54: acotada: con más de 50 000 gastos en el rango responde 422 `EXPORT_TOO_LARGE`, y estrechando las fechas exporta", async () => {
      const home = await newHome("Exporta demasiado");
      const other = await categoryByKey(home, "other");
      await bulkExpenses(home, EXPORT_MAX_EXPENSES + 1, (index) => ({ amountCents: 100, date: daysAgo(index % 400), categoryId: other.id }));
      const tooLarge = await exportOf(home, ana);
      expect([tooLarge.status, tooLarge.json?.["code"]]).toEqual([422, "EXPORT_TOO_LARGE"]);
      const narrowed = await exportOf(home, ana, `?from=${daysAgo(9)}&to=${today()}`);
      expect(narrowed.status).toBe(200);
      // 10 días × 126 gastos por día (50 001 entre 400 días, con resto), más cabecera y final.
      expect(narrowed.text.split("\r\n").length - 2).toBe((await listSummary(home, `from=${daysAgo(9)}&to=${today()}`)).count);
    }, 120_000);
  });

  // ------------------------------------------------------------------ Analítica

  describe("analítica", () => {
    it("RF-GAS-55: gasto mensual de los últimos 6 meses (total y mi parte), por categoría, tarjetas y top 5, iguales a la suma del listado y a lo gastado de los presupuestos", async () => {
      const home = await newHome("Analítica");
      const food = await categoryByKey(home, "food");
      const rent = await categoryByKey(home, "rent");
      const month = thisMonth();
      const previous = addMonths(month, -1);
      const old = addMonths(month, -7);
      const equalAll = { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.carlos }] };
      await expense(home, ana, { description: "Alquiler", amountCents: 80_000, date: `${month}-01`, categoryId: rent.id, split: equalAll });
      await expense(home, carlos, { description: "Compra", amountCents: 3_333, date: `${month}-01`, categoryId: food.id, split: equalAll });
      // Sin parte de Ana: su «mi parte» de este gasto es 0 (CA1).
      await expense(home, carlos, { description: "Favor", amountCents: 1_000, date: `${month}-01`, categoryId: food.id, split: { strategy: "EXCLUSIVE", participants: [{ memberId: home.m.dani }] } });
      await expense(home, ana, { description: "Mes pasado", amountCents: 20_000, date: `${previous}-15`, categoryId: food.id, split: equalAll });
      await expense(home, ana, { description: "Fuera de rango", amountCents: 999_999, date: `${old}-10`, categoryId: food.id });

      const view = await summary(home);
      expect(view).toMatchObject({ currency: "EUR", from: addMonths(month, -5), to: month, currentMonth: month, memberId: home.m.ana });
      expect(view.months.map((row) => row.month)).toEqual([-5, -4, -3, -2, -1, 0].map((delta) => addMonths(month, delta)));
      expect(view.months.at(-1)).toEqual({ month, totalCents: 84_333, shareCents: 40_000 + 1_667, count: 3 });
      expect(view.months.at(-2)).toEqual({ month: previous, totalCents: 20_000, shareCents: 10_000, count: 1 });
      expect(view.months.slice(0, 4).every((row) => row.totalCents === 0 && row.shareCents === 0 && row.count === 0)).toBe(true);
      expect(view.categories).toEqual([
        { categoryId: rent.id, totalCents: 80_000, shareCents: 40_000, count: 1 },
        { categoryId: food.id, totalCents: 24_333, shareCents: 11_667, count: 3 },
      ]);
      expect(view).toMatchObject({ totalCents: 104_333, shareCents: 51_667, count: 4, monthlyAverageCents: 17_389 });
      expect(view.month).toEqual({ month, totalCents: 84_333, shareCents: 41_667, count: 3, topCategoryId: rent.id, previousTotalCents: 20_000 });
      expect(view.topExpenses.map((row) => [row.description, row.amountCents])).toEqual([
        ["Alquiler", 80_000],
        ["Mes pasado", 20_000],
        ["Compra", 3_333],
        ["Favor", 1_000],
      ]);

      // Coherencia: cada mes es la suma del listado con el mismo rango, y cada categoría, lo gastado del presupuesto.
      for (const row of view.months) {
        const { from, to } = monthDates(row.month);
        expect(await listSummary(home, `from=${from}&to=${to}`), row.month).toEqual({ count: row.count, totalCents: row.totalCents });
      }
      const budgets = await ana.get(home.E(`/budgets?month=${month}`));
      const unbudgeted = budgets.json?.["unbudgeted"] as Array<{ categoryId: string; spentCents: number }>;
      expect(unbudgeted.find((row) => row.categoryId === rent.id)?.spentCents).toBe(80_000);
      expect(unbudgeted.find((row) => row.categoryId === food.id)?.spentCents).toBe(4_333);

      // Vista de otro miembro: la parte de Dani, que solo tiene el favor.
      const asDani = await summary(home, ana, `?memberId=${home.m.dani}`);
      expect(asDani).toMatchObject({ memberId: home.m.dani, totalCents: 104_333, shareCents: 1_000 });
      // Quien consulta ve por defecto SU parte.
      expect(await summary(home, carlos)).toMatchObject({ memberId: home.m.carlos, shareCents: 51_666 });
    });

    it("RF-GAS-55 CA3: la evolución del saldo acumula el libro por fecha: el último mes coincide con el saldo actual, con gastos y liquidaciones", async () => {
      const home = await newHome("Saldo en el tiempo");
      const month = thisMonth();
      const both = { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.carlos }] };
      // Antes del rango (saldo de apertura): Ana paga 1000 a medias → +500.
      await expense(home, ana, { description: "Apertura", amountCents: 1_000, date: `${addMonths(month, -8)}-10`, split: both });
      await expense(home, ana, { description: "Hace tres meses", amountCents: 4_000, date: `${addMonths(month, -3)}-10`, split: both });
      await expense(home, carlos, { description: "Hace dos meses", amountCents: 600, date: `${addMonths(month, -2)}-10`, split: both });
      // Carlos paga a Ana 700 (la registra Ana: nace confirmada) el mes pasado.
      const paid = await ana.send("POST", home.E("/settlements"), { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 700, date: `${addMonths(month, -1)}-05` });
      expect(paid.json?.["status"]).toBe("CONFIRMED");

      const view = await summary(home);
      expect(view.balance).toEqual([
        { month: addMonths(month, -5), balanceCents: 500 },
        { month: addMonths(month, -4), balanceCents: 500 },
        { month: addMonths(month, -3), balanceCents: 2_500 },
        { month: addMonths(month, -2), balanceCents: 2_200 },
        { month: addMonths(month, -1), balanceCents: 1_500 },
        { month, balanceCents: 1_500 },
      ]);
      const balances = await ana.get(home.E("/balances"));
      const current = listOf<{ memberId: string; balanceCents: number }>(balances, "members").find((row) => row.memberId === home.m.ana)?.balanceCents;
      expect(view.balance.at(-1)?.balanceCents).toBe(current);
      // El saldo de Carlos es el espejo.
      expect((await summary(home, carlos)).balance.at(-1)?.balanceCents).toBe(-1_500);
    });

    it("RF-GAS-55: rango de meses y permisos: LIMITED puede leer; rango inválido 422; un miembro de otro hogar como `memberId` 404; hogar ajeno 404; en el personal no hay saldo", async () => {
      const home = await newHome("Analítica permisos");
      const month = thisMonth();
      await expense(home, ana, { description: "Uno", amountCents: 500, date: `${addMonths(month, -9)}-10` });
      expect((await summary(home, eva)).memberId).toBe(home.m.eva);

      const ranged = await summary(home, ana, `?from=${addMonths(month, -9)}&to=${addMonths(month, -8)}`);
      expect(ranged.months).toEqual([
        { month: addMonths(month, -9), totalCents: 500, shareCents: 125, count: 1 },
        { month: addMonths(month, -8), totalCents: 0, shareCents: 0, count: 0 },
      ]);
      expect(ranged.month).toMatchObject({ month: addMonths(month, -8), totalCents: 0, previousTotalCents: 500, topCategoryId: null });
      // Un solo mes: el total del mes anterior sigue saliendo.
      expect((await summary(home, ana, `?from=${addMonths(month, -8)}&to=${addMonths(month, -8)}`)).month.previousTotalCents).toBe(500);

      for (const query of ["?from=2024-13", "?from=marzo", `?from=${month}&to=${addMonths(month, -1)}`, `?from=${addMonths(month, -24)}&to=${month}`]) {
        const invalid = await ana.get(home.E(`/analytics/summary${query}`));
        expect([invalid.status, invalid.json?.["code"]], query).toEqual([422, "INVALID_MONTH"]);
      }
      const elsewhere = await newHome("Analítica ajena");
      const foreignMember = await ana.get(home.E(`/analytics/summary?memberId=${elsewhere.m.carlos}`));
      expect([foreignMember.status, foreignMember.json?.["code"]]).toEqual([404, "NOT_FOUND"]);
      for (const route of ["/analytics/summary", "/analytics/top-products"]) {
        const outsider = await berta.get(home.E(route));
        expect([outsider.status, outsider.json?.["code"]], route).toEqual([404, "NOT_FOUND"]);
        expect((await call("GET", home.E(route))).status, route).toBe(401);
      }
      // Archivado: la analítica es una lectura.
      await setStatus(home.id, "ARCHIVED");
      expect((await ana.get(home.E("/analytics/summary"))).status).toBe(200);
      expect((await ana.get(home.E("/analytics/top-products"))).status).toBe(200);

      const personal = await personalHome();
      const own = await summary(personal);
      expect(own.balance).toEqual([]);
      expect(own.totalCents).toBe(own.shareCents);
    });

    it("RF-GAS-55, RF-GAS-07 CA1: con 5000 gastos, la analítica sigue siendo igual a la suma del listado, que responde la primera página sin cargar el resto", async () => {
      const home = await newHome("Cinco mil");
      const categories = await categoriesOf(home);
      const month = thisMonth();
      const start = `${addMonths(month, -5)}-01`;
      const span = 150;
      let expected = 0;
      await bulkExpenses(home, 5000, (index) => {
        const amountCents = 100 + ((index * 7919) % 9_901);
        expected += amountCents;
        return { amountCents, date: addToPlainDate(start, { days: index % span }), categoryId: (categories[index % categories.length] as CategoryView).id };
      });
      const page = await ana.get(home.E("/expenses?limit=20"));
      expect(page.status).toBe(200);
      expect(listOf(page, "items").length).toBe(20);
      expect(page.json?.["nextCursor"]).toBeTruthy();
      expect(page.json?.["summary"]).toEqual({ count: 5000, totalCents: expected });

      const view = await summary(home);
      expect(view).toMatchObject({ totalCents: expected, shareCents: expected, count: 5000 });
      const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
      expect(sum(view.months.map((row) => row.totalCents))).toBe(expected);
      expect(sum(view.categories.map((row) => row.totalCents))).toBe(expected);
      expect(sum(view.categories.map((row) => row.count))).toBe(5000);
      for (const row of view.months) {
        const { from, to } = monthDates(row.month);
        expect(await listSummary(home, `from=${from}&to=${to}`), row.month).toEqual({ count: row.count, totalCents: row.totalCents });
      }
      for (const row of view.categories.slice(0, 3)) {
        expect(await listSummary(home, `from=${start}&categoryIds=${row.categoryId}`), row.categoryId).toEqual({ count: row.count, totalCents: row.totalCents });
      }
      expect(view.topExpenses).toHaveLength(5);
      expect(view.topExpenses.map((row) => row.amountCents)).toEqual([...view.topExpenses.map((row) => row.amountCents)].sort((a, b) => b - a));
    }, 120_000);

    it("RF-GAS-55: top de productos de los tickets de los últimos 3 meses, agrupados por descripción normalizada, con total, unidades y precio medio; los descuentos y lo antiguo no cuentan", async () => {
      const home = await newHome("Productos");
      const month = thisMonth();
      const line = (description: string, quantity: string, unitPriceCents: number, totalCents: number) => ({ description, quantity, unitPriceCents, totalCents });
      await expense(home, ana, { description: "Súper A", amountCents: 700, date: `${month}-01`, receipt: { lines: [line("Leche Entera", "2", 100, 200), line("PAN", "1", 150, 150), line("Descuento", "1", -50, -50), line("Plátano", "1.250", 320, 400)] } });
      await expense(home, carlos, { description: "Súper B", amountCents: 410, date: `${addMonths(month, -2)}-03`, receipt: { lines: [line("LECHE  ENTERA", "3", 110, 330), line("platano", "0.250", 320, 80)] } });
      await expense(home, ana, { description: "Antiguo", amountCents: 9_900, date: `${addMonths(month, -3)}-20`, receipt: { lines: [line("Televisor", "1", 9_900, 9_900)] } });

      const reply = await eva.get(home.E("/analytics/top-products"));
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toMatchObject({ currency: "EUR", from: `${addMonths(month, -2)}-01`, to: today(), nextCursor: null });
      expect(reply.json?.["items"]).toEqual([
        { description: "LECHE ENTERA", totalCents: 530, quantity: "5", averagePriceCents: 106, count: 2 },
        { description: "Plátano", totalCents: 480, quantity: "1.5", averagePriceCents: 320, count: 2 },
        { description: "PAN", totalCents: 150, quantity: "1", averagePriceCents: 150, count: 1 },
      ]);
      const wider = await ana.get(home.E("/analytics/top-products?months=4"));
      expect(listOf<{ description: string }>(wider, "items")[0]?.description).toBe("Televisor");
      expect((await ana.get(home.E("/analytics/top-products?months=0"))).status).toBeGreaterThanOrEqual(400);
      expect((await ana.get(home.E("/analytics/top-products?months=13"))).status).toBeGreaterThanOrEqual(400);
    });
  });

  // ------------------------------------------------------------------ Listado

  describe("listado", () => {
    it("RF-GAS-07: filtro por módulo de origen: solo los gastos que proceden de ese módulo, y sin liquidaciones", async () => {
      const home = await newHome("Origen");
      await expense(home, ana, { description: "Normal", amountCents: 100 });
      const fromVehicles = await expense(home, ana, { description: "Combustible", amountCents: 5_000 });
      await integrationDb().updateTable("expenses_expense").set({ originModule: "vehicles", originType: "fuelLog", originId: createId() }).where("id", "=", String(fromVehicles["id"])).execute();
      expect((await ana.send("POST", home.E("/settlements"), { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 10 })).status).toBe(201);

      const all = await ana.get(home.E("/expenses?include=settlements"));
      expect(listOf(all, "items").length).toBe(2);
      expect(listOf(all, "settlements").length).toBe(1);
      const filtered = await ana.get(home.E("/expenses?include=settlements&originModule=vehicles"));
      expect(filtered.status, filtered.text).toBe(200);
      expect(listOf<{ description: string }>(filtered, "items").map((row) => row.description)).toEqual(["Combustible"]);
      expect(filtered.json?.["summary"]).toEqual({ count: 1, totalCents: 5_000 });
      expect(filtered.json?.["settlements"]).toEqual([]);
      expect(listOf(await ana.get(home.E("/expenses?originModule=pets")), "items").length).toBe(0);
    });
  });
});
