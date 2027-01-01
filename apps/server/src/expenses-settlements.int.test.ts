import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, withTriggersDisabled, type FreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";
import { withoutGenerated } from "@/core/testing/generated";

// Liquidaciones de extremo a extremo contra PostgreSQL REAL (docs/spec/02-gastos.md, apartados
// 3.4 y 3.5, y lo que de 3.1 dependía de ellas): el arranque de verdad (`bootstrap` +
// `createApp`) en memoria, sobre una base de datos recién migrada. Cada prueba trabaja en un
// hogar NUEVO, así que no dependen del orden. El aislamiento entre hogares de las rutas de
// liquidaciones lo recorre la batería genérica de `households.int.test.ts`.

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

describe.skipIf(!integrationDatabaseAvailable())("gastos: liquidaciones, saldos proyectados y cronología (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-settlements-"));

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

  interface BalanceRow {
    memberId: string;
    status: string;
    balanceCents: number;
    pendingOutCents: number;
    pendingInCents: number;
    projectedCents: number;
  }
  interface BalancesView {
    members: BalanceRow[];
    plan: Array<{ fromMemberId: string; toMemberId: string; amountCents: number }>;
    myDebts: Array<{ fromMemberId: string; toMemberId: string; amountCents: number }>;
  }

  async function balancesView(home: Home, user: User = ana): Promise<BalancesView> {
    const reply = await user.get(home.E("/balances"));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as BalancesView;
  }
  /** Saldos distintos de cero, por miembro. */
  async function balances(home: Home): Promise<Record<string, number>> {
    return Object.fromEntries((await balancesView(home)).members.filter((row) => row.balanceCents !== 0).map((row) => [row.memberId, row.balanceCents]));
  }
  const planOf = (view: BalancesView) => view.plan.map((payment) => [payment.fromMemberId, payment.toMemberId, payment.amountCents]);

  async function expense(home: Home, user: User, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await user.send("POST", home.E("/expenses"), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as Record<string, unknown>;
  }
  /** Un gasto que deja a `debtor` debiendo `cents` a `payer`. */
  const owe = (home: Home, debtor: string, payer: string, cents: number) =>
    expense(home, ana, { description: "Deuda", amountCents: cents, paidByMemberId: payer, split: { strategy: "EXCLUSIVE", participants: [{ memberId: debtor }] } });

  async function settle(home: Home, user: User, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await user.send("POST", home.E("/settlements"), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as Record<string, unknown>;
  }
  const act = (home: Home, user: User, id: unknown, action: "confirm" | "reject" | "cancel" | "void", body: Record<string, unknown> = {}) =>
    user.send("POST", home.E(`/settlements/${String(id)}/${action}`), body);

  /** Los avisos de pagos: el de cada gasto que siembra una prueba se prueba en `expenses-created-notice`. */
  async function notificationsOf(home: Home, user: User): Promise<Array<Record<string, unknown>>> {
    const reply = await user.get(H(home.id, "/notifications?limit=100"));
    expect(reply.status, reply.text).toBe(200);
    return ((reply.json?.["items"] ?? []) as Array<Record<string, unknown>>).filter((item) => item["type"] !== "expenses.expense.created");
  }
  async function activityOf(home: Home, entityId: string): Promise<Array<Record<string, unknown>>> {
    const reply = await ana.get(H(home.id, "/activity?limit=100"));
    expect(reply.status, reply.text).toBe(200);
    return ((reply.json?.["items"] ?? []) as Array<Record<string, unknown>>).filter((item) => (item["ref"] as { entityId?: string } | null)?.entityId === entityId);
  }

  /**
   * Invariantes del apartado 4.4, comprobadas sobre la base de datos del hogar:
   *  2. Cada asiento suma cero, y por tanto la suma de saldos es cero.
   *  3. Toda liquidación CONFIRMED tiene `settlement:<id>:confirm`; toda VOIDED, además,
   *     `settlement:<id>:void`; las demás, ninguno.
   *  y RF-GAS-34 CA5: el saldo de la API coincide con la fórmula directa
   *  Σ pagado − Σ partes ± liquidaciones confirmadas; los proyectados también suman cero.
   */
  async function assertInvariants(home: Home): Promise<void> {
    const db = integrationDb();
    // `fogarr verify-ledger` regenera el libro desde partes y liquidaciones: debe coincidir con el publicado.
    expect(await verifyHouseholdLedger(db, home.id)).toEqual([]);
    const expenses = await db.selectFrom("expenses_expense").select(["id", "amountCents", "paidByMemberId"]).where("householdId", "=", home.id).execute();
    const splits = await db.selectFrom("expenses_split").select(["expenseId", "memberId", "amountCents"]).where("householdId", "=", home.id).execute();
    const settlements = await db.selectFrom("expenses_settlement").select(["id", "fromMemberId", "toMemberId", "amountCents", "status", "date"]).where("householdId", "=", home.id).execute();
    const transactions = await db.selectFrom("expenses_ledger_transaction").select(["id", "kind", "dedupeKey", "settlementId", "expenseId", "amountCents", "postedDate"]).where("householdId", "=", home.id).execute();
    const entries = await db
      .selectFrom("expenses_ledger_entry")
      .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
      .select(["expenses_ledger_entry.transactionId", "expenses_ledger_account.memberId", "expenses_ledger_entry.amountCents"])
      .where("expenses_ledger_entry.householdId", "=", home.id)
      .execute();

    for (const transaction of transactions) {
      const own = entries.filter((entry) => entry.transactionId === transaction.id);
      expect(own.reduce((sum, entry) => sum + entry.amountCents, 0), `asiento ${transaction.dedupeKey}`).toBe(0);
    }
    const expected = new Map<string, number>();
    const add = (memberId: string, cents: number) => expected.set(memberId, (expected.get(memberId) ?? 0) + cents);
    for (const item of expenses) {
      add(item.paidByMemberId, item.amountCents);
      for (const part of splits.filter((split) => split.expenseId === item.id)) add(part.memberId, -part.amountCents);
    }
    for (const settlement of settlements) {
      const keys = transactions.filter((transaction) => transaction.settlementId === settlement.id).map((transaction) => `${transaction.kind}:${transaction.dedupeKey}`).sort();
      const confirm = `SETTLEMENT:settlement:${settlement.id}:confirm`;
      const voided = `SETTLEMENT_VOID:settlement:${settlement.id}:void`;
      expect(keys, `asientos de la liquidación ${settlement.status}`).toEqual(settlement.status === "CONFIRMED" ? [confirm] : settlement.status === "VOIDED" ? [confirm, voided].sort() : []);
      for (const transaction of transactions.filter((candidate) => candidate.settlementId === settlement.id)) {
        expect(transaction.amountCents).toBe(settlement.amountCents);
        expect(transaction.postedDate).toBe(settlement.date);
        expect(transaction.expenseId).toBeNull();
      }
      if (settlement.status === "CONFIRMED") {
        add(settlement.fromMemberId, settlement.amountCents);
        add(settlement.toMemberId, -settlement.amountCents);
      }
    }
    const view = await balancesView(home);
    expect(view.members.reduce((sum, row) => sum + row.balanceCents, 0), "Σ saldos").toBe(0);
    expect(view.members.reduce((sum, row) => sum + row.projectedCents, 0), "Σ proyectados").toBe(0);
    const fromApi = new Map(view.members.map((row) => [row.memberId, row.balanceCents]));
    for (const [memberId, cents] of expected) expect(fromApi.get(memberId) ?? 0, `saldo de ${memberId}`).toBe(cents);
    for (const [memberId, cents] of fromApi) expect(cents, `saldo de ${memberId}`).toBe(expected.get(memberId) ?? 0);
    // El plan deja a cero los saldos proyectados.
    const after = new Map(view.members.map((row) => [row.memberId, row.projectedCents]));
    for (const payment of view.plan) {
      after.set(payment.fromMemberId, (after.get(payment.fromMemberId) ?? 0) + payment.amountCents);
      after.set(payment.toMemberId, (after.get(payment.toMemberId) ?? 0) - payment.amountCents);
    }
    expect([...after.values()].every((value) => value === 0), "el plan salda los proyectados").toBe(true);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_settlements");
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

  // ------------------------------------------------------------------ 3.5 Liquidaciones

  describe("declarar, confirmar y rechazar", () => {
    it("RF-GAS-37, RF-GAS-35 CA4, RF-GAS-36: el deudor declara un pago; nace PENDING con su id, no mueve el saldo, aparece como pendiente junto al saldo y sale del plan", async () => {
      const home = await newHome("Declarar");
      await owe(home, home.m.carlos, home.m.ana, 5000);
      expect(planOf(await balancesView(home))).toEqual([[home.m.carlos, home.m.ana, 5000]]);

      // CA3: la respuesta trae la liquidación creada, con su id. Por defecto: paga quien llama, hoy, en efectivo.
      const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 3000 });
      expect(settlement).toMatchObject({
        fromMemberId: home.m.carlos,
        toMemberId: home.m.ana,
        amountCents: 3000,
        currency: "EUR",
        date: today(),
        method: "CASH",
        status: "PENDING",
        note: null,
        rejectionReason: null,
        createdByMemberId: home.m.carlos,
        resolvedByMemberId: null,
        resolvedAt: null,
        can: { update: true, cancel: true, confirm: false, reject: false, void: false },
      });
      expect(String(settlement["id"]).length).toBeGreaterThan(10);

      // No mueve el saldo; lo pendiente va junto a cada saldo y el plan usa el proyectado.
      const view = await balancesView(home);
      const row = (memberId: string) => view.members.find((candidate) => candidate.memberId === memberId);
      expect(row(home.m.carlos)).toMatchObject({ balanceCents: -5000, pendingOutCents: 3000, pendingInCents: 0, projectedCents: -2000 });
      expect(row(home.m.ana)).toMatchObject({ balanceCents: 5000, pendingOutCents: 0, pendingInCents: 3000, projectedCents: 2000 });
      expect(planOf(view)).toEqual([[home.m.carlos, home.m.ana, 2000]]);
      // RF-GAS-36 CA5: «Mis deudas» es la parte del plan en la que quien consulta es el deudor.
      expect((await balancesView(home, carlos)).myDebts).toEqual([{ fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 2000 }]);
      expect((await balancesView(home, ana)).myDebts).toEqual([]);
      expect(await integrationDb().selectFrom("expenses_ledger_transaction").select("id").where("householdId", "=", home.id).where("kind", "<>", "EXPENSE").execute()).toEqual([]);

      // CA1: se puede pagar de más: el plan propone devolver la diferencia.
      await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 4000, method: "BIZUM", date: addToPlainDate(today(), { days: -1 }), note: "  El resto y algo más  " });
      expect(planOf(await balancesView(home))).toEqual([[home.m.ana, home.m.carlos, 2000]]);
      await assertInvariants(home);
    });

    it("RF-GAS-37 CA2 y CA5: saldar con uno mismo, un importe 0 y cada dato no válido responden 422 con su código y no dejan nada escrito", async () => {
      const home = await newHome("Validación");
      const base = { toMemberId: home.m.ana, amountCents: 1000 };
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ ...base, toMemberId: home.m.carlos }, "SETTLEMENT_SELF"],
        [{ ...base, fromMemberId: home.m.ana }, "SETTLEMENT_SELF"],
        [{ ...base, amountCents: 0 }, "INVALID_AMOUNT"],
        [{ ...base, amountCents: -5 }, "INVALID_AMOUNT"],
        [{ ...base, amountCents: 10.5 }, "INVALID_AMOUNT"],
        [{ ...base, amountCents: 100_000_000 }, "INVALID_AMOUNT"],
        [{ ...base, date: "2026-02-30" }, "INVALID_DATE"],
        [{ ...base, date: addToPlainDate(today(), { days: 2 }) }, "INVALID_DATE"],
        [{ ...base, method: "PAYPAL" }, "INVALID_METHOD"],
        [{ ...base, note: "x".repeat(501) }, "INVALID_NOTE"],
        [{ ...base, toMemberId: createId() }, "SETTLEMENT_MEMBER_INVALID"],
      ];
      for (const [body, code] of cases) {
        const reply = await carlos.send("POST", home.E("/settlements"), body);
        expect(reply.status, `${code}: ${reply.text}`).toBe(422);
        expect(reply.json?.["code"], JSON.stringify(body)).toBe(code);
      }
      // El texto del error llega traducido.
      expect((await carlos.send("POST", home.E("/settlements"), { ...base, toMemberId: home.m.carlos })).json?.["message"]).toBe("No se puede saldar con uno mismo");
      expect((await ana.get(home.E("/settlements"))).json).toEqual({ items: [], nextCursor: null });
      expect(await integrationDb().selectFrom("core_activity").select("id").where("householdId", "=", home.id).where("refType", "=", "settlement").execute()).toEqual([]);
    });

    it("RF-GAS-38, RF-GAS-34: solo el receptor confirma (otro → 403); al confirmar se publica el asiento settlement:<id>:confirm (deudor +importe, receptor −importe) y el saldo cambia", async () => {
      const home = await newHome("Confirmar");
      await owe(home, home.m.carlos, home.m.ana, 5000);
      const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 5000 });
      const id = String(settlement["id"]);
      expect(await balances(home)).toEqual({ [home.m.ana]: 5000, [home.m.carlos]: -5000 });

      // CA1: ni el deudor, ni un tercero, ni un administrador (el receptor tiene cuenta y sigue en el hogar).
      for (const user of [carlos, eva, dani]) {
        const reply = await act(home, user, id, "confirm");
        expect(reply.status, `${user.name}: ${reply.text}`).toBe(403);
        expect((await act(home, user, id, "reject")).status, user.name).toBe(403);
      }
      expect((await ana.get(home.E(`/settlements/${id}`))).json).toMatchObject({ status: "PENDING", can: { confirm: true, reject: true, update: true, cancel: true, void: false } });

      const confirmed = await act(home, ana, id, "confirm");
      expect(confirmed.status, confirmed.text).toBe(200);
      expect(confirmed.json).toMatchObject({ status: "CONFIRMED", resolvedByMemberId: home.m.ana, can: { confirm: false, reject: false, update: false, cancel: false, void: true } });
      expect(typeof confirmed.json?.["resolvedAt"]).toBe("string");

      // CA4: ahora sí cambia el saldo, que queda a cero.
      expect(await balances(home)).toEqual({});
      expect(planOf(await balancesView(home))).toEqual([]);
      const transaction = await integrationDb().selectFrom("expenses_ledger_transaction").select(["id", "kind", "dedupeKey", "amountCents", "postedDate"]).where("settlementId", "=", id).executeTakeFirstOrThrow();
      expect(transaction).toMatchObject({ kind: "SETTLEMENT", dedupeKey: `settlement:${id}:confirm`, amountCents: 5000, postedDate: today() });
      const entries = await integrationDb()
        .selectFrom("expenses_ledger_entry")
        .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
        .select(["expenses_ledger_account.memberId", "expenses_ledger_entry.amountCents"])
        .where("expenses_ledger_entry.transactionId", "=", transaction.id)
        .execute();
      expect(Object.fromEntries(entries.map((entry) => [entry.memberId, entry.amountCents]))).toEqual({ [home.m.carlos]: 5000, [home.m.ana]: -5000 });

      // Resuelta: ya no se confirma, rechaza, edita ni cancela (RF-GAS-39 CA1).
      for (const [user, request] of [
        [ana, () => act(home, ana, id, "confirm")],
        [ana, () => act(home, ana, id, "reject")],
        [carlos, () => act(home, carlos, id, "cancel")],
        [carlos, () => carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 1 })],
      ] as const) {
        const reply = await request();
        expect(reply.status, `${user.name}: ${reply.text}`).toBe(409);
        expect(reply.json?.["code"]).toBe("SETTLEMENT_NOT_PENDING");
      }
      await assertInvariants(home);
    });

    it("RF-GAS-38 CA3 y CA4: el receptor rechaza con un motivo opcional; una rechazada no mueve el saldo ni queda pendiente", async () => {
      const home = await newHome("Rechazar");
      await owe(home, home.m.carlos, home.m.ana, 2000);
      const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 2000 });
      const tooLong = await act(home, ana, settlement["id"], "reject", { reason: "x".repeat(501) });
      expect([tooLong.status, tooLong.json?.["code"]]).toEqual([422, "INVALID_REASON"]);
      const rejected = await act(home, ana, settlement["id"], "reject", { reason: " No me ha llegado " });
      expect(rejected.status, rejected.text).toBe(200);
      expect(rejected.json).toMatchObject({ status: "REJECTED", rejectionReason: "No me ha llegado", resolvedByMemberId: home.m.ana });

      const view = await balancesView(home);
      expect(view.members.find((row) => row.memberId === home.m.carlos)).toMatchObject({ balanceCents: -2000, pendingOutCents: 0, projectedCents: -2000 });
      expect(planOf(view)).toEqual([[home.m.carlos, home.m.ana, 2000]]);
      // Sin motivo también vale.
      const other = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 });
      expect((await act(home, ana, other["id"], "reject")).json).toMatchObject({ status: "REJECTED", rejectionReason: null });
      await assertInvariants(home);
    });

    it("RF-GAS-38 CA2: dos confirmaciones simultáneas: una gana y la otra recibe 409; hay un solo asiento", async () => {
      const home = await newHome("Carrera de confirmación");
      await owe(home, home.m.carlos, home.m.ana, 4000);
      for (let round = 0; round < 5; round += 1) {
        const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 });
        const replies = await Promise.all([act(home, ana, settlement["id"], "confirm"), act(home, ana, settlement["id"], "confirm"), act(home, ana, settlement["id"], "confirm")]);
        expect(replies.map((reply) => reply.status).sort(), replies.map((reply) => reply.text).join(" | ")).toEqual([200, 409, 409]);
        expect(replies.filter((reply) => reply.status === 409).every((reply) => reply.json?.["code"] === "SETTLEMENT_NOT_PENDING")).toBe(true);
        const transactions = await integrationDb().selectFrom("expenses_ledger_transaction").select("id").where("settlementId", "=", String(settlement["id"])).execute();
        expect(transactions).toHaveLength(1);
      }
      expect(await balances(home)).toEqual({ [home.m.ana]: 3500, [home.m.carlos]: -3500 });
      await assertInvariants(home);
    });

    it("RF-GAS-38 CA2, RF-GAS-39: confirmar y cancelar (o rechazar, o editar) a la vez: gana una sola transición y el libro corresponde al estado final", async () => {
      const home = await newHome("Carrera de confirmar y cancelar");
      await owe(home, home.m.carlos, home.m.ana, 10_000);
      const outcomes = new Set<string>();
      for (let round = 0; round < 8; round += 1) {
        const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 });
        const id = String(settlement["id"]);
        const [confirm, cancel, reject, edit] = await Promise.all([
          act(home, ana, id, "confirm"),
          act(home, carlos, id, "cancel"),
          act(home, ana, id, "reject"),
          carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 250 }),
        ]);
        // De las tres transiciones, exactamente una; las otras, 409.
        const transitions = [confirm, cancel, reject];
        expect(transitions.filter((reply) => reply.status === 200), transitions.map((reply) => reply.text).join(" | ")).toHaveLength(1);
        expect(transitions.filter((reply) => reply.status === 409)).toHaveLength(2);
        expect([200, 409]).toContain(edit.status);
        const final = (await ana.get(home.E(`/settlements/${id}`))).json as Record<string, unknown>;
        expect(final["status"]).toBe(confirm.status === 200 ? "CONFIRMED" : cancel.status === 200 ? "CANCELLED" : "REJECTED");
        outcomes.add(String(final["status"]));
        // El asiento, si lo hay, lleva el importe con el que quedó la liquidación.
        const transactions = await integrationDb().selectFrom("expenses_ledger_transaction").select("amountCents").where("settlementId", "=", id).execute();
        expect(transactions.map((transaction) => transaction.amountCents)).toEqual(final["status"] === "CONFIRMED" ? [final["amountCents"]] : []);
      }
      expect(outcomes.size).toBeGreaterThanOrEqual(1);
      await assertInvariants(home);
    });

    it("RF-GAS-37 CA1, RF-GAS-35 CA1: dos liquidaciones simultáneas del mismo saldo se registran las dos (el importe es libre); el libro cuadra y el plan propone devolver lo pagado de más", async () => {
      const home = await newHome("Dos pagos a la vez");
      await owe(home, home.m.carlos, home.m.ana, 3000);
      // «Me han pagado» dos veces a la vez (nacen confirmadas): dos asientos, cada uno con su clave.
      const replies = await Promise.all([
        ana.send("POST", home.E("/settlements"), { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 3000 }),
        ana.send("POST", home.E("/settlements"), { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 3000 }),
      ]);
      expect(replies.map((reply) => reply.status), replies.map((reply) => reply.text).join(" | ")).toEqual([201, 201]);
      expect(new Set(replies.map((reply) => reply.json?.["id"])).size).toBe(2);
      expect(await balances(home)).toEqual({ [home.m.ana]: -3000, [home.m.carlos]: 3000 });
      expect(planOf(await balancesView(home))).toEqual([[home.m.ana, home.m.carlos, 3000]]);
      // Y dos declaraciones simultáneas del deudor quedan las dos pendientes.
      const pending = await Promise.all([settle(home, ana, { toMemberId: home.m.carlos, amountCents: 3000 }), settle(home, ana, { toMemberId: home.m.carlos, amountCents: 3000 })]);
      expect(pending.map((item) => item["status"])).toEqual(["PENDING", "PENDING"]);
      expect((await balancesView(home)).members.find((row) => row.memberId === home.m.ana)).toMatchObject({ balanceCents: -3000, pendingOutCents: 6000, projectedCents: 3000 });
      await assertInvariants(home);
    });

    it("RF-GAS-35 CA4, RF-GAS-36 (una sola instantánea): mientras se confirman pagos pendientes, cada lectura de saldos ve el libro y lo pendiente del mismo instante; lo proyectado y el plan no cambian", async () => {
      const home = await newHome("Saldos en una instantánea");
      await owe(home, home.m.carlos, home.m.ana, 6000);
      const ids: string[] = [];
      for (let index = 0; index < 20; index += 1) ids.push(String((await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 }))["id"]));
      const projectedOf = (view: BalancesView) => Object.fromEntries(view.members.filter((row) => row.projectedCents !== 0).map((row) => [row.memberId, row.projectedCents]));
      const before = await balancesView(home);
      expect(projectedOf(before)).toEqual({ [home.m.ana]: 4000, [home.m.carlos]: -4000 });
      expect(planOf(before)).toEqual([[home.m.carlos, home.m.ana, 4000]]);

      // Confirmar un pendiente mueve el saldo y quita lo pendiente en la MISMA transacción: lo
      // proyectado no cambia. Una lectura que mezclara dos instantes (libro antes, pendientes
      // después, o al revés) contaría ese pago dos veces o ninguna.
      let confirming = true;
      const confirmAll = (async () => {
        try {
          for (const id of ids) expect((await act(home, ana, id, "confirm")).status).toBe(200);
        } finally {
          confirming = false;
        }
      })();
      const views: BalancesView[] = [];
      while (confirming) views.push(...(await Promise.all([balancesView(home), balancesView(home, carlos), balancesView(home, dani)])));
      await confirmAll;
      expect(views.length).toBeGreaterThan(0);
      for (const view of views) {
        expect(projectedOf(view)).toEqual({ [home.m.ana]: 4000, [home.m.carlos]: -4000 });
        expect(planOf(view)).toEqual([[home.m.carlos, home.m.ana, 4000]]);
        const carlosRow = view.members.find((row) => row.memberId === home.m.carlos);
        // Lo confirmado y lo pendiente suman siempre los 20 pagos: ni dos veces ni ninguna.
        expect((carlosRow?.balanceCents ?? 0) + 6000 + (carlosRow?.pendingOutCents ?? 0)).toBe(2000);
        expect(view.members.reduce((total, row) => total + row.balanceCents, 0)).toBe(0);
      }
      expect(await balances(home)).toEqual({ [home.m.ana]: 4000, [home.m.carlos]: -4000 });
      await assertInvariants(home);
    });

    it("RF-GAS-35 CA1 (libro que no cuadra): si los saldos no suman cero, la lectura de saldos responde 500 LEDGER_INCONSISTENT con su texto, no un error genérico ni un plan", async () => {
      const home = await newHome("Libro corrupto");
      await owe(home, home.m.carlos, home.m.ana, 1000);
      // Solo una edición a mano de la base de datos puede romper el invariante 2 (§4.4), y
      // desde la migración `expenses/0009` ni eso sin desactivar antes su disparador: es lo
      // que queda de un libro anterior a esa migración.
      const entry = await integrationDb()
        .selectFrom("expenses_ledger_entry")
        .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
        .select("expenses_ledger_entry.id")
        .where("expenses_ledger_entry.householdId", "=", home.id)
        .where("expenses_ledger_account.memberId", "=", home.m.ana)
        .executeTakeFirstOrThrow();
      await withTriggersDisabled("expenses_ledger_entry", ["expenses_ledger_entry_balanced"], async (trx) => {
        await trx.updateTable("expenses_ledger_entry").set({ amountCents: 1001 }).where("id", "=", entry.id).execute();
      });
      const reply = await ana.get(home.E("/balances"));
      expect(reply.status, reply.text).toBe(500);
      expect(reply.json).toMatchObject({ code: "LEDGER_INCONSISTENT", message: expect.stringContaining("no cuadran") });
      expect(withoutGenerated(reply.text)).not.toContain("1001");
    });
  });

  describe("editar, cancelar y anular", () => {
    it("RF-GAS-39: mientras está pendiente se cambian importe, método, fecha y nota, o se cancela; pueden el deudor, quien la registró y un administrador, no el receptor ni un tercero", async () => {
      const home = await newHome("Editar");
      await owe(home, home.m.carlos, home.m.eva, 5000);
      // CA2: un administrador registra un pago de Carlos a Eva (los dos con cuenta): queda pendiente.
      const settlement = await settle(home, dani, { fromMemberId: home.m.carlos, toMemberId: home.m.eva, amountCents: 5000 });
      const id = String(settlement["id"]);
      expect(settlement).toMatchObject({ status: "PENDING", createdByMemberId: home.m.dani });

      // El receptor (Eva) y un tercero (Ana es OWNER y sí puede; se prueba con otro miembro corriente).
      const stranger = await createUser(`Zoe${createId().slice(0, 6)}`);
      await join(home.id, "Zoe", "MEMBER", stranger);
      for (const user of [eva, stranger]) {
        expect((await user.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 1 })).status, user.name).toBe(403);
        expect((await act(home, user, id, "cancel")).status, user.name).toBe(403);
      }
      expect((await eva.get(home.E(`/settlements/${id}`))).json).toMatchObject({ can: { update: false, cancel: false, confirm: true, reject: true } });

      // El deudor corrige el importe; el administrador, el método y la fecha.
      const yesterday = addToPlainDate(today(), { days: -1 });
      const byDebtor = await carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 4500, note: "Parte en mano" });
      expect(byDebtor.status, byDebtor.text).toBe(200);
      expect(byDebtor.json).toMatchObject({ amountCents: 4500, note: "Parte en mano", status: "PENDING" });
      const byAdmin = await dani.send("PATCH", home.E(`/settlements/${id}`), { method: "TRANSFER", date: yesterday });
      expect(byAdmin.json).toMatchObject({ amountCents: 4500, method: "TRANSFER", date: yesterday });
      expect((await carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 0 })).json?.["code"]).toBe("INVALID_AMOUNT");
      expect((await balancesView(home)).members.find((row) => row.memberId === home.m.carlos)).toMatchObject({ balanceCents: -5000, pendingOutCents: 4500 });

      // Cancelar: deja de estar pendiente y no mueve nada. Después, 409 (CA1).
      const cancelled = await act(home, carlos, id, "cancel");
      expect(cancelled.json).toMatchObject({ status: "CANCELLED", resolvedByMemberId: home.m.carlos });
      expect((await balancesView(home)).members.find((row) => row.memberId === home.m.carlos)).toMatchObject({ balanceCents: -5000, pendingOutCents: 0 });
      const late = await dani.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 10 });
      expect([late.status, late.json?.["code"]]).toEqual([409, "SETTLEMENT_NOT_PENDING"]);
      expect((await act(home, eva, id, "confirm")).json?.["code"]).toBe("SETTLEMENT_NOT_PENDING");
      await assertInvariants(home);
    });

    it("RF-GAS-40, RF-GAS-34 CA3: el receptor o un administrador anulan una confirmada; los saldos vuelven a ser los de antes de confirmar y los dos asientos quedan en el libro", async () => {
      const home = await newHome("Anular");
      await owe(home, home.m.carlos, home.m.eva, 5000);
      const before = await balances(home);
      const settlement = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 5000 });
      const id = String(settlement["id"]);

      // Una pendiente no se anula.
      const early = await act(home, eva, id, "void");
      expect([early.status, early.json?.["code"]]).toEqual([409, "SETTLEMENT_NOT_CONFIRMED"]);
      expect((await act(home, eva, id, "confirm")).status).toBe(200);
      expect(await balances(home)).toEqual({});

      // Ni el deudor ni un miembro corriente la anulan.
      expect((await act(home, carlos, id, "void")).status).toBe(403);
      const voided = await act(home, eva, id, "void");
      expect(voided.status, voided.text).toBe(200);
      expect(voided.json).toMatchObject({ status: "VOIDED", resolvedByMemberId: home.m.eva, can: { update: false, cancel: false, confirm: false, reject: false, void: false } });
      expect(await balances(home)).toEqual(before);
      const keys = await integrationDb().selectFrom("expenses_ledger_transaction").select(["kind", "dedupeKey"]).where("settlementId", "=", id).orderBy("kind").execute();
      expect(keys).toEqual([
        { kind: "SETTLEMENT", dedupeKey: `settlement:${id}:confirm` },
        { kind: "SETTLEMENT_VOID", dedupeKey: `settlement:${id}:void` },
      ]);
      // Anulada es final.
      const again = await act(home, eva, id, "void");
      expect([again.status, again.json?.["code"]]).toEqual([409, "SETTLEMENT_NOT_CONFIRMED"]);

      // Un administrador anula la de otros; dos anulaciones a la vez dejan un solo asiento inverso.
      const second = await settle(home, eva, { fromMemberId: home.m.carlos, toMemberId: home.m.eva, amountCents: 1200 });
      expect(second["status"]).toBe("CONFIRMED");
      const race = await Promise.all([act(home, dani, second["id"], "void"), act(home, eva, second["id"], "void")]);
      expect(race.map((reply) => reply.status).sort()).toEqual([200, 409]);
      expect(await balances(home)).toEqual(before);
      await assertInvariants(home);
    });
  });

  describe("pagos registrados por el receptor o por un administrador", () => {
    it("RF-GAS-41: «Me han pagado» nace CONFIRMED y mueve el saldo; guarda quién la registró y quién la resolvió", async () => {
      const home = await newHome("Me han pagado");
      await owe(home, home.m.carlos, home.m.ana, 4000);
      const settlement = await settle(home, ana, { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 4000, method: "BIZUM" });
      expect(settlement).toMatchObject({ status: "CONFIRMED", method: "BIZUM", createdByMemberId: home.m.ana, resolvedByMemberId: home.m.ana });
      expect(await balances(home)).toEqual({});
      await assertInvariants(home);
    });

    it("RF-GAS-41, RF-GAS-18 CA3: un administrador registra un pago entre otros dos (PENDING, o CONFIRMED si el receptor no tiene cuenta) y confirma en nombre de un miembro sin cuenta; un miembro corriente, no", async () => {
      const home = await newHome("Terceros");
      await owe(home, home.m.carlos, home.m.nico, 3000);
      await owe(home, home.m.nico, home.m.eva, 1000);

      // Entre terceros hace falta `expenses.settlement.manage`.
      const denied = await carlos.send("POST", home.E("/settlements"), { fromMemberId: home.m.eva, toMemberId: home.m.dani, amountCents: 100 });
      expect(denied.status, denied.text).toBe(403);

      // El receptor no tiene cuenta: registrada por un administrador nace confirmada.
      const toChild = await settle(home, dani, { fromMemberId: home.m.carlos, toMemberId: home.m.nico, amountCents: 1000 });
      expect(toChild).toMatchObject({ status: "CONFIRMED", createdByMemberId: home.m.dani, resolvedByMemberId: home.m.dani });
      // El receptor tiene cuenta: queda pendiente hasta que confirme, aunque el deudor no tenga cuenta.
      const fromChild = await settle(home, dani, { fromMemberId: home.m.nico, toMemberId: home.m.eva, amountCents: 1000 });
      expect(fromChild).toMatchObject({ status: "PENDING", can: { confirm: false, update: true, cancel: true } });
      expect((await act(home, eva, fromChild["id"], "confirm")).status).toBe(200);

      // El deudor declara su pago a un miembro sin cuenta: pendiente; un miembro corriente no lo
      // confirma, un administrador sí, en su nombre.
      const declared = await settle(home, carlos, { toMemberId: home.m.nico, amountCents: 2000 });
      expect(declared).toMatchObject({ status: "PENDING", can: { confirm: false } });
      expect((await act(home, carlos, declared["id"], "confirm")).status).toBe(403);
      expect((await dani.get(home.E(`/settlements/${String(declared["id"])}`))).json).toMatchObject({ can: { confirm: true, reject: true } });
      const confirmed = await act(home, dani, declared["id"], "confirm");
      expect(confirmed.json).toMatchObject({ status: "CONFIRMED", createdByMemberId: home.m.carlos, resolvedByMemberId: home.m.dani });
      expect(await balances(home)).toEqual({});
      await assertInvariants(home);
    });

    it("RF-GAS-41, RF-GAS-35 CA2: con un ex miembro con saldo se puede saldar: quien cobra registra su pago, y un administrador confirma en su nombre lo que se le paga", async () => {
      const home = await newHome("Ex miembro");
      const gus = await createUser(`Gus${createId().slice(0, 6)}`);
      const gone = await join(home.id, "Gus", "MEMBER", gus);
      await owe(home, gone, home.m.carlos, 2500);
      await owe(home, home.m.eva, gone, 700);
      await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", gone).execute();
      const view = await balancesView(home);
      expect(view.members.find((row) => row.memberId === gone)).toMatchObject({ status: "FORMER", balanceCents: -1800 });

      // Un ex miembro no tiene acceso, aunque figure en los pagos.
      expect((await gus.get(home.E("/settlements"))).status).toBe(404);
      // Gus pagó a Carlos antes de irse: lo registra quien cobra.
      expect(await settle(home, carlos, { fromMemberId: gone, toMemberId: home.m.carlos, amountCents: 2500 })).toMatchObject({ status: "CONFIRMED" });
      // Eva paga a Gus: pendiente, y solo un administrador confirma en su nombre.
      const toGone = await settle(home, eva, { toMemberId: gone, amountCents: 700 });
      expect(toGone).toMatchObject({ status: "PENDING" });
      // Con un pago pendiente sigue apareciendo aunque... su saldo no es cero todavía.
      expect((await act(home, carlos, toGone["id"], "confirm")).status).toBe(403);
      expect((await act(home, dani, toGone["id"], "confirm")).json).toMatchObject({ status: "CONFIRMED", resolvedByMemberId: home.m.dani });
      // Saldado: el ex miembro desaparece de los saldos.
      expect((await balancesView(home)).members.map((row) => row.memberId)).not.toContain(gone);
      await assertInvariants(home);
    });
  });

  describe("historial, cronología y efectos sobre los gastos", () => {
    it("RF-GAS-43: historial por fecha descendente, paginado y filtrable por estado; el detalle trae importe, estado, de/para, fecha, método, quién registró y quién resolvió, sin «gastos cubiertos»", async () => {
      const home = await newHome("Historial");
      const day = (offset: number) => addToPlainDate(today(), { days: offset });
      const first = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100, date: day(-3) });
      const second = await settle(home, ana, { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 200, date: day(-1), method: "TRANSFER" });
      const third = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 300, date: day(-2) });
      await act(home, eva, third["id"], "reject", { reason: "No" });

      const all = await ana.get(home.E("/settlements"));
      const ids = (reply: Reply) => ((reply.json?.["items"] ?? []) as Array<{ id: string }>).map((item) => item.id);
      expect(ids(all)).toEqual([second["id"], third["id"], first["id"]]);
      expect(all.json?.["nextCursor"]).toBeNull();

      // Paginado por cursor.
      const page1 = await ana.get(home.E("/settlements?limit=2"));
      expect(ids(page1)).toEqual([second["id"], third["id"]]);
      const page2 = await ana.get(home.E(`/settlements?limit=2&cursor=${String(page1.json?.["nextCursor"])}`));
      expect(ids(page2)).toEqual([first["id"]]);
      expect(page2.json?.["nextCursor"]).toBeNull();

      // Por estado, uno o varios.
      expect(ids(await ana.get(home.E("/settlements?status=PENDING")))).toEqual([first["id"]]);
      expect(ids(await ana.get(home.E("/settlements?status=CONFIRMED,REJECTED")))).toEqual([second["id"], third["id"]]);
      expect((await ana.get(home.E("/settlements?status=NOPE"))).status).toBe(400);

      const detail = await eva.get(home.E(`/settlements/${String(third["id"])}`));
      expect(detail.status).toBe(200);
      expect(Object.keys(detail.json ?? {}).sort()).toEqual(
        ["amountCents", "can", "createdAt", "createdByMemberId", "currency", "date", "expense", "fromMemberId", "id", "method", "note", "origin", "rejectionReason", "resolvedAt", "resolvedByMemberId", "status", "toMemberId", "updatedAt"].sort(),
      );
      expect(detail.json).toMatchObject({ amountCents: 300, status: "REJECTED", origin: "DECLARED", fromMemberId: home.m.carlos, toMemberId: home.m.eva, date: day(-2), method: "CASH", createdByMemberId: home.m.carlos, resolvedByMemberId: home.m.eva, rejectionReason: "No" });
      expect((await ana.get(home.E(`/settlements/${createId()}`))).status).toBe(404);

      // RF-NUC-164: la liquidación se resuelve como entidad, con su ruta.
      const resolved = await ana.send("POST", H(home.id, "/entities/resolve"), { refs: [{ moduleId: "expenses", entityType: "settlement", entityId: String(second["id"]) }] });
      expect(resolved.json?.["items"]).toMatchObject([{ title: "Carlos → Ana", href: `/h/${home.id}/expenses/settlements/${String(second["id"])}` }]);
    });

    it("RF-GAS-07 (include=settlements): la cronología trae los pagos pendientes y confirmados del tramo de cada página, cada uno una sola vez; no aparecen al filtrar por texto, categoría o etiqueta, y el resumen cuenta solo gastos", async () => {
      const home = await newHome("Cronología");
      const day = (offset: number) => addToPlainDate(today(), { days: offset });
      const tag = String((await ana.send("POST", home.E("/tags"), { name: "Viaje" })).json?.["id"]);
      const e = async (description: string, offset: number, extra: Record<string, unknown> = {}) => String((await expense(home, ana, { description, amountCents: 1000, date: day(offset), ...extra }))["id"]);
      const e0 = await e("Hoy", 0, { tagIds: [tag] });
      const e2 = await e("Hace dos", -2);
      const e4 = await e("Hace cuatro", -4);
      const e6 = await e("Hace seis", -6);
      const s = async (offset: number, body: Record<string, unknown> = {}) => String((await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100, date: day(offset), ...body }))["id"]);
      const s1 = await s(-1);
      const s2 = await s(-2);
      const s5 = await s(-5);
      const s9 = await s(-9);
      // Confirmado: aparece. Rechazado y cancelado: solo en el historial.
      await act(home, ana, s5, "confirm");
      const rejected = await s(-3);
      await act(home, ana, rejected, "reject");
      const cancelled = await s(-3);
      await act(home, carlos, cancelled, "cancel");

      const ids = (items: unknown) => ((items ?? []) as Array<{ id: string }>).map((item) => item.id);
      // Sin `include`, la respuesta no cambia.
      expect((await ana.get(home.E("/expenses"))).json).not.toHaveProperty("settlements");

      const all = await ana.get(home.E("/expenses?include=settlements"));
      expect(ids(all.json?.["items"])).toEqual([e0, e2, e4, e6]);
      expect(ids(all.json?.["settlements"])).toEqual([s1, s2, s5, s9]);
      // CA3: el resumen cuenta solo gastos.
      expect(all.json?.["summary"]).toEqual({ count: 4, totalCents: 4000 });

      // Paginado de dos en dos: cada pago sale en una sola página, la de su tramo de fechas.
      const page1 = await ana.get(home.E("/expenses?include=settlements&limit=2"));
      expect(ids(page1.json?.["items"])).toEqual([e0, e2]);
      expect(ids(page1.json?.["settlements"])).toEqual([s1]);
      const page2 = await ana.get(home.E(`/expenses?include=settlements&limit=2&cursor=${String(page1.json?.["nextCursor"])}`));
      expect(ids(page2.json?.["items"])).toEqual([e4, e6]);
      expect(ids(page2.json?.["settlements"])).toEqual([s2, s5, s9]);
      expect(page2.json?.["nextCursor"]).toBeNull();

      // CA2: con filtro de texto, categoría o etiqueta, las liquidaciones no aparecen.
      const category = String((((await ana.get(home.E("/expenses"))).json?.["items"] ?? []) as Array<{ categoryId: string }>)[0]?.categoryId);
      for (const filter of ["q=hace", `categoryIds=${category}`, `tagIds=${tag}`]) {
        const filtered = await ana.get(home.E(`/expenses?include=settlements&${filter}`));
        expect(filtered.status, filter).toBe(200);
        expect(filtered.json?.["settlements"], filter).toEqual([]);
      }
      // El periodo y el pagador sí se les aplican.
      expect(ids((await ana.get(home.E(`/expenses?include=settlements&from=${day(-5)}&to=${day(-2)}`))).json?.["settlements"])).toEqual([s2, s5]);
      expect(ids((await ana.get(home.E(`/expenses?include=settlements&paidByMemberId=${home.m.carlos}`))).json?.["settlements"])).toEqual([s1, s2, s5, s9]);
      expect(ids((await ana.get(home.E(`/expenses?include=settlements&paidByMemberId=${home.m.ana}`))).json?.["settlements"])).toEqual([]);
    });

    it("RF-GAS-05 CA1: borrar (o editar) un gasto con liquidaciones ya confirmadas corrige el saldo solo: la suma sigue siendo cero y el pago queda como saldo a favor", async () => {
      const home = await newHome("Borrar con pagos");
      const debt = await owe(home, home.m.carlos, home.m.ana, 5000);
      await settle(home, ana, { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 5000 });
      expect(await balances(home)).toEqual({});

      // El pago es a cuenta, no de ese gasto: al borrarlo, Ana debe a Carlos lo cobrado.
      expect((await ana.send("DELETE", home.E(`/expenses/${String(debt["id"])}`))).status).toBe(200);
      expect(await balances(home)).toEqual({ [home.m.ana]: -5000, [home.m.carlos]: 5000 });
      expect(planOf(await balancesView(home))).toEqual([[home.m.ana, home.m.carlos, 5000]]);
      expect((await ana.get(home.E("/settlements"))).json?.["items"]).toHaveLength(1);
      await assertInvariants(home);
    });

    it("RF-GAS-34 CA6: editar las partes sin cambiar la estrategia, o borrar el gasto, deja en la actividad la aportación al saldo de cada miembro antes y después (ids y céntimos, sin nombres)", async () => {
      const home = await newHome("Rastro del saldo");
      const created = await expense(home, ana, {
        description: "Cena",
        amountCents: 1000,
        paidByMemberId: home.m.ana,
        split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 500 }, { memberId: home.m.carlos, value: 500 }] },
      });
      const id = String(created["id"]);
      const edited = await ana.send("PATCH", home.E(`/expenses/${id}`), {
        split: { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 300 }, { memberId: home.m.carlos, value: 700 }] },
      });
      expect(edited.status, edited.text).toBe(200);
      // Una edición que no mueve el saldo (solo la descripción) no lo anota.
      expect((await ana.send("PATCH", home.E(`/expenses/${id}`), { description: "Cena del viernes" })).status).toBe(200);
      expect((await ana.send("DELETE", home.E(`/expenses/${id}`))).status).toBe(200);

      const entries = await activityOf(home, id);
      const updates = entries.filter((entry) => entry["event"] === "expenses.expense.updated");
      const [descriptionOnly, splitChange] = updates as [Record<string, unknown>, Record<string, unknown>];
      expect((splitChange["changes"] as Record<string, unknown>)["splitStrategy"]).toBeUndefined();
      expect((splitChange["changes"] as Record<string, unknown>)["balanceByMember"]).toEqual({
        from: { [home.m.ana]: 500, [home.m.carlos]: -500 },
        to: { [home.m.ana]: 700, [home.m.carlos]: -700 },
      });
      expect((descriptionOnly["changes"] as Record<string, unknown>)["balanceByMember"]).toBeUndefined();
      const deleted = entries.find((entry) => entry["event"] === "expenses.expense.deleted") ?? {};
      expect((deleted["changes"] as Record<string, unknown>)["balanceByMember"]).toEqual({
        from: { [home.m.ana]: 700, [home.m.carlos]: -700 },
        to: { [home.m.ana]: 0, [home.m.carlos]: 0 },
      });
      const stored = await integrationDb().selectFrom("core_activity").select("changes").where("refId", "=", id).execute();
      for (const row of stored) for (const name of ["Ana", "Carlos"]) expect(JSON.stringify(row.changes ?? {})).not.toContain(name);
      await assertInvariants(home);
    });

    it("RF-GAS-04 CA6, RF-GAS-05 CA5: el detalle avisa (affectsSettledBalance) si una liquidación confirmada de alguno de sus afectados es posterior al gasto; las pendientes, anuladas o de otros miembros no cuentan", async () => {
      const home = await newHome("Aviso tras liquidar");
      const flag = async (expenseId: unknown, user: User = ana) => {
        const reply = await user.get(home.E(`/expenses/${String(expenseId)}`));
        expect(reply.status, reply.text).toBe(200);
        return reply.json?.["affectsSettledBalance"];
      };
      const shared = await owe(home, home.m.carlos, home.m.ana, 4000);
      const others = await owe(home, home.m.eva, home.m.dani, 1000);
      expect(await flag(shared["id"])).toBe(false);

      // Una pendiente no avisa; confirmada, sí, y solo en los gastos de quienes pagan o cobran.
      const pending = await settle(home, carlos, { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 4000 });
      expect(pending["status"]).toBe("PENDING");
      expect(await flag(shared["id"])).toBe(false);
      expect((await act(home, ana, pending["id"], "confirm")).status).toBe(200);
      expect(await flag(shared["id"])).toBe(true);
      expect(await flag(shared["id"], carlos)).toBe(true);
      expect(await flag(others["id"])).toBe(false);

      // Un gasto registrado después, con la misma fecha que el pago, no lo cubre esa
      // liquidación; uno con fecha anterior a la del pago, sí, aunque se registre después.
      const later = await owe(home, home.m.carlos, home.m.ana, 500);
      expect(await flag(later["id"])).toBe(false);
      const backdated = await expense(home, ana, {
        description: "Atrasado",
        amountCents: 600,
        date: addToPlainDate(today(), { days: -3 }),
        paidByMemberId: home.m.ana,
        split: { strategy: "EXCLUSIVE", participants: [{ memberId: home.m.carlos }] },
      });
      expect(await flag(backdated["id"])).toBe(true);

      // La respuesta de editar ya trae el aviso; anular la liquidación lo retira.
      const edited = await ana.send("PATCH", home.E(`/expenses/${String(shared["id"])}`), { amountCents: 4200 });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json?.["affectsSettledBalance"]).toBe(true);
      expect((await act(home, ana, pending["id"], "void")).status).toBe(200);
      expect(await flag(shared["id"])).toBe(false);
      expect(await flag(backdated["id"])).toBe(false);
      await assertInvariants(home);
    });

    it("RF-GAS-04 CA5: con expectedUpdatedAt, una edición sobre una versión que ya cambió responde 409 EXPENSE_CONFLICT y no pisa nada; sin él, o con el valor al día, se aplica", async () => {
      const home = await newHome("Conflicto de edición");
      const created = await expense(home, ana, { description: "Compra", amountCents: 1000 });
      const id = String(created["id"]);
      const loaded = String(created["updatedAt"]);

      // Carlos lo cambia mientras Ana tiene abierto el formulario.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const other = await carlos.send("PATCH", home.E(`/expenses/${id}`), { amountCents: 2000, expectedUpdatedAt: loaded });
      expect(other.status, other.text).toBe(200);
      expect(other.json?.["updatedAt"]).not.toBe(loaded);

      const stale = await ana.send("PATCH", home.E(`/expenses/${id}`), { description: "Compra grande", expectedUpdatedAt: loaded });
      expect(stale.status, stale.text).toBe(409);
      expect(stale.json).toMatchObject({ code: "EXPENSE_CONFLICT", message: "Otra persona ha cambiado este gasto mientras lo editabas. Vuelve a cargarlo y repite el cambio" });
      expect((await ana.get(home.E(`/expenses/${id}`))).json).toMatchObject({ description: "Compra", amountCents: 2000 });

      // Dos ediciones simultáneas con la misma versión cargada: una gana y la otra recibe el conflicto.
      const current = String((await ana.get(home.E(`/expenses/${id}`))).json?.["updatedAt"]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const race = await Promise.all([
        ana.send("PATCH", home.E(`/expenses/${id}`), { amountCents: 3000, expectedUpdatedAt: current }),
        carlos.send("PATCH", home.E(`/expenses/${id}`), { amountCents: 4000, expectedUpdatedAt: current }),
      ]);
      expect(race.map((reply) => reply.status).sort(), race.map((reply) => reply.text).join(" | ")).toEqual([200, 409]);

      // Con la versión al día, o sin el campo, la edición entra.
      const fresh = String((await ana.get(home.E(`/expenses/${id}`))).json?.["updatedAt"]);
      expect((await ana.send("PATCH", home.E(`/expenses/${id}`), { description: "Compra grande", expectedUpdatedAt: fresh })).status).toBe(200);
      expect((await ana.send("PATCH", home.E(`/expenses/${id}`), { description: "Sin comprobar" })).status).toBe(200);
      expect((await ana.send("PATCH", home.E(`/expenses/${id}`), { description: "Mal", expectedUpdatedAt: "no es una fecha" })).status).toBe(409);
      await assertInvariants(home);
    });
  });

  describe("reintentos y versiones", () => {
    it("RF-GAS-37 CA6, RF-GAS-41: «Me han pagado» enviado dos veces con el mismo id deja una sola liquidación, un solo asiento y un solo aviso; el saldo baja una vez", async () => {
      const home = await newHome("Reintento de cobro");
      await owe(home, home.m.carlos, home.m.ana, 4000);
      const id = createId();
      const body = { id, fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 4000, method: "BIZUM" };

      const first = await settle(home, ana, body);
      expect(first).toMatchObject({ id, status: "CONFIRMED", amountCents: 4000 });
      // La respuesta se perdió y el cliente reintenta: misma liquidación, nada nuevo escrito.
      const again = await ana.send("POST", home.E("/settlements"), body);
      expect(again.status, again.text).toBe(201);
      expect(again.json).toMatchObject({ id, status: "CONFIRMED", updatedAt: first["updatedAt"] });
      // Lo que la petición no dijo (fecha, método, nota) no cuenta para «mismo contenido».
      expect((await ana.send("POST", home.E("/settlements"), { id, fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 4000 })).status).toBe(201);

      expect(await integrationDb().selectFrom("expenses_settlement").select("id").where("householdId", "=", home.id).execute()).toEqual([{ id }]);
      expect(await integrationDb().selectFrom("expenses_ledger_transaction").select("dedupeKey").where("settlementId", "=", id).execute()).toEqual([{ dedupeKey: `settlement:${id}:confirm` }]);
      expect(await balances(home)).toEqual({});
      expect((await notificationsOf(home, carlos)).map((item) => item["type"])).toEqual(["expenses.settlement.confirmed"]);
      expect((await activityOf(home, id)).map((item) => item["event"]).sort()).toEqual(["expenses.settlement.confirmed", "expenses.settlement.requested"]);
      await assertInvariants(home);
    });

    it("RF-GAS-37 CA6: el mismo id con otro contenido, o el de otro hogar, responde 409 CONFLICT (settlement-id-reused); un id que no es cuid2, 422 INVALID_ID; dos envíos simultáneos dejan una sola liquidación", async () => {
      const home = await newHome("Identificador de pago");
      const other = await newHome("Otro hogar de pagos");
      await owe(home, home.m.carlos, home.m.ana, 4000);
      const id = createId();
      await settle(home, carlos, { id, toMemberId: home.m.ana, amountCents: 1500 });

      for (const body of [
        { id, toMemberId: home.m.ana, amountCents: 1600 },
        { id, toMemberId: home.m.dani, amountCents: 1500 },
        { id, toMemberId: home.m.ana, amountCents: 1500, method: "BIZUM" },
        { id, toMemberId: home.m.ana, amountCents: 1500, note: "Otra" },
      ]) {
        const reply = await carlos.send("POST", home.E("/settlements"), body);
        expect([reply.status, reply.json?.["code"], (reply.json?.["data"] as { reason?: string } | undefined)?.reason], JSON.stringify(body)).toEqual([409, "CONFLICT", "settlement-id-reused"]);
      }
      const foreign = await carlos.send("POST", other.E("/settlements"), { id, toMemberId: other.m.ana, amountCents: 1500 });
      expect([foreign.status, foreign.json?.["code"]]).toEqual([409, "CONFLICT"]);
      const invalid = await carlos.send("POST", home.E("/settlements"), { id: "no-es-un-cuid2!", toMemberId: home.m.ana, amountCents: 1500 });
      expect([invalid.status, invalid.json?.["code"]]).toEqual([422, "INVALID_ID"]);

      // Tres envíos a la vez de la misma alta: los tres responden con la misma liquidación.
      const raced = createId();
      const body = { id: raced, fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 1000 };
      const replies = await Promise.all([ana.send("POST", home.E("/settlements"), body), ana.send("POST", home.E("/settlements"), body), ana.send("POST", home.E("/settlements"), body)]);
      expect(
        replies.map((reply) => reply.status),
        replies.map((reply) => reply.text).join(" | "),
      ).toEqual([201, 201, 201]);
      expect(new Set(replies.map((reply) => reply.json?.["id"]))).toEqual(new Set([raced]));
      expect(await integrationDb().selectFrom("expenses_ledger_transaction").select("id").where("settlementId", "=", raced).execute()).toHaveLength(1);
      expect(await integrationDb().selectFrom("expenses_settlement").select("id").where("householdId", "=", home.id).execute()).toHaveLength(2);
      expect(await integrationDb().selectFrom("expenses_settlement").select("id").where("householdId", "=", other.id).execute()).toEqual([]);
      await assertInvariants(home);
    });

    it("RF-GAS-38 CA5: confirmar o rechazar sobre una versión antigua responde 409 SETTLEMENT_CONFLICT y no cambia nada; con la versión al día, o sin ella, se confirma; ya resuelta manda SETTLEMENT_NOT_PENDING", async () => {
      const home = await newHome("Versión al confirmar");
      await owe(home, home.m.carlos, home.m.ana, 40_000);
      const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 4000 });
      const id = String(settlement["id"]);
      const seen = String(settlement["updatedAt"]);

      // Ana tiene en pantalla 40,00 €; mientras tanto, Carlos lo cambia a 400,00 €.
      await new Promise((resolve) => setTimeout(resolve, 5));
      const edited = await carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 40_000, expectedUpdatedAt: seen });
      expect(edited.status, edited.text).toBe(200);
      for (const [action, body] of [
        ["confirm", { expectedUpdatedAt: seen }],
        ["reject", { reason: "No", expectedUpdatedAt: seen }],
      ] as const) {
        const stale = await act(home, ana, id, action, body);
        expect([stale.status, stale.json?.["code"]], stale.text).toEqual([409, "SETTLEMENT_CONFLICT"]);
        expect(stale.json?.["message"]).toBe("Este pago ha cambiado mientras lo mirabas. Revisa el importe y los datos actualizados antes de volver a intentarlo");
        expect((stale.json?.["data"] as { updatedAt?: string } | undefined)?.updatedAt).toBe(edited.json?.["updatedAt"]);
      }
      expect((await ana.get(home.E(`/settlements/${id}`))).json).toMatchObject({ status: "PENDING", amountCents: 40_000 });
      expect(await integrationDb().selectFrom("expenses_ledger_transaction").select("id").where("settlementId", "=", id).execute()).toEqual([]);
      expect((await act(home, ana, id, "confirm", { expectedUpdatedAt: "no es una fecha" })).json?.["code"]).toBe("SETTLEMENT_CONFLICT");

      // Con la versión que ahora ve, sí.
      const confirmed = await act(home, ana, id, "confirm", { expectedUpdatedAt: String(edited.json?.["updatedAt"]) });
      expect(confirmed.status, confirmed.text).toBe(200);
      expect(confirmed.json).toMatchObject({ status: "CONFIRMED", amountCents: 40_000 });
      // Ya resuelta, el código es el de siempre aunque la versión sea vieja.
      const late = await act(home, ana, id, "reject", { expectedUpdatedAt: seen });
      expect([late.status, late.json?.["code"]]).toEqual([409, "SETTLEMENT_NOT_PENDING"]);

      // Sin `expectedUpdatedAt`, como antes de la revisión 21.
      const plain = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 });
      expect((await act(home, ana, plain["id"], "confirm")).status).toBe(200);
      expect(await balances(home)).toEqual({ [home.m.ana]: -100, [home.m.carlos]: 100 });
      await assertInvariants(home);
    });

    it("RF-GAS-39 CA4: editar sobre una versión antigua responde 409 SETTLEMENT_CONFLICT; cada edición que cambia algo vuelve a avisar al receptor con el importe nuevo, un aviso por versión", async () => {
      const home = await newHome("Aviso al editar");
      await owe(home, home.m.carlos, home.m.ana, 9000);
      const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 4000 });
      const id = String(settlement["id"]);
      const first = String(settlement["updatedAt"]);

      await new Promise((resolve) => setTimeout(resolve, 5));
      const byDebtor = await carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 4500, expectedUpdatedAt: first });
      expect(byDebtor.status, byDebtor.text).toBe(200);
      // Dani (ADMIN) editaba la versión de antes: conflicto, y no pisa el cambio de Carlos.
      const stale = await dani.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 9000, expectedUpdatedAt: first });
      expect([stale.status, stale.json?.["code"]]).toEqual([409, "SETTLEMENT_CONFLICT"]);
      expect((await ana.get(home.E(`/settlements/${id}`))).json).toMatchObject({ amountCents: 4500 });

      await new Promise((resolve) => setTimeout(resolve, 5));
      const byAdmin = await dani.send("PATCH", home.E(`/settlements/${id}`), { method: "TRANSFER", expectedUpdatedAt: String(byDebtor.json?.["updatedAt"]) });
      expect(byAdmin.status, byAdmin.text).toBe(200);
      // Sin cambios reales no hay versión nueva ni aviso.
      expect((await dani.send("PATCH", home.E(`/settlements/${id}`), { method: "TRANSFER" })).json?.["updatedAt"]).toBe(byAdmin.json?.["updatedAt"]);

      const inbox = await notificationsOf(home, ana);
      expect(inbox.map((item) => [item["type"], item["title"]])).toEqual([
        ["expenses.settlement.requested", "Pago corregido"],
        ["expenses.settlement.requested", "Pago corregido"],
        ["expenses.settlement.requested", "Pago por confirmar"],
      ]);
      expect(String(inbox[0]?.["body"]).replace(/\s/g, " ")).toBe("Carlos ha corregido el pago que dice haberte hecho: ahora son 45,00 €");
      expect(inbox[0]).toMatchObject({ path: `/h/${home.id}/expenses/settlements/${id}`, ref: { moduleId: "expenses", entityType: "settlement", entityId: id } });
      const keys = await integrationDb().selectFrom("core_notification").select("dedupeKey").where("householdId", "=", home.id).where("type", "like", "expenses.settlement.%").where("recipientMemberId", "=", home.m.ana).execute();
      expect(new Set(keys.map((row) => row.dedupeKey)).size).toBe(3);
      // Ni el deudor ni quien edita reciben el aviso de la corrección.
      expect(await notificationsOf(home, carlos)).toEqual([]);
      expect(await notificationsOf(home, dani)).toEqual([]);

      // Al confirmar, el saldo es el del importe que Ana tuvo delante.
      expect((await act(home, ana, id, "confirm", { expectedUpdatedAt: String(byAdmin.json?.["updatedAt"]) })).json).toMatchObject({ status: "CONFIRMED", amountCents: 4500 });
      expect(await balances(home)).toEqual({ [home.m.ana]: 4500, [home.m.carlos]: -4500 });
      await assertInvariants(home);
    });
  });

  describe("avisos y actividad", () => {
    it("RF-GAS-37, RF-GAS-38 (avisos del apartado 8.4): el pago declarado avisa al receptor y solo a él; confirmarlo o rechazarlo avisa al deudor y solo a él, con el texto y la ruta de la especificación", async () => {
      const home = await newHome("Avisos");
      const everyone = [ana, dani, carlos, eva];
      const inbox = async () => Object.fromEntries(await Promise.all(everyone.map(async (user) => [user.name, (await notificationsOf(home, user)).map((item) => item["type"])] as const)));

      const first = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 4050 });
      expect(await inbox()).toEqual({ Ana: ["expenses.settlement.requested"], Dani: [], Carlos: [], Eva: [] });
      const [requested] = await notificationsOf(home, ana);
      expect(requested).toMatchObject({
        type: "expenses.settlement.requested",
        module: "expenses",
        title: "Pago por confirmar",
        path: `/h/${home.id}/expenses/settlements/${String(first["id"])}`,
        ref: { moduleId: "expenses", entityType: "settlement", entityId: first["id"] },
      });
      expect(String(requested?.["body"]).replace(/\s/g, " ")).toBe("Carlos dice que te ha pagado 40,50 €");

      await act(home, ana, first["id"], "confirm");
      expect(await inbox()).toEqual({ Ana: ["expenses.settlement.requested"], Dani: [], Carlos: ["expenses.settlement.confirmed"], Eva: [] });
      const [confirmed] = await notificationsOf(home, carlos);
      expect(confirmed).toMatchObject({ title: "Pago confirmado", path: `/h/${home.id}/expenses/settlements/${String(first["id"])}` });
      expect(String(confirmed?.["body"]).replace(/\s/g, " ")).toBe("Ana ha confirmado tu pago de 40,50 €");

      // Rechazo: avisa al deudor; el motivo no viaja en el aviso.
      const second = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 100 });
      await act(home, eva, second["id"], "reject", { reason: "Motivo reservado" });
      const mine = await notificationsOf(home, carlos);
      expect(mine.map((item) => item["type"])).toEqual(["expenses.settlement.rejected", "expenses.settlement.confirmed"]);
      expect(mine[0]).toMatchObject({ title: "Pago rechazado" });
      expect(String(mine[0]?.["body"]).replace(/\s/g, " ")).toBe("Eva ha rechazado tu pago de 1,00 €");
      expect(JSON.stringify(mine)).not.toContain("Motivo reservado");
      expect((await notificationsOf(home, eva)).map((item) => item["type"])).toEqual(["expenses.settlement.requested"]);

      // «Me han pagado»: nace confirmada y avisa al deudor; quien actúa no se avisa a sí mismo.
      await settle(home, dani, { fromMemberId: home.m.eva, toMemberId: home.m.dani, amountCents: 100 });
      expect((await notificationsOf(home, eva)).map((item) => item["type"])).toEqual(["expenses.settlement.confirmed", "expenses.settlement.requested"]);
      expect(await notificationsOf(home, dani)).toEqual([]);

      // Cancelar y anular no tienen aviso en el apartado 8.4; editar avisa al receptor (RF-GAS-39 CA4),
      // pero un miembro sin cuenta no recibe nada.
      const third = await settle(home, carlos, { toMemberId: home.m.nico, amountCents: 100 });
      await carlos.send("PATCH", home.E(`/settlements/${String(third["id"])}`), { amountCents: 200 });
      await act(home, carlos, third["id"], "cancel");
      await act(home, ana, first["id"], "void");
      const rows = await integrationDb().selectFrom("core_notification").select(["recipientMemberId", "type"]).where("householdId", "=", home.id).where("type", "like", "expenses.settlement.%").execute();
      expect(rows.filter((row) => row.recipientMemberId === home.m.nico)).toEqual([]);
      expect(rows).toHaveLength(5);
    });

    it("RF-GAS-41 CA1, RF-GAS-43 (actividad): toda escritura de una liquidación queda en la actividad del hogar con quién la hizo y qué cambió", async () => {
      const home = await newHome("Actividad");
      const settlement = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 1000 });
      const id = String(settlement["id"]);
      const yesterday = addToPlainDate(today(), { days: -1 });
      await dani.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 1500, method: "BIZUM", date: yesterday, note: "Corregido" });
      // Una edición que no cambia nada no deja rastro.
      await carlos.send("PATCH", home.E(`/settlements/${id}`), { amountCents: 1500 });
      await act(home, eva, id, "confirm");
      await act(home, dani, id, "void");

      const view = (items: Array<Record<string, unknown>>) => items.map((item) => [item["event"], item["summary"], (item["actor"] as { memberId: string }).memberId, item["changes"]]);
      expect(view(await activityOf(home, id))).toEqual([
        ["expenses.settlement.voided", "Se anuló el pago de Carlos a Eva", home.m.dani, { status: { from: "CONFIRMED", to: "VOIDED" } }],
        ["expenses.settlement.confirmed", "Se confirmó el pago de Carlos a Eva", home.m.eva, { status: { from: "PENDING", to: "CONFIRMED" } }],
        [
          "expenses.settlement.updated",
          "Se cambió el pago pendiente de Carlos a Eva",
          home.m.dani,
          { amountCents: { from: 1000, to: 1500 }, date: { from: today(), to: yesterday }, method: { from: "CASH", to: "BIZUM" }, note: { from: null, to: "Corregido" } },
        ],
        ["expenses.settlement.requested", "Se registró un pago de Carlos a Eva", home.m.carlos, null],
      ]);

      const rejected = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 100 });
      await act(home, eva, rejected["id"], "reject", { reason: "Duplicado" });
      expect(view(await activityOf(home, String(rejected["id"])))[0]).toEqual([
        "expenses.settlement.rejected",
        "Se rechazó el pago de Carlos a Eva",
        home.m.eva,
        { status: { from: "PENDING", to: "REJECTED" }, rejectionReason: { from: null, to: "Duplicado" } },
      ]);
      const cancelled = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 100 });
      await act(home, carlos, cancelled["id"], "cancel");
      expect(view(await activityOf(home, String(cancelled["id"])))[0]).toEqual(["expenses.settlement.cancelled", "Se canceló el pago de Carlos a Eva", home.m.carlos, { status: { from: "PENDING", to: "CANCELLED" } }]);
      // Nacida confirmada: queda quién la registró y que se confirmó en el mismo acto.
      const received = await settle(home, eva, { fromMemberId: home.m.carlos, toMemberId: home.m.eva, amountCents: 100 });
      expect(view(await activityOf(home, String(received["id"])))).toEqual([
        ["expenses.settlement.confirmed", "Se confirmó el pago de Carlos a Eva", home.m.eva, { status: { from: null, to: "CONFIRMED" } }],
        ["expenses.settlement.requested", "Se registró un pago de Carlos a Eva", home.m.eva, null],
      ]);
      // Un intento rechazado por permisos o por estado no deja rastro.
      await act(home, carlos, received["id"], "void");
      await act(home, eva, cancelled["id"], "confirm");
      expect(await activityOf(home, String(cancelled["id"]))).toHaveLength(2);
      expect(await activityOf(home, String(received["id"]))).toHaveLength(2);
    });
  });

  describe("permisos, estado del hogar y plataforma", () => {
    it("RF-GAS-37, RF-GAS-38, RF-GAS-39, RF-GAS-40 (permisos por rol del apartado 7): cualquier miembro declara y resuelve lo suyo, también LIMITED; entre terceros, en nombre de otros y anular lo ajeno, desde ADMIN", async () => {
      const home = await newHome("Roles");
      // LIMITED (Eva): declara su pago, lo edita y lo cancela; confirma y anula lo que recibe.
      const own = await settle(home, eva, { toMemberId: home.m.carlos, amountCents: 500 });
      expect((await eva.send("PATCH", home.E(`/settlements/${String(own["id"])}`), { amountCents: 600 })).status).toBe(200);
      expect((await act(home, eva, own["id"], "cancel")).status).toBe(200);
      const incoming = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 500 });
      expect((await act(home, eva, incoming["id"], "confirm")).status).toBe(200);
      expect((await act(home, eva, incoming["id"], "void")).status).toBe(200);
      expect((await eva.get(home.E("/settlements"))).status).toBe(200);

      // Entre terceros: MEMBER y LIMITED, 403; ADMIN y OWNER, sí.
      const third = { fromMemberId: home.m.carlos, toMemberId: home.m.nico, amountCents: 100 };
      expect((await eva.send("POST", home.E("/settlements"), third)).status).toBe(403);
      expect((await carlos.send("POST", home.E("/settlements"), { ...third, fromMemberId: home.m.eva })).status).toBe(403);
      for (const user of [dani, ana]) expect((await user.send("POST", home.E("/settlements"), third)).status, user.name).toBe(201);

      // Una pendiente entre Carlos y Eva: Ana (OWNER) y Dani (ADMIN) la editan y cancelan, pero no
      // la confirman ni la rechazan, porque Eva puede hacerlo ella.
      const pending = await settle(home, carlos, { toMemberId: home.m.eva, amountCents: 100 });
      for (const user of [dani, ana]) {
        expect((await act(home, user, pending["id"], "confirm")).status, user.name).toBe(403);
        expect((await act(home, user, pending["id"], "reject")).status, user.name).toBe(403);
        expect((await user.send("PATCH", home.E(`/settlements/${String(pending["id"])}`), { note: `Visto por ${user.name}` })).status, user.name).toBe(200);
      }
      // Confirmada: la anula un administrador; ni el deudor ni otro miembro.
      await act(home, eva, pending["id"], "confirm");
      const stranger = await createUser(`Zoe${createId().slice(0, 6)}`);
      await join(home.id, "Zoe", "MEMBER", stranger);
      for (const user of [carlos, stranger]) expect((await act(home, user, pending["id"], "void")).status, user.name).toBe(403);
      expect((await act(home, dani, pending["id"], "void")).status).toBe(200);
      await assertInvariants(home);
    });

    it("RF-GAS-79: pagar solo el alquiler: el gasto dice lo pagado y lo pendiente, el pago y sus avisos dicen de qué gasto son, y el saldo se calcula igual", async () => {
      const home = await newHome("Alquiler");
      const { m } = home;
      await owe(home, m.carlos, m.ana, 9477);
      const split = { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: m.carlos }] };
      const rent = await expense(home, ana, { description: "Alquiler", amountCents: 70646, split });
      const paymentsOf = async () => (await carlos.get(home.E(`/expenses/${String(rent["id"])}`))).json?.["payments"];
      const state = (paidCents: number, pendingCents: number, shareCents = 35323) => [{ memberId: m.carlos, shareCents, paidCents, pendingCents }];
      expect(rent["payments"]).toEqual(state(0, 0));

      const id = createId();
      const body = { id, toMemberId: m.ana, amountCents: 20000, expenseId: rent["id"] };
      const declared = await settle(home, carlos, body);
      expect(declared).toMatchObject({ status: "PENDING", expense: { id: rent["id"], description: "Alquiler" } });
      // Reenviarlo no lo duplica; con otro gasto es otra cosa.
      expect((await settle(home, carlos, body))["id"]).toBe(id);
      expect((await carlos.send("POST", home.E("/settlements"), { ...body, expenseId: createId() })).status).toBe(409);
      expect(await paymentsOf()).toEqual(state(0, 20000));
      expect((await notificationsOf(home, ana)).map((item) => String(item["body"]).replace(/\s/g, " "))).toEqual(["Carlos dice que te ha pagado 200,00 € por «Alquiler»"]);
      expect((await act(home, ana, id, "confirm")).status).toBe(200);
      const received = await settle(home, ana, { fromMemberId: m.carlos, toMemberId: m.ana, amountCents: 15323, expenseId: rent["id"] });
      expect(received).toMatchObject({ status: "CONFIRMED" });
      expect((await notificationsOf(home, carlos)).map((item) => String(item["body"]).replace(/\s/g, " "))).toContain("Ana ha confirmado tu pago de 153,23 € por «Alquiler»");
      expect(await paymentsOf()).toEqual(state(35323, 0));
      // Queda por pagar el resto, y nada más.
      expect(await balances(home)).toEqual({ [m.ana]: 9477, [m.carlos]: -9477 });
      const linked = { expense: { id: rent["id"], description: "Alquiler" } };
      expect((await ana.get(home.E("/settlements"))).json?.["items"]).toMatchObject([linked, linked]);

      // Editar el gasto no toca los pagos; anular uno, sí cuenta; borrarlo los deja sin enlace.
      expect((await ana.send("PATCH", home.E(`/expenses/${String(rent["id"])}`), { amountCents: 80000, split })).status).toBe(200);
      expect(await paymentsOf()).toEqual(state(35323, 0, 40000));
      expect((await act(home, ana, received["id"], "void")).status).toBe(200);
      expect(await paymentsOf()).toEqual(state(20000, 0, 40000));
      await assertInvariants(home);
      const before = await balances(home);
      expect((await ana.send("DELETE", home.E(`/expenses/${String(rent["id"])}`))).status).toBe(200);
      expect((await ana.get(home.E(`/settlements/${id}`))).json).toMatchObject({ status: "CONFIRMED", expense: null, amountCents: 20000 });
      expect(await balances(home)).toEqual({ [m.ana]: (before[m.ana] ?? 0) - 40000, [m.carlos]: (before[m.carlos] ?? 0) + 40000 });
      await assertInvariants(home);
    });

    it("RF-GAS-79 CA5 (gastos cruzados): una compra de quien debe se descuenta del alquiler sin liquidarla; pagando el neto quedan en paz y el mes siguiente solo se debe lo nuevo", async () => {
      const home = await newHome("Cruzados");
      const { m } = home;
      const split = { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: m.carlos }] };
      const january = await expense(home, ana, { description: "Alquiler enero", amountCents: 70646, split });
      await expense(home, carlos, { description: "Compra", amountCents: 12000, split });
      expect(await balances(home)).toEqual({ [m.ana]: 29323, [m.carlos]: -29323 });
      await settle(home, ana, { fromMemberId: m.carlos, toMemberId: m.ana, amountCents: 29323, expenseId: january["id"] });
      expect(await balances(home)).toEqual({});
      await expense(home, ana, { description: "Alquiler febrero", amountCents: 70646, split });
      expect(await balances(home)).toEqual({ [m.ana]: 35323, [m.carlos]: -35323 });
      await assertInvariants(home);
    });

    it("RF-GAS-79 CA3: un pago solo se enlaza si lo cobra quien pagó el gasto y lo paga quien tiene parte; un gasto de otro hogar da el mismo error y no escribe nada", async () => {
      const home = await newHome("Enlaces A");
      const other = await newHome("Enlaces B");
      const { m } = home;
      const own = await owe(home, m.carlos, m.ana, 5000);
      const foreign = await owe(other, other.m.carlos, other.m.ana, 5000);
      for (const body of [
        { fromMemberId: m.carlos, toMemberId: m.dani, expenseId: own["id"] },
        { fromMemberId: m.dani, toMemberId: m.ana, expenseId: own["id"] },
        { fromMemberId: m.ana, toMemberId: m.carlos, expenseId: own["id"] },
        { fromMemberId: m.carlos, toMemberId: m.ana, expenseId: foreign["id"] },
        { fromMemberId: m.carlos, toMemberId: m.ana, expenseId: createId() },
      ]) {
        const reply = await ana.send("POST", home.E("/settlements"), { ...body, amountCents: 100 });
        expect([reply.status, reply.json?.["code"]], reply.text).toEqual([422, "SETTLEMENT_EXPENSE_INVALID"]);
      }
      expect((await ana.get(home.E("/settlements"))).json?.["items"]).toEqual([]);
    });

    it("RNF-NUC-01 (liquidaciones, identificadores cruzados): un miembro de otro hogar como pagador o receptor se rechaza, y una liquidación de otro hogar del MISMO usuario responde 404 sin cambiar nada", async () => {
      const home = await newHome("Cruce A");
      const other = await newHome("Cruce B");
      const elsewhere = await settle(other, carlos, { toMemberId: other.m.ana, amountCents: 900 });

      for (const body of [
        { toMemberId: other.m.ana, amountCents: 100 },
        { fromMemberId: other.m.carlos, toMemberId: home.m.ana, amountCents: 100 },
        { fromMemberId: home.m.carlos, toMemberId: other.m.nico, amountCents: 100 },
      ]) {
        const reply = await ana.send("POST", home.E("/settlements"), body);
        expect(reply.status, reply.text).toBe(422);
        expect(reply.json?.["code"]).toBe("SETTLEMENT_MEMBER_INVALID");
      }
      const id = String(elsewhere["id"]);
      for (const [method, rest, body] of [
        ["GET", `/settlements/${id}`, undefined],
        ["PATCH", `/settlements/${id}`, { amountCents: 1 }],
        ["POST", `/settlements/${id}/confirm`, {}],
        ["POST", `/settlements/${id}/reject`, { reason: "x" }],
        ["POST", `/settlements/${id}/cancel`, {}],
        ["POST", `/settlements/${id}/void`, {}],
      ] as const) {
        const reply = method === "GET" ? await ana.get(home.E(rest)) : await ana.send(method, home.E(rest), body);
        expect(reply.status, `${method} ${rest}: ${reply.text}`).toBe(404);
      }
      expect((await ana.get(home.E("/settlements"))).json?.["items"]).toEqual([]);
      expect((await ana.get(other.E(`/settlements/${id}`))).json).toMatchObject({ status: "PENDING", amountCents: 900 });
      // Quien no es miembro del hogar no ve nada.
      expect((await berta.get(home.E("/settlements"))).status).toBe(404);
      expect((await berta.send("POST", home.E("/settlements"), { toMemberId: home.m.ana, amountCents: 100 })).status).toBe(404);
    });

    it("RF-GAS-09 CA2 y CA3: con el hogar «cerrado para liquidar» se puede declarar, editar, confirmar, rechazar, cancelar y anular; archivado, toda escritura responde 409 HOUSEHOLD_NOT_WRITABLE y solo valen las lecturas", async () => {
      const home = await newHome("Estados");
      await owe(home, home.m.carlos, home.m.ana, 5000);
      const waiting = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 1000 });
      const done = await settle(home, ana, { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 1000 });
      const setStatus = (status: "ACTIVE" | "SETTLING" | "ARCHIVED") => integrationDb().updateTable("core_household").set({ status }).where("id", "=", home.id).execute();

      // `SETTLING` se fuerza en la base de datos para abreviar; el flujo por la API (`households.setStatus`) lo recorre la prueba siguiente.
      await setStatus("SETTLING");
      expect((await ana.send("POST", home.E("/expenses"), { description: "Cerrado", amountCents: 100 })).json?.["code"]).toBe("HOUSEHOLD_NOT_WRITABLE");
      const declared = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 2000 });
      expect((await carlos.send("PATCH", home.E(`/settlements/${String(declared["id"])}`), { amountCents: 2500 })).status).toBe(200);
      expect((await act(home, ana, declared["id"], "confirm")).status).toBe(200);
      expect((await act(home, ana, declared["id"], "void")).status).toBe(200);
      const rejected = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 10 });
      expect((await act(home, ana, rejected["id"], "reject")).status).toBe(200);
      const cancelled = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 10 });
      expect((await act(home, carlos, cancelled["id"], "cancel")).status).toBe(200);

      await setStatus("ARCHIVED");
      const state = async () => JSON.stringify([(await ana.get(home.E("/settlements"))).json, (await ana.get(home.E("/balances"))).json]);
      const before = await state();
      // Archivado, nadie puede hacer nada con ninguna: `can` va todo a falso.
      expect((((await ana.get(home.E("/settlements"))).json?.["items"] ?? []) as Array<{ can: Record<string, boolean> }>).every((item) => Object.values(item.can).every((value) => !value))).toBe(true);
      for (const [user, method, rest, body] of [
        [carlos, "POST", "/settlements", { toMemberId: home.m.ana, amountCents: 100 }],
        [carlos, "PATCH", `/settlements/${String(waiting["id"])}`, { amountCents: 1 }],
        [ana, "POST", `/settlements/${String(waiting["id"])}/confirm`, {}],
        [ana, "POST", `/settlements/${String(waiting["id"])}/reject`, {}],
        [carlos, "POST", `/settlements/${String(waiting["id"])}/cancel`, {}],
        [ana, "POST", `/settlements/${String(done["id"])}/void`, {}],
      ] as const) {
        const reply = await user.send(method, home.E(rest), body);
        expect(reply.status, `${method} ${rest} → ${reply.text}`).toBe(409);
        expect(reply.json?.["code"], `${method} ${rest}`).toBe("HOUSEHOLD_NOT_WRITABLE");
      }
      expect(await state()).toBe(before);
      expect((await ana.get(home.E(`/settlements/${String(waiting["id"])}`))).status).toBe(200);

      // Reabierto, se puede confirmar.
      await setStatus("ACTIVE");
      expect((await act(home, ana, waiting["id"], "confirm")).status).toBe(200);
      await assertInvariants(home);
    });

    it("RF-NUC-25 (SETTLING), RF-GAS-09 CA1 y CA2: el propietario pasa el hogar a «Saldando cuentas» por la API → gastos 409 → se declara y se confirma el pago que deja los saldos a cero → vuelve a ACTIVE y se apunta otra vez", async () => {
      const home = await newHome("Saldando");
      const spent = await owe(home, home.m.carlos, home.m.ana, 3000);
      const spentId = String(spent["id"]);
      const before = await balances(home);
      expect(before).toEqual({ [home.m.ana]: 3000, [home.m.carlos]: -3000 });

      // Solo el OWNER cambia el estado: un ADMIN recibe 403 y nada cambia.
      expect((await dani.send("POST", H(home.id, "/status"), { status: "SETTLING" })).status).toBe(403);
      const settling = await ana.send("POST", H(home.id, "/status"), { status: "SETTLING" });
      expect(settling.status, settling.text).toBe(200);
      expect(settling.json).toMatchObject({ id: home.id, status: "SETTLING" });
      expect(await integrationDb().selectFrom("core_household").select(["status", "archivedAt"]).where("id", "=", home.id).executeTakeFirstOrThrow()).toEqual({ status: "SETTLING", archivedAt: null });
      // Pasar a SETTLING no crea liquidaciones ni toca saldos («cerrar para liquidar» es v1).
      expect((await ana.get(home.E("/settlements"))).json?.["items"]).toEqual([]);
      expect(await balances(home)).toEqual(before);

      // Gastos: alta, edición y borrado, 409 HOUSEHOLD_NOT_WRITABLE (también para quien los apuntó).
      for (const [user, method, rest, body] of [
        [carlos, "POST", "/expenses", { description: "Cena", amountCents: 1200 }],
        [ana, "POST", "/expenses", { description: "Cena", amountCents: 1200 }],
        [ana, "PATCH", `/expenses/${spentId}`, { amountCents: 999 }],
        [ana, "DELETE", `/expenses/${spentId}`, {}],
      ] as const) {
        const reply = await user.send(method, home.E(rest), body);
        expect(reply.status, `${method} ${rest} → ${reply.text}`).toBe(409);
        expect(reply.json?.["code"], `${method} ${rest}`).toBe("HOUSEHOLD_NOT_WRITABLE");
      }
      expect(await balances(home)).toEqual(before);

      // Se salda: Carlos declara lo que propone el plan y Ana lo confirma.
      expect(planOf(await balancesView(home))).toEqual([[home.m.carlos, home.m.ana, 3000]]);
      const paid = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 3000 });
      expect((await act(home, ana, paid["id"], "confirm")).status).toBe(200);
      expect(await balances(home)).toEqual({});
      // El núcleo sigue escribible en SETTLING (RF-NUC-25).
      expect((await dani.send("PATCH", H(home.id), { icon: "🧾" })).status).toBe(200);
      // La identidad no es una transición: 409 INVALID_TRANSITION.
      expect((await ana.send("POST", H(home.id, "/status"), { status: "SETTLING" })).json).toMatchObject({ code: "INVALID_TRANSITION", status: 409 });

      const resumed = await ana.send("POST", H(home.id, "/status"), { status: "ACTIVE" });
      expect(resumed.status, resumed.text).toBe(200);
      expect(resumed.json).toMatchObject({ status: "ACTIVE" });
      await expense(home, carlos, { description: "De vuelta", amountCents: 500 });

      // Actividad: los dos cambios de estado, con su resumen.
      const items = ((await ana.get(H(home.id, "/activity?limit=100"))).json?.["items"] ?? []) as Array<Record<string, unknown>>;
      expect(items.filter((item) => item["event"] === "core.household.statusChanged").map((item) => item["summary"])).toEqual([
        "El hogar pasó de saldando cuentas a activo",
        "El hogar pasó de activo a saldando cuentas",
      ]);
      await assertInvariants(home);
    });

    it("RF-GAS-37 (métodos de pago del hogar): solo se admite un método activo en los ajustes; cambiarlos exige ADMIN y no toca los pagos ya registrados", async () => {
      const home = await newHome("Métodos");
      expect((await ana.get(home.E("/settings"))).json).toMatchObject({ settlementMethods: ["CASH", "BIZUM", "TRANSFER", "OTHER"] });
      const bizum = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100, method: "BIZUM" });

      expect((await carlos.send("PUT", home.E("/settings"), { settlementMethods: ["TRANSFER"] })).status).toBe(403);
      expect((await dani.send("PUT", home.E("/settings"), { settlementMethods: [] })).status).toBe(400);
      const set = await dani.send("PUT", home.E("/settings"), { settlementMethods: ["OTHER", "TRANSFER", "TRANSFER"] });
      expect(set.status, set.text).toBe(200);
      expect(set.json).toMatchObject({ settlementMethods: ["TRANSFER", "OTHER"], defaultSplitStrategy: "EQUAL" });

      expect((await carlos.send("POST", home.E("/settlements"), { toMemberId: home.m.ana, amountCents: 100, method: "BIZUM" })).json?.["code"]).toBe("INVALID_METHOD");
      // Sin método: el efectivo no está activo, así que se usa el primero que lo esté.
      expect(await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 })).toMatchObject({ method: "TRANSFER" });
      // El pago anterior conserva su método, y se puede editar sin tocarlo.
      expect((await carlos.send("PATCH", home.E(`/settlements/${String(bizum["id"])}`), { amountCents: 150 })).json).toMatchObject({ method: "BIZUM", amountCents: 150 });
      expect((await carlos.send("PATCH", home.E(`/settlements/${String(bizum["id"])}`), { method: "CASH" })).json?.["code"]).toBe("INVALID_METHOD");
    });

    it("RF-NUC-56 (liquidaciones): con el módulo desactivado en el hogar, sus rutas responden 404 y nadie recibe avisos; al reactivarlo los datos siguen ahí", async () => {
      const home = await newHome("Sin gastos");
      const settlement = await settle(home, carlos, { toMemberId: home.m.ana, amountCents: 100 });
      const id = String(settlement["id"]);
      expect((await ana.send("PUT", H(home.id, "/modules/expenses"), { enabled: false })).status).toBe(200);
      for (const [method, rest, body] of [
        ["GET", "/settlements", undefined],
        ["POST", "/settlements", { toMemberId: home.m.ana, amountCents: 100 }],
        ["GET", `/settlements/${id}`, undefined],
        ["PATCH", `/settlements/${id}`, { amountCents: 5 }],
        ["POST", `/settlements/${id}/confirm`, {}],
        ["POST", `/settlements/${id}/reject`, {}],
        ["POST", `/settlements/${id}/cancel`, {}],
        ["POST", `/settlements/${id}/void`, {}],
      ] as const) {
        const reply = method === "GET" ? await ana.get(home.E(rest)) : await ana.send(method, home.E(rest), body);
        expect(reply.status, `${method} ${rest}`).toBe(404);
        expect(reply.json).toMatchObject({ code: "NOT_FOUND" });
      }
      expect((await ana.send("PUT", H(home.id, "/modules/expenses"), { enabled: true })).status).toBe(200);
      expect((await ana.get(home.E(`/settlements/${id}`))).json).toMatchObject({ status: "PENDING", amountCents: 100 });
    });

    it("RF-GAS-34 CA5, RF-GAS-35 CA1 (propiedad): tras una secuencia aleatoria determinista de altas, ediciones, borrados, pagos, confirmaciones, rechazos, cancelaciones y anulaciones por la API, cada asiento suma cero, Σ saldos = 0 y el libro coincide con la fórmula directa", async () => {
      const home = await newHome("Secuencia");
      const people = [
        { user: ana, id: home.m.ana },
        { user: dani, id: home.m.dani },
        { user: carlos, id: home.m.carlos },
        { user: eva, id: home.m.eva },
      ];
      const everyone = [...people.map((person) => person.id), home.m.nico];
      let state = 20261210;
      const next = (max: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state % max;
      };
      const expenses: string[] = [];
      const settlements: Array<{ id: string; from: string; to: string }> = [];
      const statuses = new Map<number, number>();
      const count = (status: number) => statuses.set(status, (statuses.get(status) ?? 0) + 1);

      for (let step = 0; step < 90; step += 1) {
        const action = next(10);
        const person = people[next(people.length)] as (typeof people)[number];
        if (action <= 2 || expenses.length === 0) {
          const participants = everyone.filter(() => next(2) === 0);
          const reply = await ana.send("POST", home.E("/expenses"), {
            description: `Gasto ${step}`,
            amountCents: 1 + next(90_000),
            paidByMemberId: everyone[next(everyone.length)],
            split: { strategy: "EQUAL", participants: (participants.length > 0 ? participants : [home.m.ana]).map((memberId) => ({ memberId })) },
          });
          count(reply.status);
          if (reply.status === 201) expenses.push(String(reply.json?.["id"]));
        } else if (action === 3) {
          count((await ana.send("PATCH", home.E(`/expenses/${expenses[next(expenses.length)]}`), { amountCents: 1 + next(90_000), paidByMemberId: everyone[next(everyone.length)] })).status);
        } else if (action === 4) {
          const [removed] = expenses.splice(next(expenses.length), 1);
          count((await ana.send("DELETE", home.E(`/expenses/${removed}`))).status);
        } else if (action <= 6 || settlements.length === 0) {
          // Unas veces declara el deudor (PENDING) y otras registra el receptor (CONFIRMED).
          const other = everyone.filter((memberId) => memberId !== person.id)[next(everyone.length - 1)] as string;
          const asReceiver = next(2) === 0;
          const body = asReceiver ? { fromMemberId: other, toMemberId: person.id } : { toMemberId: other };
          const reply = await person.user.send("POST", home.E("/settlements"), { ...body, amountCents: 1 + next(50_000) });
          count(reply.status);
          if (reply.status === 201) settlements.push({ id: String(reply.json?.["id"]), from: String(reply.json?.["fromMemberId"]), to: String(reply.json?.["toMemberId"]) });
        } else {
          // Cualquiera intenta cualquier transición: las que no tocan responden 403 o 409 y no cambian nada.
          const target = settlements[next(settlements.length)] as (typeof settlements)[number];
          const verb = (["confirm", "confirm", "reject", "cancel", "void", "void"] as const)[next(6)] as "confirm" | "reject" | "cancel" | "void";
          count((await act(home, person.user, target.id, verb)).status);
        }
        if (step % 15 === 14) await assertInvariants(home);
      }
      await assertInvariants(home);
      // La secuencia ha pasado por éxitos y por rechazos, y nunca por un error del servidor.
      expect([...statuses.keys()].every((status) => [200, 201, 403, 409].includes(status)), JSON.stringify([...statuses])).toBe(true);
      expect(statuses.get(403) ?? 0).toBeGreaterThan(0);
      expect(statuses.get(409) ?? 0).toBeGreaterThan(0);
      const final = await integrationDb().selectFrom("expenses_settlement").select("status").where("householdId", "=", home.id).execute();
      expect(new Set(final.map((row) => row.status)).size).toBeGreaterThanOrEqual(4);
    });
  });
});
