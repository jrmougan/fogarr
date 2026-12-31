import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";

// Gastos de extremo a extremo contra PostgreSQL REAL (docs/spec/02-gastos.md, apartados
// 3.1, 3.2, 3.4 y 3.6): el arranque de verdad (`bootstrap` + `createApp`) en memoria, sobre
// una base de datos recién migrada. El aislamiento entre hogares de TODAS las rutas de
// Gastos lo recorre la batería genérica de `households.int.test.ts`; aquí está, además, el
// cruce de identificadores entre dos hogares de un mismo usuario.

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

interface SplitView {
  memberId: string;
  amountCents: number;
  inputValue: number | null;
}

describe.skipIf(!integrationDatabaseAvailable())("gastos: alta, reparto, libro mayor, categorías y etiquetas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-expenses-"));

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
  const E = (rest = "") => H(casa, `/expenses${rest}`);

  // Casa: Ana (OWNER), Dani (ADMIN), Carlos (MEMBER), Eva (LIMITED) y Nico, un niño sin cuenta.
  // Otra: un segundo hogar de Ana, para cruzar identificadores. Berta no está en ninguno.
  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;
  let casa = "";
  let otra = "";
  let personal = "";
  const m = { ana: "", dani: "", carlos: "", eva: "", nico: "", otraAna: "" };

  const today = () => todayIn(TZ, new Date());

  async function create(user: User, body: Record<string, unknown>): Promise<Reply> {
    return user.send("POST", E("/expenses"), body);
  }
  async function created(user: User, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await create(user, body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as Record<string, unknown>;
  }
  const splitsOf = (expense: Record<string, unknown> | null) => (expense?.["splits"] ?? []) as SplitView[];
  const amounts = (expense: Record<string, unknown> | null) => Object.fromEntries(splitsOf(expense).map((split) => [split.memberId, split.amountCents]));


  /** Saldos por miembro según la API. */
  async function balances(user: User = ana, householdId = casa): Promise<Record<string, number>> {
    const reply = await user.get(H(householdId, "/expenses/balances"));
    expect(reply.status, reply.text).toBe(200);
    return Object.fromEntries(((reply.json?.["members"] ?? []) as Array<{ memberId: string; balanceCents: number }>).map((row) => [row.memberId, row.balanceCents]));
  }

  /**
   * Invariantes del apartado 4.4, comprobadas sobre la base de datos del hogar:
   *  1. Σ partes = importe en cada gasto.
   *  2. Cada asiento suma cero.
   *  3. Un asiento por gasto como mucho, y solo si mueve dinero entre miembros.
   *  4. El saldo de la API coincide con el recalculado desde gastos y partes, y suma cero.
   */
  async function assertInvariants(householdId = casa): Promise<void> {
    const db = integrationDb();
    // `fogarr verify-ledger` regenera el libro desde partes y liquidaciones: debe coincidir con el publicado.
    expect(await verifyHouseholdLedger(db, householdId)).toEqual([]);
    const expenses = await db.selectFrom("expenses_expense").select(["id", "amountCents", "paidByMemberId", "date"]).where("householdId", "=", householdId).execute();
    const splits = await db.selectFrom("expenses_split").select(["expenseId", "memberId", "amountCents"]).where("householdId", "=", householdId).execute();
    const transactions = await db.selectFrom("expenses_ledger_transaction").select(["id", "expenseId", "dedupeKey", "postedDate", "amountCents"]).where("householdId", "=", householdId).execute();
    const entries = await db
      .selectFrom("expenses_ledger_entry")
      .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
      .select(["expenses_ledger_entry.transactionId", "expenses_ledger_account.memberId", "expenses_ledger_entry.amountCents"])
      .where("expenses_ledger_entry.householdId", "=", householdId)
      .execute();

    const expected = new Map<string, number>();
    const add = (memberId: string, cents: number) => expected.set(memberId, (expected.get(memberId) ?? 0) + cents);
    for (const expense of expenses) {
      const parts = splits.filter((split) => split.expenseId === expense.id);
      expect(parts.reduce((sum, part) => sum + part.amountCents, 0), `partes del gasto ${expense.id}`).toBe(expense.amountCents);
      add(expense.paidByMemberId, expense.amountCents);
      for (const part of parts) add(part.memberId, -part.amountCents);

      const own = transactions.filter((transaction) => transaction.expenseId === expense.id);
      const moves = parts.some((part) => part.memberId !== expense.paidByMemberId && part.amountCents !== 0);
      expect(own.length, `asientos del gasto ${expense.id}`).toBe(moves ? 1 : 0);
      for (const transaction of own) {
        expect(transaction.dedupeKey).toBe(`expense:${expense.id}`);
        expect(transaction.postedDate).toBe(expense.date);
        expect(transaction.amountCents).toBe(expense.amountCents);
      }
    }
    // Ningún asiento huérfano y todos cuadrados.
    for (const transaction of transactions) {
      expect(expenses.some((expense) => expense.id === transaction.expenseId), `asiento huérfano ${transaction.id}`).toBe(true);
      const own = entries.filter((entry) => entry.transactionId === transaction.id);
      expect(own.length).toBeGreaterThanOrEqual(2);
      expect(own.reduce((sum, entry) => sum + entry.amountCents, 0), `asiento ${transaction.id}`).toBe(0);
    }
    expect(entries.every((entry) => transactions.some((transaction) => transaction.id === entry.transactionId))).toBe(true);

    const fromApi = await balances(ana, householdId);
    expect(Object.values(fromApi).reduce((sum, cents) => sum + cents, 0)).toBe(0);
    for (const [memberId, cents] of expected) expect(fromApi[memberId] ?? 0, `saldo de ${memberId}`).toBe(cents);
    for (const [memberId, cents] of Object.entries(fromApi)) expect(cents, `saldo de ${memberId}`).toBe(expected.get(memberId) ?? 0);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_expenses");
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
    // Las categorías de sistema son datos de semilla (`fogarr seed`), no de migración.
    await seedExpenses({ db: integrationDb() });

    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa", timezone: TZ, currency: "EUR", locale: "es" },
    });
    expect(setup.status, setup.text).toBe(201);
    casa = String(setup.json?.["householdId"]);
    personal = String(setup.json?.["personalHouseholdId"]);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    m.ana = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casa).executeTakeFirstOrThrow()).id;
    // Ana llegó la primera: el resto entra después, en este orden.
    await integrationDb().updateTable("core_member").set({ joinedAt: new Date(Date.UTC(2029, 0, 1)) }).where("id", "=", m.ana).execute();

    [dani, carlos, eva] = (await Promise.all(["Dani", "Carlos", "Eva"].map(createUser))) as [User, User, User];
    m.dani = await join(casa, "Dani", "ADMIN", dani);
    m.carlos = await join(casa, "Carlos", "MEMBER", carlos);
    m.eva = await join(casa, "Eva", "LIMITED", eva);
    m.nico = await join(casa, "Nico", "LIMITED");

    const other = await ana.send("POST", "/api/v1/households", { name: "Otra", type: "HOME" });
    expect(other.status, other.text).toBe(201);
    otra = String(other.json?.["id"]);
    m.otraAna = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", otra).executeTakeFirstOrThrow()).id;
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ 3.1 Gastos

  describe("alta, edición y borrado", () => {
    it("RF-GAS-01, RF-GAS-10, RF-GAS-18 CA1, RF-GAS-20: con solo descripción e importe aplica los valores por defecto (hoy en la zona del hogar, categoría «other», paga quien registra, a partes iguales entre los miembros con cuenta) y publica el asiento", async () => {
      const expense = await created(carlos, { description: "  Compra del súper  ", amountCents: 1000 });
      expect(expense).toMatchObject({
        description: "Compra del súper",
        amountCents: 1000,
        currency: "EUR",
        date: today(),
        categoryId: "sys_other",
        paidByMemberId: m.carlos,
        createdByMemberId: m.carlos,
        splitStrategy: "EQUAL",
        notes: null,
        tags: [],
      });
      // Nico (sin cuenta) no entra por defecto; el orden de las partes es el canónico.
      expect(splitsOf(expense).map((split) => split.memberId)).toEqual([m.ana, m.dani, m.carlos, m.eva]);
      expect(splitsOf(expense).map((split) => split.amountCents)).toEqual([250, 250, 250, 250]);
      expect(expense["splitSummary"]).toBe("A partes iguales entre 4");
      expect(await balances()).toMatchObject({ [m.carlos]: 750, [m.ana]: -250, [m.dani]: -250, [m.eva]: -250, [m.nico]: 0 });
      await assertInvariants();
    });

    it("RF-GAS-01 CA3: cada dato no válido responde 422 con su código y no deja nada escrito", async () => {
      const count = async () => (await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", casa).execute()).length;
      const before = await count();
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ description: "   ", amountCents: 100 }, "INVALID_DESCRIPTION"],
        [{ description: "x".repeat(201), amountCents: 100 }, "INVALID_DESCRIPTION"],
        [{ description: "Pan", amountCents: 0 }, "INVALID_AMOUNT"],
        [{ description: "Pan", amountCents: -5 }, "INVALID_AMOUNT"],
        [{ description: "Pan", amountCents: 10.5 }, "INVALID_AMOUNT"],
        [{ description: "Pan", amountCents: 100_000_000 }, "INVALID_AMOUNT"],
        [{ description: "Pan", amountCents: 100, date: "2026-02-30" }, "INVALID_DATE"],
        [{ description: "Pan", amountCents: 100, categoryId: "no-existe" }, "INVALID_CATEGORY"],
        [{ description: "Pan", amountCents: 100, paidByMemberId: m.otraAna }, "INVALID_PAYER"],
        [{ description: "Pan", amountCents: 100, notes: "n".repeat(2001) }, "INVALID_NOTES"],
        [{ description: "Pan", amountCents: 100, tagIds: ["no-existe"] }, "INVALID_TAG"],
        [{ description: "Pan", amountCents: 100, id: "no es un cuid" }, "INVALID_ID"],
      ];
      for (const [body, code] of cases) {
        const reply = await create(ana, body);
        expect(reply.status, `${code}: ${reply.text}`).toBe(422);
        expect(reply.json?.["code"], JSON.stringify(body)).toBe(code);
        // El texto para el usuario sale de los mensajes del módulo, nunca la clave ni el genérico.
        expect(String(reply.json?.["message"])).not.toMatch(/^errors\.|^expenses\.|Ha ocurrido/);
      }
      expect(await count()).toBe(before);
    });

    const PURCHASE = { merchantName: "Súper Ejemplo", merchantAddress: "Calle Mayor 1, Vigo", merchantTaxId: "B-00000000", receiptNumber: "0042-017-123456", purchaseTime: "18:42" };

    it("RF-GAS-01 CA8, RF-GAS-04 CA7, RF-GAS-06 CA4, RF-GAS-07: los datos de la compra se guardan todos, algunos o ninguno; editar quita uno o todos sin tocar el resto; se busca por comercio y número, y no van a la actividad", async () => {
      expect((await created(ana, { description: "Sin datos", amountCents: 100 }))["purchase"]).toBeNull();
      const some = await created(ana, { description: "Solo tienda", amountCents: 100, purchase: { merchantName: " Bodega\n Núñez " } });
      expect(some["purchase"]).toEqual({ merchantName: "Bodega Núñez", merchantAddress: null, merchantTaxId: null, receiptNumber: null, purchaseTime: null });
      const all = await created(ana, { description: "Compra con ticket", amountCents: 4321, purchase: PURCHASE });
      expect(all).toMatchObject({ purchase: PURCHASE, possibleDuplicateId: null });
      const url = E(`/expenses/${String(all["id"])}`);
      const found = async (q: string) => ((await ana.get(E(`/expenses?${new URLSearchParams({ q })}`))).json as { items: Array<{ id: string }> }).items.map((item) => item.id);
      for (const q of ["super ejemplo", "0042-017-123456", "mayor vigo", "ticket SÚPER"]) expect(await found(q), q).toEqual([all["id"]]);
      expect(await found("nunez")).toEqual([some["id"]]);

      // Lo que no se envía no se toca, tampoco al cambiar otra cosa.
      expect((await ana.send("PATCH", url, { notes: "x" })).json).toMatchObject({ purchase: PURCHASE });
      expect((await ana.send("PATCH", url, { purchase: { merchantAddress: null, purchaseTime: "09:05" } })).json).toMatchObject({ purchase: { ...PURCHASE, merchantAddress: null, purchaseTime: "09:05" } });
      expect(await found("mayor vigo")).toEqual([]);
      const bad = await ana.send("PATCH", url, { purchase: { purchaseTime: "25:00" } });
      expect([bad.status, bad.json?.["code"]]).toEqual([422, "INVALID_PURCHASE"]);
      expect((await ana.send("PATCH", url, { purchase: null })).json).toMatchObject({ purchase: null });
      expect(await found("super ejemplo")).toEqual([]);

      const activity = await integrationDb().selectFrom("core_activity").select(["summaryParams", "changes"]).where("householdId", "=", casa).execute();
      expect(JSON.stringify(activity)).not.toMatch(/Súper Ejemplo|B-00000000|0042-017/);
      for (const id of [some["id"], all["id"]]) expect((await ana.send("DELETE", E(`/expenses/${String(id)}`))).status).toBe(200);
    });

    it("RF-GAS-01 CA9: el mismo NIF, número, fecha e importe avisa con el id del otro y se guarda; si falta o cambia algo, o es de otro hogar, no", async () => {
      const first = await created(ana, { description: "Original", amountCents: 777, purchase: PURCHASE });
      const again = { description: "Repetido", amountCents: 777, purchase: { ...PURCHASE, merchantName: null, merchantTaxId: "b00000000", receiptNumber: "0042 017 123456" } };
      const second = await created(carlos, again);
      expect(second["possibleDuplicateId"]).toBe(first["id"]);
      expect((await ana.get(E(`/expenses/${String(first["id"])}`))).json?.["possibleDuplicateId"]).toBe(second["id"]);
      const ids = [first["id"], second["id"]];
      for (const change of [{ amountCents: 778 }, { date: addToPlainDate(today(), { days: -1 }) }, { purchase: { ...PURCHASE, receiptNumber: null } }, { purchase: { ...PURCHASE, merchantTaxId: "B00000001" } }]) {
        const other = await created(ana, { ...again, ...change });
        expect(other["possibleDuplicateId"], JSON.stringify(change)).toBeNull();
        ids.push(other["id"]);
      }
      const elsewhere = await ana.send("POST", H(otra, "/expenses/expenses"), again);
      expect(elsewhere.status, elsewhere.text).toBe(201);
      expect(elsewhere.json?.["possibleDuplicateId"]).toBeNull();
      expect((await ana.send("DELETE", H(otra, `/expenses/expenses/${String(elsewhere.json?.["id"])}`))).status).toBe(200);
      for (const id of ids) expect((await ana.send("DELETE", E(`/expenses/${String(id)}`))).status).toBe(200);
    });

    it("RF-GAS-01 CA6: reenviar un alta con el mismo identificador de cliente devuelve el gasto existente sin duplicarlo; el mismo identificador con otro contenido es un conflicto", async () => {
      const id = createId();
      const body = { id, description: "Taxi", amountCents: 1800 };
      const first = await created(ana, body);
      expect(first["id"]).toBe(id);
      const before = await balances();

      const again = await create(ana, body);
      expect(again.status, again.text).toBe(201);
      expect(again.json).toEqual(first);
      // Dos reenvíos a la vez, además: ninguno duplica.
      const racing = await Promise.all([create(ana, body), create(ana, body)]);
      for (const reply of racing) expect(reply.json?.["id"], reply.text).toBe(id);
      expect((await integrationDb().selectFrom("expenses_expense").select("id").where("id", "=", id).execute()).length).toBe(1);
      expect(await balances()).toEqual(before);

      const other = await create(ana, { ...body, amountCents: 1900 });
      expect(other.status, other.text).toBe(409);
      // El identificador de un gasto de OTRO hogar tampoco se puede reutilizar, y no revela nada.
      const foreign = await ana.send("POST", H(otra, "/expenses/expenses"), body);
      expect(foreign.status, foreign.text).toBe(409);
      expect(foreign.text).not.toContain("Taxi");
      await assertInvariants();
    });

    it("RF-GAS-01 CA6 (huella): el reenvío se compara con la entrada ORIGINAL, no con el gasto actual: tras editarlo, y con el hogar ya en «Saldando cuentas», devuelve el gasto; otro contenido sigue siendo 409", async () => {
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Reenvíos", type: "HOME" })).json?.["id"]);
      const X = (rest: string) => H(household, `/expenses${rest}`);
      const id = createId();
      const body = { id, description: "Cena", amountCents: 3000, notes: "  con postre ", tagIds: [] };
      const first = await ana.send("POST", X("/expenses"), body);
      expect(first.status, first.text).toBe(201);
      const stored = await integrationDb().selectFrom("expenses_expense").select("clientInputHash").where("id", "=", id).executeTakeFirstOrThrow();
      expect(stored.clientInputHash).toMatch(/^[0-9a-f]{64}$/);
      // El mismo contenido con las claves en otro orden es la misma alta.
      const reordered = await ana.send("POST", X("/expenses"), { tagIds: [], notes: "  con postre ", amountCents: 3000, description: "Cena", id });
      expect(reordered.status, reordered.text).toBe(201);

      // Alguien lo edita después: el reenvío del alta original sigue siendo «la misma alta».
      const edited = await ana.send("PATCH", X(`/expenses/${id}`), { description: "Cena de cumpleaños", amountCents: 4500 });
      expect(edited.status, edited.text).toBe(200);
      const resent = await ana.send("POST", X("/expenses"), body);
      expect(resent.status, resent.text).toBe(201);
      expect(resent.json).toMatchObject({ id, description: "Cena de cumpleaños", amountCents: 4500 });
      // Lo que coincide con el estado ACTUAL, pero no con el alta, no es la misma alta.
      const current = await ana.send("POST", X("/expenses"), { ...body, description: "Cena de cumpleaños", amountCents: 4500 });
      expect(current.status, current.text).toBe(409);
      expect((current.json?.["data"] as Record<string, unknown> | undefined)?.["reason"]).toBe("expense-id-reused");

      // El hogar pasa a «Saldando cuentas» después del alta: el reenvío la reconoce igual, sin escribir.
      await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", household).execute();
      const late = await ana.send("POST", X("/expenses"), body);
      expect(late.status, late.text).toBe(201);
      expect(late.json?.["id"]).toBe(id);
      // Otro contenido con ese id: 409 de identificador reutilizado; un alta nueva, el hogar no admite cambios.
      expect((await ana.send("POST", X("/expenses"), { ...body, amountCents: 1 })).json?.["data"]).toMatchObject({ reason: "expense-id-reused" });
      expect((await ana.send("POST", X("/expenses"), { ...body, id: createId() })).json?.["code"]).toBe("HOUSEHOLD_NOT_WRITABLE");
      // Archivado, el núcleo rechaza TODA escritura antes de llegar a Gastos (RF-NUC-25), también el reenvío.
      await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", household).execute();
      expect((await ana.send("POST", X("/expenses"), body)).json?.["code"]).toBe("HOUSEHOLD_NOT_WRITABLE");
      expect((await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", household).execute()).length).toBe(1);
      // Sin `id` de cliente no hay huella.
      await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", household).execute();
      const plain = await ana.send("POST", X("/expenses"), { description: "Sin id", amountCents: 100 });
      expect((await integrationDb().selectFrom("expenses_expense").select("clientInputHash").where("id", "=", String(plain.json?.["id"])).executeTakeFirstOrThrow()).clientInputHash).toBeNull();
    });

    it("RF-GAS-01 CA6 (gastos sin huella): un gasto creado con id de cliente antes de guardar la huella se sigue comparando con su contenido explícito", async () => {
      const id = createId();
      const body = { id, description: "Antiguo", amountCents: 700 };
      await created(ana, body);
      await integrationDb().updateTable("expenses_expense").set({ clientInputHash: null }).where("id", "=", id).execute();
      expect((await create(ana, body)).status).toBe(201);
      expect((await create(ana, { ...body, amountCents: 701 })).status).toBe(409);
    });

    it("RF-GAS-01 CA7, RF-GAS-04 CA3 (baja simultánea): el alta y la edición congelan la pertenencia al hogar; un gasto que se cruza con la baja de quien paga o participa espera a que la baja termine y la ve (422), nunca queda a nombre de quien salió a la vez", async () => {
      // Alta: la baja de Hugo está escrita y sin confirmar cuando llega el gasto a su nombre.
      const hugo = await join(casa, "Hugo", "MEMBER");
      const leaving = await holdInTransaction((trx) => trx.updateTable("core_member").set({ status: "LEFT", leftAt: new Date(), updatedAt: new Date() }).where("id", "=", hugo).execute());
      const paid = create(ana, { description: "Pagado por Hugo", amountCents: 1000, paidByMemberId: hugo });
      const shared = create(ana, { description: "Con Hugo", amountCents: 1000, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: hugo }] } });
      // Sin el bloqueo, las dos altas no esperarían: leerían a Hugo ACTIVO y se guardarían.
      await waitForLockWaiters(2);
      await leaving.release();
      expect((await paid).json?.["code"]).toBe("INVALID_PAYER");
      expect((await shared).json?.["code"]).toBe("SPLIT_MEMBER_INVALID");
      expect(await integrationDb().selectFrom("expenses_split").select("id").where("memberId", "=", hugo).execute()).toEqual([]);

      // Edición: pasar el gasto a Íñigo mientras Íñigo sale.
      const inigo = await join(casa, "Íñigo", "MEMBER");
      const expense = await created(ana, { description: "Para Íñigo", amountCents: 600 });
      const goingAway = await holdInTransaction((trx) => trx.updateTable("core_member").set({ status: "LEFT", leftAt: new Date(), updatedAt: new Date() }).where("id", "=", inigo).execute());
      const moved = ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), { paidByMemberId: inigo, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: inigo }] } });
      await waitForLockWaiters(1);
      await goingAway.release();
      expect((await moved).json?.["code"]).toBe("INVALID_PAYER");
      expect((await ana.get(E(`/expenses/${String(expense["id"])}`))).json).toMatchObject({ paidByMemberId: m.ana });
      await assertInvariants();
    });

    it("RF-GAS-01 CA7, RF-NUC-38 (baja por la API a la vez que altas): la baja y los gastos que se cruzan con ella terminan todos, sin interbloqueo: cada gasto se guarda antes de la baja o ve al miembro fuera (422)", async () => {
      for (let round = 0; round < 4; round += 1) {
        const gone = await join(casa, `Carrera ${round}`, "MEMBER");
        const replies = await Promise.all([
          ana.send("DELETE", H(casa, `/members/${gone}`), {}),
          create(ana, { description: `Carrera ${round}`, amountCents: 900, paidByMemberId: gone }),
          create(dani, { description: `Carrera ${round} b`, amountCents: 900, split: { strategy: "EQUAL", participants: [{ memberId: m.dani }, { memberId: gone }] } }),
        ]);
        const [removal, ...creations] = replies;
        expect(removal?.status, removal?.text).toBe(200);
        for (const reply of creations) expect([201, 422], reply.text).toContain(reply.status);
        // Un interbloqueo respondería 500 en alguna de las tres; la baja siempre termina.
        expect((await integrationDb().selectFrom("core_member").select("status").where("id", "=", gone).executeTakeFirstOrThrow()).status).toBe("REMOVED");
      }
      await assertInvariants();
    });

    it("RF-GAS-01 CA4 (Idempotency-Key): la misma clave de idempotencia devuelve la misma respuesta y crea un solo gasto", async () => {
      const key = createId();
      const body = { description: "Parking", amountCents: 350 };
      const first = await ana.send("POST", E("/expenses"), body, { "idempotency-key": key });
      const second = await ana.send("POST", E("/expenses"), body, { "idempotency-key": key });
      expect(first.status, first.text).toBe(201);
      expect(second.status, second.text).toBe(201);
      expect(second.json?.["id"]).toBe(first.json?.["id"]);
      const rows = await integrationDb().selectFrom("expenses_expense").select("id").where("householdId", "=", casa).where("description", "=", "Parking").execute();
      expect(rows.length).toBe(1);
    });

    it("RF-GAS-02: la fecha se puede informar; más de un día en el futuro (en la zona del hogar) se rechaza, y editarla mueve la fecha del asiento sin tocar importes", async () => {
      const tomorrow = addToPlainDate(today(), { days: 1 });
      const tooFar = addToPlainDate(today(), { days: 2 });
      expect((await create(ana, { description: "Futuro", amountCents: 100, date: tooFar })).json?.["code"]).toBe("INVALID_DATE");
      expect((await created(ana, { description: "Mañana", amountCents: 100, date: tomorrow }))["date"]).toBe(tomorrow);

      const expense = await created(ana, { description: "Antiguo", amountCents: 900, date: "2024-02-29" });
      expect(expense["date"]).toBe("2024-02-29");
      const before = await balances();
      const edited = await ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), { date: "2025-12-31" });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json?.["date"]).toBe("2025-12-31");
      expect(amounts(edited.json)).toEqual(amounts(expense));
      expect(await balances()).toEqual(before);
      expect((await ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), { date: tooFar })).json?.["code"]).toBe("INVALID_DATE");
      // `assertInvariants` comprueba que `postedDate` del asiento sigue a la fecha del gasto.
      await assertInvariants();
    });

    it("RF-GAS-03: en el hogar personal el gasto tiene una sola parte por el total, no genera asiento y el saldo es cero", async () => {
      const reply = await ana.send("POST", H(personal, "/expenses/expenses"), { description: "Café", amountCents: 150 });
      expect(reply.status, reply.text).toBe(201);
      const me = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", personal).executeTakeFirstOrThrow()).id;
      expect(splitsOf(reply.json)).toEqual([{ memberId: me, amountCents: 150, inputValue: null }]);
      expect((await integrationDb().selectFrom("expenses_ledger_transaction").select("id").where("householdId", "=", personal).execute()).length).toBe(0);
      expect(await balances(ana, personal)).toEqual({ [me]: 0 });
      await assertInvariants(personal);
    });

    it("RF-GAS-04 CA1: cambiar solo quien paga no toca las partes y vuelve a publicar el asiento", async () => {
      const expense = await created(ana, { description: "Cena", amountCents: 4000, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: m.dani }] } });
      const base = await balances();
      const edited = await ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), { paidByMemberId: m.dani });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json?.["paidByMemberId"]).toBe(m.dani);
      expect(splitsOf(edited.json)).toEqual(splitsOf(expense));
      const after = await balances();
      expect((after[m.ana] ?? 0) - (base[m.ana] ?? 0)).toBe(-4000);
      expect((after[m.dani] ?? 0) - (base[m.dani] ?? 0)).toBe(4000);
      await assertInvariants();
    });

    it("RF-GAS-04 CA2, RF-GAS-17: cambiar el importe sin enviar reparto reaplica la estrategia guardada (iguales, pesos, porcentajes, exactos reescalados y favor)", async () => {
      const edit = async (split: Record<string, unknown>, amountCents: number, next: number) => {
        const expense = await created(ana, { description: "Recalcular", amountCents, split });
        const edited = await ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), { amountCents: next });
        expect(edited.status, edited.text).toBe(200);
        expect(edited.json?.["splitStrategy"]).toBe(split["strategy"]);
        return splitsOf(edited.json).map((part) => part.amountCents);
      };
      const three = [m.ana, m.dani, m.carlos];
      expect(await edit({ strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: m.dani }] }, 1000, 1001)).toEqual([501, 500]);
      expect(await edit({ strategy: "SHARES", participants: three.map((memberId, index) => ({ memberId, value: [2, 2, 1][index] })) }, 1000, 2000)).toEqual([800, 800, 400]);
      expect(await edit({ strategy: "PERCENT", participants: three.map((memberId, index) => ({ memberId, value: [3333, 3333, 3334][index] })) }, 1000, 2000)).toEqual([667, 666, 667]);
      // RF-GAS-17 CA1: CUSTOM 1000/1000/1000 a un total de 1000 → 334/333/333.
      expect(await edit({ strategy: "CUSTOM", participants: three.map((memberId) => ({ memberId, value: 1000 })) }, 3000, 1000)).toEqual([334, 333, 333]);
      expect(await edit({ strategy: "EXCLUSIVE", participants: [{ memberId: m.eva }] }, 1000, 2500)).toEqual([2500]);
      await assertInvariants();
    });

    it("RF-GAS-17 (CUSTOM recuerda lo tecleado): 3,33 / 3,33 / 3,34 → 0,01 → 10,00 vuelve exactamente al reparto de origen", async () => {
      const three = [m.ana, m.dani, m.carlos];
      const expense = await created(ana, { description: "Ida y vuelta", amountCents: 1000, split: { strategy: "CUSTOM", participants: three.map((memberId, index) => ({ memberId, value: [333, 333, 334][index] })) } });
      const origin = splitsOf(expense);
      expect(origin.map((part) => [part.amountCents, part.inputValue])).toEqual([[333, 333], [333, 333], [334, 334]]);
      const path = E(`/expenses/${String(expense["id"])}`);
      const there = await ana.send("PATCH", path, { amountCents: 1 });
      expect(there.status, there.text).toBe(200);
      expect(splitsOf(there.json).map((part) => [part.amountCents, part.inputValue])).toEqual([[0, 333], [0, 333], [1, 334]]);
      const back = await ana.send("PATCH", path, { amountCents: 1000 });
      expect(back.status, back.text).toBe(200);
      expect(back.json?.["splitStrategy"]).toBe("CUSTOM");
      expect(splitsOf(back.json)).toEqual(origin);
      // Un gasto guardado sin lo tecleado (anterior a este cambio) reescala desde sus partes.
      await integrationDb().updateTable("expenses_split").set({ inputValue: null }).where("expenseId", "=", String(expense["id"])).execute();
      const legacy = await ana.send("PATCH", path, { amountCents: 2000 });
      expect(legacy.status, legacy.text).toBe(200);
      expect(splitsOf(legacy.json).map((part) => [part.amountCents, part.inputValue])).toEqual([[666, 333], [666, 333], [668, 334]]);
      await assertInvariants();
    });

    it("RF-GAS-04 CA3: se puede cambiar la estrategia de reparto de un gasto existente", async () => {
      const expense = await created(ana, { description: "Regalo", amountCents: 3000 });
      const edited = await ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), {
        split: { strategy: "PERCENT", participants: [{ memberId: m.ana, value: 2500 }, { memberId: m.nico, value: 7500 }] },
        notes: "Para el cumpleaños",
      });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json).toMatchObject({ splitStrategy: "PERCENT", notes: "Para el cumpleaños" });
      expect(splitsOf(edited.json)).toEqual([
        { memberId: m.ana, amountCents: 750, inputValue: 2500 },
        { memberId: m.nico, amountCents: 2250, inputValue: 7500 },
      ]);
      // Una edición que no cumple deja el gasto como estaba.
      const broken = await ana.send("PATCH", E(`/expenses/${String(expense["id"])}`), { amountCents: 5000, split: { strategy: "CUSTOM", participants: [{ memberId: m.ana, value: 1 }] } });
      expect(broken.json?.["code"]).toBe("SPLIT_SUM_MISMATCH");
      expect((await ana.get(E(`/expenses/${String(expense["id"])}`))).json).toEqual(edited.json);
      await assertInvariants();
    });

    it("RF-GAS-04 (concurrencia): dos ediciones simultáneas del mismo gasto se aplican de una en una; partes, asiento y saldos cuadran con el estado final", async () => {
      const expense = await created(ana, { description: "Concurrente", amountCents: 1000 });
      const url = E(`/expenses/${String(expense["id"])}`);
      for (let round = 0; round < 5; round += 1) {
        const replies = await Promise.all([
          ana.send("PATCH", url, { amountCents: 1111 + round }),
          dani.send("PATCH", url, { amountCents: 7777 + round, paidByMemberId: m.dani }),
          carlos.send("PATCH", url, { split: { strategy: "SHARES", participants: [{ memberId: m.ana, value: 3 }, { memberId: m.carlos, value: 1 }] } }),
          ana.send("PATCH", url, { paidByMemberId: m.eva }),
        ]);
        for (const reply of replies) expect(reply.status, reply.text).toBe(200);
        const final = await ana.get(url);
        expect([1111 + round, 7777 + round]).toContain(final.json?.["amountCents"]);
        expect(splitsOf(final.json).reduce((sum, part) => sum + part.amountCents, 0)).toBe(final.json?.["amountCents"]);
        await assertInvariants();
      }
      // Borrar y editar a la vez: gane quien gane, no queda asiento huérfano.
      const racing = await Promise.all([ana.send("DELETE", url), dani.send("PATCH", url, { amountCents: 42 })]);
      expect(racing[0]?.status, racing[0]?.text).toBe(200);
      expect([200, 404]).toContain(racing[1]?.status);
      expect((await ana.get(url)).status).toBe(404);
      await assertInvariants();
    });

    it("RF-GAS-05 (sin ticket): borrar un gasto elimina sus partes, etiquetas y asiento, y el saldo vuelve a ser el de antes", async () => {
      const before = await balances();
      const tag = await ana.send("POST", E("/tags"), { name: "Borrable" });
      const expense = await created(ana, { description: "Para borrar", amountCents: 3333, tagIds: [tag.json?.["id"]] });
      const id = String(expense["id"]);
      expect(await balances()).not.toEqual(before);

      const removed = await ana.send("DELETE", E(`/expenses/${id}`));
      expect(removed.status, removed.text).toBe(200);
      expect(removed.json).toEqual({ id });
      expect((await ana.get(E(`/expenses/${id}`))).status).toBe(404);
      expect((await ana.send("DELETE", E(`/expenses/${id}`))).status).toBe(404);
      const db = integrationDb();
      expect((await db.selectFrom("expenses_split").select("id").where("expenseId", "=", id).execute()).length).toBe(0);
      expect((await db.selectFrom("expenses_expense_tag").select("id").where("expenseId", "=", id).execute()).length).toBe(0);
      expect((await db.selectFrom("expenses_ledger_transaction").select("id").where("expenseId", "=", id).execute()).length).toBe(0);
      expect(await balances()).toEqual(before);
      await assertInvariants();
    });

    it("RF-GAS-06 (sin ticket ni origen): el detalle trae pagador, partes en orden canónico, resumen del reparto, notas y etiquetas", async () => {
      const tag = await ana.send("POST", E("/tags"), { name: "Detalle", color: "#112233" });
      const expense = await created(dani, {
        description: "Farmacia",
        amountCents: 1001,
        notes: "  Receta  ",
        tagIds: [tag.json?.["id"]],
        // Participantes en desorden: la respuesta va en orden canónico.
        split: { strategy: "EQUAL", participants: [{ memberId: m.nico }, { memberId: m.ana }] },
      });
      const detail = await eva.get(E(`/expenses/${String(expense["id"])}`));
      expect(detail.status).toBe(200);
      expect(detail.json).toMatchObject({ description: "Farmacia", paidByMemberId: m.dani, createdByMemberId: m.dani, notes: "Receta", tags: [{ name: "Detalle", color: "#112233" }], splitSummary: "A partes iguales entre 2" });
      expect(splitsOf(detail.json)).toEqual([
        { memberId: m.ana, amountCents: 501, inputValue: null },
        { memberId: m.nico, amountCents: 500, inputValue: null },
      ]);
      const exclusive = await created(ana, { description: "Favor", amountCents: 500, split: { strategy: "EXCLUSIVE", participants: [{ memberId: m.nico }] } });
      expect(exclusive["splitSummary"]).toBe("Solo para Nico");
    });
  });

  // ------------------------------------------------------------------ 3.1 Listado

  describe("listado", () => {
    it("RF-GAS-07 (sin origen ni ticket): pagina por cursor por fecha descendente y filtra en el servidor por texto, categoría, etiqueta, pagador y fechas, con el resumen del filtro completo", async () => {
      const tag = String((await ana.send("POST", E("/tags"), { name: "Listado" })).json?.["id"]);
      const food = "sys_food";
      const seeded = [
        { description: "Menú del día LISTADO", amountCents: 1200, date: "2023-05-01", categoryId: food },
        { description: "Canción 100% LISTADO", amountCents: 300, date: "2023-05-02", tagIds: [tag] },
        { description: "Árbol_de Navidad LISTADO", amountCents: 4500, date: "2023-05-03", paidByMemberId: m.eva },
        { description: "Pan listado", amountCents: 100, date: "2023-05-03", categoryId: food, tagIds: [tag] },
        { description: "Otra cosa", amountCents: 999, date: "2023-05-04" },
      ];
      for (const body of seeded) await created(ana, body);

      const list = async (query: string) => {
        const reply = await ana.get(E(`/expenses?${query}`));
        expect(reply.status, reply.text).toBe(200);
        return reply.json as { items: Array<Record<string, unknown>>; nextCursor: string | null; summary: { count: number; totalCents: number } };
      };
      const names = (page: { items: Array<Record<string, unknown>> }) => page.items.map((item) => item["description"]);
      const window = "from=2023-05-01&to=2023-05-04";

      // Paginación: de dos en dos, sin repetir ni saltarse nada; el resumen es del filtro entero.
      const seen: unknown[] = [];
      let cursor: string | null = null;
      do {
        const page = await list(`${window}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
        expect(page.summary).toEqual({ count: 5, totalCents: 7099 });
        expect(page.items.length).toBeLessThanOrEqual(2);
        seen.push(...names(page));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen.length).toBe(5);
      expect(seen[0]).toBe("Otra cosa");
      expect(seen[4]).toBe("Menú del día LISTADO");
      expect(new Set(seen).size).toBe(5);

      // Texto: sin distinguir mayúsculas ni tildes, y con los comodines como texto literal.
      expect((await list(`${window}&q=listado`)).summary).toEqual({ count: 4, totalCents: 6100 });
      expect(names(await list(`${window}&q=MENU`))).toEqual(["Menú del día LISTADO"]);
      expect(names(await list(`${window}&q=${encodeURIComponent("100%")}`))).toEqual(["Canción 100% LISTADO"]);
      expect(names(await list(`${window}&q=${encodeURIComponent("l_d")}`))).toEqual(["Árbol_de Navidad LISTADO"]);
      expect((await list(`${window}&q=${encodeURIComponent("%")}`)).summary.count).toBe(1);

      expect((await list(`${window}&categoryIds=${food}`)).summary).toEqual({ count: 2, totalCents: 1300 });
      expect((await list(`${window}&tagIds=${tag}`)).summary).toEqual({ count: 2, totalCents: 400 });
      expect((await list(`${window}&categoryIds=${food}&tagIds=${tag}`)).summary).toEqual({ count: 1, totalCents: 100 });
      expect(names(await list(`${window}&paidByMemberId=${m.eva}`))).toEqual(["Árbol_de Navidad LISTADO"]);
      expect((await list("from=2023-05-03&to=2023-05-03")).summary).toEqual({ count: 2, totalCents: 4600 });
      expect((await list("from=2023-06-01&to=2023-06-30")).summary).toEqual({ count: 0, totalCents: 0 });
      expect((await ana.get(E("/expenses?from=ayer"))).status).toBe(422);
    });
  });

  // ------------------------------------------------------------------ 3.2 Reparto

  describe("pagador y reparto", () => {
    it("RF-GAS-10 CA1, RF-GAS-18: se registra un gasto pagado por otra persona, también por un miembro sin cuenta", async () => {
      const expense = await created(ana, { description: "Lo pagó Nico", amountCents: 600, paidByMemberId: m.nico, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: m.nico }] } });
      expect(expense).toMatchObject({ paidByMemberId: m.nico, createdByMemberId: m.ana });
      await assertInvariants();
    });

    it("RF-GAS-11 CA1 a CA3, RF-GAS-16: a partes iguales entre una lista explícita; el céntimo sobrante va por orden canónico, pague quien pague", async () => {
      const equal = (ids: string[]) => ({ strategy: "EQUAL", participants: ids.map((memberId) => ({ memberId })) });
      // Los mismos participantes en otro orden y con otro pagador: mismas partes.
      const first = await created(ana, { description: "100 entre 3", amountCents: 100, split: equal([m.carlos, m.ana, m.dani]) });
      const second = await created(eva, { description: "100 entre 3", amountCents: 100, paidByMemberId: m.carlos, split: equal([m.dani, m.carlos, m.ana]) });
      expect(amounts(first)).toEqual({ [m.ana]: 34, [m.dani]: 33, [m.carlos]: 33 });
      expect(splitsOf(second)).toEqual(splitsOf(first));
      expect(Object.values(amounts(await created(ana, { description: "2067 entre 2", amountCents: 2067, split: equal([m.dani, m.ana]) })))).toEqual([1034, 1033]);
      expect(splitsOf(await created(ana, { description: "1 entre 2", amountCents: 1, split: equal([m.ana, m.dani]) })).map((part) => part.amountCents)).toEqual([1, 0]);
      // En un hogar de 5, entre 3: los otros 2 no tienen fila de parte.
      expect(splitsOf(first).length).toBe(3);
      expect(splitsOf(await created(ana, { description: "Solo Eva", amountCents: 777, split: equal([m.eva]) }))).toEqual([{ memberId: m.eva, amountCents: 777, inputValue: null }]);
      await assertInvariants();
    });

    it("RF-GAS-12: importes exactos, con ceros y sin incluir a todos; si no suman, negativos, no enteros, repetidos o de un no miembro → 422 con su código", async () => {
      const custom = (parts: Array<[string, number]>) => ({ strategy: "CUSTOM", participants: parts.map(([memberId, value]) => ({ memberId, value })) });
      const ok = await created(ana, { description: "Exactos", amountCents: 1000, split: custom([[m.dani, 1000], [m.ana, 0]]) });
      expect(splitsOf(ok)).toEqual([
        // Lo tecleado se guarda en `inputValue`: es la base de su reescalado (RF-GAS-17).
        { memberId: m.ana, amountCents: 0, inputValue: 0 },
        { memberId: m.dani, amountCents: 1000, inputValue: 1000 },
      ]);
      const code = async (split: unknown) => {
        const reply = await create(ana, { description: "Exactos", amountCents: 1000, split });
        expect(reply.status, reply.text).toBe(422);
        return reply.json?.["code"];
      };
      expect(await code(custom([[m.ana, 400], [m.dani, 500]]))).toBe("SPLIT_SUM_MISMATCH");
      expect(await code(custom([[m.ana, 1100], [m.dani, -100]]))).toBe("SPLIT_INVALID");
      expect(await code(custom([[m.ana, 500.5], [m.dani, 499.5]]))).toBe("SPLIT_INVALID");
      expect(await code(custom([[m.ana, 500], [m.ana, 500]]))).toBe("SPLIT_INVALID");
      expect(await code(custom([[m.ana, 500], [m.otraAna, 500]]))).toBe("SPLIT_MEMBER_INVALID");
      expect(await code(custom([[m.ana, 500], ["no-existe", 500]]))).toBe("SPLIT_MEMBER_INVALID");
      expect(await code({ strategy: "CUSTOM", participants: [] })).toBe("SPLIT_INVALID");
      // `ITEMIZED` reparte por las líneas del ticket (RF-GAS-26): sin desglose no hay de dónde.
      expect(await code({ strategy: "ITEMIZED", participants: [{ memberId: m.ana }] })).toBe("SPLIT_INVALID");
    });

    it("RF-GAS-13: porcentajes en puntos básicos, guardados para poder reeditarlos; si no suman 10000 → 422 SPLIT_PERCENT_MISMATCH", async () => {
      const percent = (values: number[]) => ({ strategy: "PERCENT", participants: [m.ana, m.dani, m.carlos].map((memberId, index) => ({ memberId, value: values[index] })) });
      const expense = await created(ana, { description: "Porcentajes", amountCents: 1000, split: percent([3333, 3333, 3334]) });
      expect(expense["splitStrategy"]).toBe("PERCENT");
      expect(splitsOf(expense)).toEqual([
        { memberId: m.ana, amountCents: 333, inputValue: 3333 },
        { memberId: m.dani, amountCents: 333, inputValue: 3333 },
        { memberId: m.carlos, amountCents: 334, inputValue: 3334 },
      ]);
      const wrong = await create(ana, { description: "Porcentajes", amountCents: 1000, split: percent([3333, 3333, 3333]) });
      expect(wrong.status).toBe(422);
      expect(wrong.json?.["code"]).toBe("SPLIT_PERCENT_MISMATCH");
    });

    it("RF-GAS-14: pesos enteros; cada parte es proporcional a su peso", async () => {
      const shares = (values: number[]) => ({ strategy: "SHARES", participants: [m.ana, m.dani, m.nico].map((memberId, index) => ({ memberId, value: values[index] })) });
      const expense = await created(ana, { description: "Pesos", amountCents: 1000, split: shares([2, 2, 1]) });
      expect(splitsOf(expense).map((part) => [part.amountCents, part.inputValue])).toEqual([[400, 2], [400, 2], [200, 1]]);
      expect((await create(ana, { description: "Pesos", amountCents: 1000, split: shares([2, 0, 1]) })).json?.["code"]).toBe("SPLIT_INVALID");
    });

    it("RF-GAS-15: favor para alguien; quien paga no tiene parte y sin beneficiario → 422", async () => {
      const base = await balances();
      const expense = await created(ana, { description: "Favor", amountCents: 1000, split: { strategy: "EXCLUSIVE", participants: [{ memberId: m.dani }] } });
      expect(splitsOf(expense)).toEqual([{ memberId: m.dani, amountCents: 1000, inputValue: null }]);
      const after = await balances();
      expect((after[m.ana] ?? 0) - (base[m.ana] ?? 0)).toBe(1000);
      expect((after[m.dani] ?? 0) - (base[m.dani] ?? 0)).toBe(-1000);
      for (const participants of [[], [{ memberId: m.ana }, { memberId: m.dani }]]) {
        const reply = await create(ana, { description: "Favor", amountCents: 1000, split: { strategy: "EXCLUSIVE", participants } });
        expect(reply.status, reply.text).toBe(422);
      }
    });

    it("RF-GAS-18, RF-GAS-14 CA2, RF-GAS-20: el perfil de reparto y el reparto predeterminado del hogar deciden el reparto de los gastos NUEVOS, sin tocar los existentes", async () => {
      const profiles = await ana.get(E("/member-profiles"));
      expect(profiles.status).toBe(200);
      expect(profiles.json?.["items"]).toEqual([
        { memberId: m.ana, includeInDefaultSplit: true, defaultShares: 1, guardianMemberIds: [] },
        { memberId: m.dani, includeInDefaultSplit: true, defaultShares: 1, guardianMemberIds: [] },
        { memberId: m.carlos, includeInDefaultSplit: true, defaultShares: 1, guardianMemberIds: [] },
        { memberId: m.eva, includeInDefaultSplit: true, defaultShares: 1, guardianMemberIds: [] },
        // Por defecto, un miembro sin cuenta no entra en el reparto.
        { memberId: m.nico, includeInDefaultSplit: false, defaultShares: 1, guardianMemberIds: [] },
      ]);
      const old = await created(ana, { description: "Antes del cambio", amountCents: 1000 });

      // Nico entra con peso 1; Ana pesa 2; Eva y Carlos salen del reparto por defecto.
      expect((await ana.send("PUT", E(`/member-profiles/${m.nico}`), { includeInDefaultSplit: true })).json).toEqual({ memberId: m.nico, includeInDefaultSplit: true, defaultShares: 1, guardianMemberIds: [] });
      expect((await ana.send("PUT", E(`/member-profiles/${m.ana}`), { defaultShares: 2 })).status).toBe(200);
      for (const memberId of [m.eva, m.carlos]) expect((await dani.send("PUT", E(`/member-profiles/${memberId}`), { includeInDefaultSplit: false })).status).toBe(200);
      expect((await ana.get(E(`/member-profiles/${m.ana}`))).json).toEqual({ memberId: m.ana, includeInDefaultSplit: true, defaultShares: 2, guardianMemberIds: [] });

      // Con el ajuste en EQUAL los pesos no cuentan.
      expect((await ana.get(E("/settings"))).json).toMatchObject({ defaultSplitStrategy: "EQUAL" });
      const equal = await created(eva, { description: "Con perfiles", amountCents: 900 });
      expect(amounts(equal)).toEqual({ [m.ana]: 300, [m.dani]: 300, [m.nico]: 300 });

      const set = await dani.send("PUT", E("/settings"), { defaultSplitStrategy: "SHARES" });
      expect(set.status, set.text).toBe(200);
      expect(set.json).toMatchObject({ defaultSplitStrategy: "SHARES" });
      const shares = await created(eva, { description: "Por pesos", amountCents: 1000 });
      expect(shares["splitStrategy"]).toBe("SHARES");
      expect(splitsOf(shares)).toEqual([
        { memberId: m.ana, amountCents: 500, inputValue: 2 },
        { memberId: m.dani, amountCents: 250, inputValue: 1 },
        { memberId: m.nico, amountCents: 250, inputValue: 1 },
      ]);
      // RF-GAS-20 CA1 y RF-GAS-17 CA3: el gasto anterior no se ha recalculado.
      expect((await ana.get(E(`/expenses/${String(old["id"])}`))).json).toEqual(old);

      // Si nadie está incluido por defecto, el alta sin reparto pide elegirlo.
      for (const memberId of [m.ana, m.dani, m.nico]) await ana.send("PUT", E(`/member-profiles/${memberId}`), { includeInDefaultSplit: false });
      expect((await create(ana, { description: "Sin nadie", amountCents: 100 })).json?.["code"]).toBe("SPLIT_REQUIRED");

      // Validación (la forma la rechaza el contrato: 400) y miembros ajenos.
      expect((await ana.send("PUT", E(`/member-profiles/${m.ana}`), { defaultShares: 0 })).status).toBe(400);
      expect((await ana.send("PUT", E(`/member-profiles/${m.otraAna}`), { defaultShares: 3 })).status).toBe(404);
      expect((await ana.send("PUT", E("/settings"), { defaultSplitStrategy: "PERCENT" })).status).toBe(400);

      // Se deja todo como al principio para el resto de pruebas.
      for (const memberId of [m.ana, m.dani, m.carlos, m.eva]) await ana.send("PUT", E(`/member-profiles/${memberId}`), { includeInDefaultSplit: true, defaultShares: 1 });
      await ana.send("PUT", E("/settings"), { defaultSplitStrategy: "EQUAL" });
      await assertInvariants();
    });

    it("RF-GAS-10 CA2, RF-GAS-17 CA2 y CA3, RF-GAS-35 (ex miembros): quien sale del hogar conserva sus partes y su saldo; no entra en repartos nuevos y un favor a su nombre exige elegir reparto al cambiar el importe", async () => {
      const gone = await join(casa, "Gus", "MEMBER");
      const shared = await created(ana, { description: "Con Gus", amountCents: 1000, paidByMemberId: gone, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: gone }] } });
      const favor = await created(ana, { description: "Favor a Gus", amountCents: 400, split: { strategy: "EXCLUSIVE", participants: [{ memberId: gone }] } });
      const settled = await created(ana, { description: "Gus invita", amountCents: 100, paidByMemberId: gone, split: { strategy: "EXCLUSIVE", participants: [{ memberId: m.ana }] } });
      await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", gone).execute();

      // Sus gastos siguen igual y su saldo (500 − 400 + 100 = 200) sigue a la vista, marcado como ex miembro.
      expect((await ana.get(E(`/expenses/${String(shared["id"])}`))).json).toEqual(shared);
      const view = await ana.get(E("/balances"));
      expect(((view.json?.["members"] ?? []) as Array<Record<string, unknown>>).find((row) => row["memberId"] === gone)).toMatchObject({ status: "FORMER", balanceCents: 200, displayName: "Gus" });

      // No puede pagar ni participar en gastos nuevos.
      expect((await create(ana, { description: "Nuevo", amountCents: 100, paidByMemberId: gone })).json?.["code"]).toBe("INVALID_PAYER");
      expect((await create(ana, { description: "Nuevo", amountCents: 100, split: { strategy: "EQUAL", participants: [{ memberId: gone }] } })).json?.["code"]).toBe("SPLIT_MEMBER_INVALID");

      // Cambiar el importe: el reparto a iguales se reaplica entre los mismos; el favor pide elegir.
      const edited = await ana.send("PATCH", E(`/expenses/${String(shared["id"])}`), { amountCents: 2000 });
      expect(edited.status, edited.text).toBe(200);
      expect(amounts(edited.json)).toEqual({ [m.ana]: 1000, [gone]: 1000 });
      const required = await ana.send("PATCH", E(`/expenses/${String(favor["id"])}`), { amountCents: 800 });
      expect(required.status).toBe(422);
      expect(required.json?.["code"]).toBe("SPLIT_REQUIRED");
      const chosen = await ana.send("PATCH", E(`/expenses/${String(favor["id"])}`), { amountCents: 800, split: { strategy: "EXCLUSIVE", participants: [{ memberId: m.dani }] } });
      expect(chosen.status, chosen.text).toBe(200);

      // Con saldo cero, el ex miembro desaparece de los saldos (pregunta abierta 7: valor por defecto).
      await ana.send("DELETE", E(`/expenses/${String(shared["id"])}`));
      await ana.send("DELETE", E(`/expenses/${String(settled["id"])}`));
      expect(Object.keys(await balances())).not.toContain(gone);
      await assertInvariants();
    });
  });

  // ------------------------------------------------------------------ 3.4 Saldos

  describe("saldos y libro mayor", () => {
    it("RF-GAS-34: cada gasto publica un asiento que suma cero, idempotente por `expense:<id>`; un gasto que no mueve dinero entre miembros no deja asiento", async () => {
      const db = integrationDb();
      const expense = await created(ana, { description: "Asiento", amountCents: 1000, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }, { memberId: m.dani }, { memberId: m.carlos }] } });
      const id = String(expense["id"]);
      const entriesOf = async () =>
        (
          await db
            .selectFrom("expenses_ledger_entry")
            .innerJoin("expenses_ledger_transaction", "expenses_ledger_transaction.id", "expenses_ledger_entry.transactionId")
            .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
            .select(["expenses_ledger_account.memberId", "expenses_ledger_entry.amountCents", "expenses_ledger_transaction.kind", "expenses_ledger_transaction.dedupeKey"])
            .where("expenses_ledger_transaction.expenseId", "=", id)
            .execute()
        ).sort((a, b) => a.amountCents - b.amountCents);
      // Quien paga recibe el neto (1000 − su parte de 334); cada deudor, su parte en negativo.
      expect((await entriesOf()).map((entry) => [entry.memberId, entry.amountCents])).toEqual([[m.dani, -333], [m.carlos, -333], [m.ana, 666]].sort((a, b) => (a[1] as number) - (b[1] as number)));
      expect((await entriesOf()).every((entry) => entry.kind === "EXPENSE" && entry.dedupeKey === `expense:${id}`)).toBe(true);

      // Editar vuelve a publicar: sigue habiendo UN asiento con esa clave.
      await ana.send("PATCH", E(`/expenses/${id}`), { amountCents: 3000 });
      expect((await db.selectFrom("expenses_ledger_transaction").select("id").where("dedupeKey", "=", `expense:${id}`).execute()).length).toBe(1);
      expect((await entriesOf()).map((entry) => entry.amountCents)).toEqual([-1000, -1000, 2000]);

      // Todo para quien paga: sin asiento. Si luego deja de serlo, aparece.
      const own = await created(ana, { description: "Mío", amountCents: 500, split: { strategy: "EQUAL", participants: [{ memberId: m.ana }] } });
      const ownId = String(own["id"]);
      expect((await db.selectFrom("expenses_ledger_transaction").select("id").where("expenseId", "=", ownId).execute()).length).toBe(0);
      await ana.send("PATCH", E(`/expenses/${ownId}`), { paidByMemberId: m.dani });
      expect((await db.selectFrom("expenses_ledger_transaction").select("id").where("expenseId", "=", ownId).execute()).length).toBe(1);
      await ana.send("PATCH", E(`/expenses/${ownId}`), { paidByMemberId: m.ana });
      expect((await db.selectFrom("expenses_ledger_transaction").select("id").where("expenseId", "=", ownId).execute()).length).toBe(0);

      // La base de datos no admite un segundo asiento con la misma clave en el hogar.
      await expect(
        db.insertInto("expenses_ledger_transaction").values({ id: createId(), householdId: casa, kind: "EXPENSE", dedupeKey: `expense:${id}`, amountCents: 1, postedDate: "2026-01-01", expenseId: id }).execute(),
      ).rejects.toThrow();
      await assertInvariants();
    });

    it("RF-GAS-35, RF-GAS-36: los saldos suman cero y el plan «quién paga a quién» los deja a cero con N−1 pagos como mucho, igual para todos", async () => {
      // Un hogar nuevo, con cifras conocidas: A paga 9000 entre A, B y C; B paga 3000 entre los tres.
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Plan", type: "HOME" })).json?.["id"]);
      const a = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", household).executeTakeFirstOrThrow()).id;
      const b = await join(household, "Dani", "MEMBER", dani);
      const c = await join(household, "Cris", "LIMITED");
      const everyone = { strategy: "EQUAL", participants: [{ memberId: a }, { memberId: b }, { memberId: c }] };
      for (const body of [
        { description: "Alquiler", amountCents: 9000, split: everyone },
        { description: "Luz", amountCents: 3000, paidByMemberId: b, split: everyone },
      ]) {
        expect((await ana.send("POST", H(household, "/expenses/expenses"), body)).status).toBe(201);
      }
      const view = await ana.get(H(household, "/expenses/balances"));
      expect(view.status).toBe(200);
      expect(view.json?.["currency"]).toBe("EUR");
      expect(view.json?.["members"]).toEqual([
        { memberId: a, displayName: "Ana", status: "ACTIVE", hasAccount: true, balanceCents: 5000, pendingOutCents: 0, pendingInCents: 0, projectedCents: 5000 },
        { memberId: b, displayName: "Dani", status: "ACTIVE", hasAccount: true, balanceCents: -1000, pendingOutCents: 0, pendingInCents: 0, projectedCents: -1000 },
        { memberId: c, displayName: "Cris", status: "ACTIVE", hasAccount: false, balanceCents: -4000, pendingOutCents: 0, pendingInCents: 0, projectedCents: -4000 },
      ]);
      expect(view.json?.["plan"]).toEqual([
        { fromMemberId: c, toMemberId: a, amountCents: 4000 },
        { fromMemberId: b, toMemberId: a, amountCents: 1000 },
      ]);
      expect(view.json?.["myDebts"]).toEqual([]);
      // El mismo plan para otro miembro; `myDebts` es lo suyo.
      const asDani = await dani.get(H(household, "/expenses/balances"));
      expect(asDani.json?.["plan"]).toEqual(view.json?.["plan"]);
      expect(asDani.json?.["myDebts"]).toEqual([{ fromMemberId: b, toMemberId: a, amountCents: 1000 }]);
      await assertInvariants(household);
    });
  });

  // ------------------------------------------------------------------ 3.6 Categorías y etiquetas

  describe("categorías y etiquetas", () => {
    const palette = { emoji: "🎁", icon: "Gift", hex: "#f87171" };
    const categories = async (user: User = ana, householdId = casa) => ((await user.get(H(householdId, "/expenses/categories"))).json?.["items"] ?? []) as Array<Record<string, unknown>>;

    it("RF-GAS-44: el hogar ve las categorías de sistema (con el nombre traducido) y, detrás, las suyas; las de otro hogar no existen para él", async () => {
      const system = await categories();
      expect(system.length).toBe(11);
      expect(system.every((category) => category["isSystem"] === true && category["editable"] === false)).toBe(true);
      expect(system.find((category) => category["key"] === "other")).toMatchObject({ id: "sys_other", name: "Otro" });
      expect(system.find((category) => category["key"] === "food")).toMatchObject({ name: "Comida" });

      const mine = await ana.send("POST", E("/categories"), { name: "  Regalos de boda ", ...palette });
      expect(mine.status, mine.text).toBe(201);
      expect(mine.json).toMatchObject({ key: "regalos-de-boda", name: "Regalos de boda", isSystem: false, editable: true, ...palette });
      const all = await categories();
      expect(all.length).toBe(12);
      expect(all[all.length - 1]?.["id"]).toBe(mine.json?.["id"]);

      // El otro hogar de Ana no la ve ni puede usarla en un gasto.
      expect((await categories(ana, otra)).length).toBe(11);
      const foreign = await ana.send("POST", H(otra, "/expenses/expenses"), { description: "Cruce", amountCents: 100, categoryId: mine.json?.["id"] });
      expect(foreign.status).toBe(422);
      expect(foreign.json?.["code"]).toBe("INVALID_CATEGORY");
      // Y en el suyo sí.
      expect((await created(ana, { description: "Boda", amountCents: 100, categoryId: mine.json?.["id"] }))["categoryId"]).toBe(mine.json?.["id"]);
    });

    it("RF-GAS-45: crear, editar, duplicar y reordenar categorías personalizadas, con cada error y su código; las de sistema no se tocan", async () => {
      const code = async (body: Record<string, unknown>) => {
        const reply = await ana.send("POST", E("/categories"), body);
        expect([403, 409, 422], reply.text).toContain(reply.status);
        return reply.json?.["code"];
      };
      expect(await code({ name: " ", ...palette })).toBe("INVALID_LABEL");
      expect(await code({ name: "x".repeat(41), ...palette })).toBe("INVALID_LABEL");
      expect(await code({ name: "Viajes", ...palette, emoji: "ab" })).toBe("INVALID_EMOJI");
      expect(await code({ name: "Viajes", ...palette, icon: "NoExiste" })).toBe("INVALID_ICON");
      expect(await code({ name: "Viajes", ...palette, hex: "#123456" })).toBe("INVALID_COLOR");
      // CA2: una clave de sistema está reservada.
      expect(await code({ name: "Other", ...palette })).toBe("RESERVED_KEY");
      expect(await code({ name: "Food", ...palette })).toBe("RESERVED_KEY");

      const travel = await ana.send("POST", E("/categories"), { name: "Viajes", ...palette });
      expect(travel.status, travel.text).toBe(201);
      const id = String(travel.json?.["id"]);
      // Mismo nombre (misma clave): 409, también en una carrera.
      expect(await code({ name: "viajes", ...palette })).toBe("DUPLICATE_KEY");
      const racing = await Promise.all([ana.send("POST", E("/categories"), { name: "Carrera", ...palette }), dani.send("POST", E("/categories"), { name: "Carrera", ...palette })]);
      expect(racing.map((reply) => reply.status).sort()).toEqual([201, 409]);

      // Editar cambia el aspecto, no la clave.
      const edited = await ana.send("PATCH", E(`/categories/${id}`), { name: "Escapadas", hex: "#fb923c" });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json).toMatchObject({ id, key: "viajes", name: "Escapadas", hex: "#fb923c", emoji: "🎁" });
      expect((await ana.send("PATCH", E(`/categories/${id}`), {})).json?.["code"]).toBe("NOTHING_TO_UPDATE");
      expect((await ana.send("PATCH", E(`/categories/${id}`), { hex: "rojo" })).json?.["code"]).toBe("INVALID_COLOR");

      // Sistema: ni editar ni borrar (403 SYSTEM_CATEGORY); sí duplicar.
      const system = await ana.send("PATCH", E("/categories/sys_food"), { name: "Comidas" });
      expect(system.status).toBe(403);
      expect(system.json?.["code"]).toBe("SYSTEM_CATEGORY");
      expect((await ana.send("DELETE", E("/categories/sys_food"), { reassignTo: "sys_other" })).json?.["code"]).toBe("SYSTEM_CATEGORY");
      const copy = await ana.send("POST", E("/categories/sys_food/duplicate"));
      expect(copy.status, copy.text).toBe(201);
      expect(copy.json).toMatchObject({ key: "food-copia", name: "Comida (copia)", isSystem: false });
      const second = await ana.send("POST", E("/categories/sys_food/duplicate"));
      expect(second.json).toMatchObject({ key: "food-copia-2" });
      expect((await ana.send("POST", E("/categories/no-existe/duplicate"))).status).toBe(404);

      // Reordenar: exactamente las personalizadas, y siempre detrás de las de sistema.
      const custom = (await categories()).filter((category) => category["isSystem"] === false).map((category) => String(category["id"]));
      const reversed = [...custom].reverse();
      const reordered = await ana.send("PUT", E("/categories/order"), { ids: reversed });
      expect(reordered.status, reordered.text).toBe(200);
      const after = await categories();
      expect(after.slice(0, 11).every((category) => category["isSystem"] === true)).toBe(true);
      expect(after.slice(11).map((category) => category["id"])).toEqual(reversed);
      for (const ids of [custom.slice(1), [...custom, "sys_food"], [...custom.slice(1), custom[1]]]) {
        expect((await ana.send("PUT", E("/categories/order"), { ids })).json?.["code"]).toBe("INVALID_ORDER");
      }
    });

    it("RF-GAS-46 (sin series ni presupuestos): borrar una categoría personalizada pasa sus gastos a la de destino en la misma operación; sin destino, a sí misma o a una ajena → 422", async () => {
      const source = String((await ana.send("POST", E("/categories"), { name: "Caprichos", ...palette })).json?.["id"]);
      const foreign = String((await ana.send("POST", H(otra, "/expenses/categories"), { name: "Ajena", ...palette })).json?.["id"]);
      const expenses = [await created(ana, { description: "Capricho 1", amountCents: 100, categoryId: source }), await created(dani, { description: "Capricho 2", amountCents: 200, categoryId: source })];

      expect((await ana.send("DELETE", E(`/categories/${source}`))).json?.["code"]).toBe("REASSIGN_REQUIRED");
      expect((await ana.send("DELETE", E(`/categories/${source}`), { reassignTo: source })).json?.["code"]).toBe("REASSIGN_SELF");
      expect((await ana.send("DELETE", E(`/categories/${source}`), { reassignTo: foreign })).json?.["code"]).toBe("TARGET_NOT_FOUND");
      expect((await ana.send("DELETE", E(`/categories/${source}`), { reassignTo: "no-existe" })).json?.["code"]).toBe("TARGET_NOT_FOUND");
      expect((await ana.send("DELETE", E(`/categories/${foreign}`), { reassignTo: "sys_other" })).status).toBe(404);
      // Nada ha cambiado todavía.
      expect((await ana.get(E(`/expenses/${String(expenses[0]?.["id"])}`))).json?.["categoryId"]).toBe(source);

      const removed = await ana.send("DELETE", E(`/categories/${source}`), { reassignTo: "sys_shopping" });
      expect(removed.status, removed.text).toBe(200);
      expect(removed.json).toEqual({ id: source });
      for (const expense of expenses) expect((await ana.get(E(`/expenses/${String(expense["id"])}`))).json?.["categoryId"]).toBe("sys_shopping");
      expect((await categories()).some((category) => category["id"] === source)).toBe(false);
      expect((await integrationDb().selectFrom("expenses_expense").select("id").where("categoryId", "=", source).execute()).length).toBe(0);

      // Queda en la actividad del hogar, con el nombre de sistema traducido.
      const activity = await ana.get(H(casa, "/activity?limit=5"));
      const entry = ((activity.json?.["items"] ?? []) as Array<Record<string, unknown>>).find((item) => item["event"] === "expenses.category.deleted");
      expect(entry?.["summary"]).toBe("Se borró la categoría «Caprichos» y sus gastos pasaron a «Compras»");
      await assertInvariants();
    });

    it("RF-GAS-47: etiquetas de color por hogar, únicas sin distinguir mayúsculas; un gasto solo admite etiquetas de su hogar y borrar una etiqueta la quita de sus gastos", async () => {
      const blue = await carlos.send("POST", E("/tags"), { name: "  Viaje   a Oporto ", color: "#0EA5E9" });
      expect(blue.status, blue.text).toBe(201);
      expect(blue.json).toMatchObject({ name: "Viaje a Oporto", color: "#0ea5e9" });
      const plain = await carlos.send("POST", E("/tags"), { name: "Niños" });
      expect(plain.json?.["color"]).toBe("#8b5cf6");
      const dup = await ana.send("POST", E("/tags"), { name: "VIAJE A OPORTO" });
      expect(dup.status).toBe(409);
      expect(dup.json?.["code"]).toBe("DUPLICATE_TAG");
      expect((await ana.send("POST", E("/tags"), { name: "  " })).json?.["code"]).toBe("INVALID_TAG_NAME");
      expect((await ana.send("POST", E("/tags"), { name: "x".repeat(41) })).json?.["code"]).toBe("INVALID_TAG_NAME");
      expect((await ana.send("POST", E("/tags"), { name: "Color", color: "azul" })).json?.["code"]).toBe("INVALID_TAG_COLOR");

      const blueId = String(blue.json?.["id"]);
      const plainId = String(plain.json?.["id"]);
      const renamed = await carlos.send("PATCH", E(`/tags/${plainId}`), { name: "Peques", color: "#22c55e" });
      expect(renamed.json).toEqual({ id: plainId, name: "Peques", color: "#22c55e" });
      expect((await carlos.send("PATCH", E(`/tags/${plainId}`), { name: "viaje a oporto" })).status).toBe(409);
      expect((await carlos.send("PATCH", E("/tags/no-existe"), { name: "Nada" })).status).toBe(404);
      const names = (((await ana.get(E("/tags"))).json?.["items"] ?? []) as Array<{ name: string }>).map((tag) => tag.name);
      expect(names).toEqual([...names].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase(), "en")));

      // CA2: la etiqueta de otro hogar se rechaza al crear y al editar.
      const foreign = String((await ana.send("POST", H(otra, "/expenses/tags"), { name: "Ajena" })).json?.["id"]);
      expect((await create(ana, { description: "Cruce", amountCents: 100, tagIds: [foreign] })).json?.["code"]).toBe("INVALID_TAG");
      const expense = await created(ana, { description: "Con etiquetas", amountCents: 100, tagIds: [blueId, plainId, blueId] });
      expect((expense["tags"] as Array<{ id: string }>).map((tag) => tag.id).sort()).toEqual([blueId, plainId].sort());
      const url = E(`/expenses/${String(expense["id"])}`);
      expect((await ana.send("PATCH", url, { tagIds: [foreign] })).json?.["code"]).toBe("INVALID_TAG");
      expect((((await ana.send("PATCH", url, { tagIds: [plainId] })).json?.["tags"] ?? []) as unknown[]).length).toBe(1);
      expect((((await ana.send("PATCH", url, { tagIds: [blueId, plainId] })).json?.["tags"] ?? []) as unknown[]).length).toBe(2);

      const removed = await carlos.send("DELETE", E(`/tags/${blueId}`));
      expect(removed.json).toEqual({ id: blueId });
      expect((((await ana.get(url)).json?.["tags"] ?? []) as Array<{ id: string }>).map((tag) => tag.id)).toEqual([plainId]);
      expect((await carlos.send("DELETE", E(`/tags/${foreign}`))).status).toBe(404);
    });
  });

  // ------------------------------------------------------------------ Permisos, estado y plataforma

  describe("permisos, estado del hogar y plataforma", () => {
    it("RF-GAS-04 CA4, RF-GAS-05 CA1 (permisos por rol del apartado 7): LIMITED solo edita y borra lo que registró; MEMBER, lo de cualquiera", async () => {
      const ofAna = await created(ana, { description: "De Ana", amountCents: 500 });
      const ofEva = await created(eva, { description: "De Eva", amountCents: 500 });
      const ofCarlos = await created(carlos, { description: "De Carlos", amountCents: 500 });
      const url = (expense: Record<string, unknown>) => E(`/expenses/${String(expense["id"])}`);

      // Eva (LIMITED): lo suyo sí; lo de otra persona, 403, aunque sea ella quien paga.
      expect((await eva.send("PATCH", url(ofEva), { description: "De Eva, editado" })).status).toBe(200);
      const denied = await eva.send("PATCH", url(ofAna), { description: "Tomado" });
      expect(denied.status).toBe(403);
      expect(denied.json?.["code"]).toBe("FORBIDDEN");
      await ana.send("PATCH", url(ofAna), { paidByMemberId: m.eva });
      expect((await eva.send("PATCH", url(ofAna), { description: "Tomado" })).status).toBe(403);
      expect((await eva.send("DELETE", url(ofAna))).status).toBe(403);
      expect((await ana.get(url(ofAna))).json?.["description"]).toBe("De Ana");
      expect((await eva.send("DELETE", url(ofEva))).status).toBe(200);

      // Carlos (MEMBER): edita y borra lo de cualquiera.
      expect((await carlos.send("PATCH", url(ofAna), { description: "Corregido por Carlos" })).status).toBe(200);
      expect((await carlos.send("DELETE", url(ofAna))).status).toBe(200);
      // Ana (OWNER) también.
      expect((await ana.send("DELETE", url(ofCarlos))).status).toBe(200);
      await assertInvariants();
    });

    it("RF-GAS-45, RF-GAS-47, RF-GAS-18, RF-GAS-20 (permisos por rol del apartado 7): categorías, perfiles y ajustes desde ADMIN; etiquetas desde MEMBER; leer, cualquiera", async () => {
      const category = { name: "Permisos", emoji: "🔒", icon: "Tag", hex: "#f87171" };
      const attempts: Array<[string, string, unknown, { eva: number; carlos: number; dani: number }]> = [
        ["POST", E("/tags"), { name: "Permisos" }, { eva: 403, carlos: 201, dani: 409 }],
        ["POST", E("/categories"), category, { eva: 403, carlos: 403, dani: 201 }],
        ["PUT", E(`/member-profiles/${m.nico}`), { defaultShares: 1 }, { eva: 403, carlos: 403, dani: 200 }],
        ["PUT", E("/settings"), { defaultSplitStrategy: "EQUAL" }, { eva: 403, carlos: 403, dani: 200 }],
      ];
      for (const [method, url, body, expected] of attempts) {
        expect((await eva.send(method, url, body)).status, `${method} ${url} como LIMITED`).toBe(expected.eva);
        expect((await carlos.send(method, url, body)).status, `${method} ${url} como MEMBER`).toBe(expected.carlos);
        expect((await dani.send(method, url, body)).status, `${method} ${url} como ADMIN`).toBe(expected.dani);
      }
      const created = (((await ana.get(E("/categories"))).json?.["items"] ?? []) as Array<Record<string, unknown>>).find((item) => item["name"] === "Permisos");
      for (const [method, rest, body] of [
        ["PATCH", `/categories/${String(created?.["id"])}`, { name: "Tomada" }],
        ["POST", `/categories/${String(created?.["id"])}/duplicate`, {}],
        ["PUT", "/categories/order", { ids: [] }],
        ["DELETE", `/categories/${String(created?.["id"])}`, { reassignTo: "sys_other" }],
      ] as const) {
        for (const user of [eva, carlos]) expect((await user.send(method, E(rest), body)).status, `${method} ${rest} como ${user.name}`).toBe(403);
      }
      // Las lecturas valen para todos los roles.
      for (const rest of ["/expenses", "/balances", "/categories", "/tags", "/member-profiles", "/settings"]) {
        expect((await eva.get(E(rest))).status, rest).toBe(200);
      }
      // Sin sesión: 401.
      expect((await call("GET", E("/expenses"))).status).toBe(401);
      expect((await call("POST", E("/expenses"), { description: "Anónimo", amountCents: 1 })).status).toBe(401);
    });

    it("RF-GAS-06 (actividad), RF-NUC-164 (gastos): crear, editar y borrar un gasto queda en la actividad del hogar, sin importes, y el gasto se resuelve como entidad", async () => {
      const expense = await created(dani, { description: "Con rastro", amountCents: 1234 });
      const id = String(expense["id"]);
      await carlos.send("PATCH", E(`/expenses/${id}`), { amountCents: 4321, description: "Con rastro editado" });

      const resolved = await ana.send("POST", H(casa, "/entities/resolve"), { refs: [{ moduleId: "expenses", entityType: "expense", entityId: id }] });
      expect(resolved.status, resolved.text).toBe(200);
      expect(JSON.stringify(resolved.json)).toContain("Con rastro editado");
      // Desde otro hogar, el mismo identificador no se resuelve.
      const foreign = await ana.send("POST", H(otra, "/entities/resolve"), { refs: [{ moduleId: "expenses", entityType: "expense", entityId: id }] });
      expect(foreign.text).not.toContain("Con rastro");

      await ana.send("DELETE", E(`/expenses/${id}`));
      const activity = await ana.get(H(casa, "/activity?limit=50"));
      expect(activity.status).toBe(200);
      const mine = ((activity.json?.["items"] ?? []) as Array<Record<string, unknown>>).filter((item) => (item["ref"] as { entityId?: string } | null)?.entityId === id);
      expect(mine.map((item) => [item["event"], item["summary"], (item["actor"] as { memberId: string }).memberId])).toEqual([
        ["expenses.expense.deleted", "Se eliminó el gasto «Con rastro editado»", m.ana],
        ["expenses.expense.updated", "Se editó el gasto «Con rastro editado»", m.carlos],
        ["expenses.expense.created", "Se registró el gasto «Con rastro»", m.dani],
      ]);
      expect(mine[1]?.["changes"]).toMatchObject({ description: { from: "Con rastro", to: "Con rastro editado" }, amountCents: { from: 1234, to: 4321 } });
      // RF-GAS-34 CA6: también la aportación al saldo de cada miembro, antes y después; cada lado suma cero.
      const balance = ((mine[1] ?? {})["changes"] as Record<string, { from: Record<string, number>; to: Record<string, number> }>)["balanceByMember"];
      expect(Object.keys(balance?.to ?? {}).sort()).toEqual(Object.keys(balance?.from ?? {}).sort());
      expect(Object.values(balance?.to ?? {}).reduce((sum, cents) => sum + cents, 0)).toBe(0);
      expect(balance?.from[m.dani]).toBeGreaterThan(0);
      expect(balance?.to[m.dani]).toBeGreaterThan(balance?.from[m.dani] ?? 0);
      // Una edición que no cambia nada no deja rastro.
      const quiet = await created(ana, { description: "Sin cambios", amountCents: 100 });
      await ana.send("PATCH", E(`/expenses/${String(quiet["id"])}`), { description: "Sin cambios", amountCents: 100 });
      const events = await integrationDb().selectFrom("core_activity").select("event").where("refId", "=", String(quiet["id"])).execute();
      expect(events.map((row) => row.event)).toEqual(["expenses.expense.created"]);
    });

    it("RNF-NUC-01 (gastos, identificadores cruzados): con un gasto, una categoría, una etiqueta o un miembro de otro hogar del MISMO usuario, la respuesta es 404 o 422 y nada cambia", async () => {
      const tag = String((await ana.send("POST", E("/tags"), { name: "Cruzada" })).json?.["id"]);
      const expense = await created(ana, { description: "Solo de Casa", amountCents: 1000, tagIds: [tag] });
      const id = String(expense["id"]);
      const before = JSON.stringify((await ana.get(E(`/expenses/${id}`))).json);
      const O = (rest: string) => H(otra, `/expenses${rest}`);

      for (const [method, url, body] of [
        ["GET", O(`/expenses/${id}`), undefined],
        ["PATCH", O(`/expenses/${id}`), { description: "Tomado", amountCents: 1 }],
        ["DELETE", O(`/expenses/${id}`), {}],
        ["PATCH", O(`/tags/${tag}`), { name: "Tomada" }],
        ["DELETE", O(`/tags/${tag}`), {}],
        ["GET", O(`/member-profiles/${m.dani}`), undefined],
        ["PUT", O(`/member-profiles/${m.dani}`), { defaultShares: 5 }],
      ] as const) {
        const reply = method === "GET" ? await ana.get(url) : await ana.send(method, url, body);
        expect(reply.status, `${method} ${url}`).toBe(404);
        expect(reply.text).not.toContain("Solo de Casa");
      }
      // Un miembro de Casa no puede pagar ni participar en un gasto de Otra.
      expect((await ana.send("POST", O("/expenses"), { description: "Cruce", amountCents: 100, paidByMemberId: m.dani })).json?.["code"]).toBe("INVALID_PAYER");
      expect((await ana.send("POST", O("/expenses"), { description: "Cruce", amountCents: 100, split: { strategy: "EQUAL", participants: [{ memberId: m.dani }] } })).json?.["code"]).toBe("SPLIT_MEMBER_INVALID");
      // El listado y los saldos de Otra no ven nada de Casa.
      const list = await ana.get(O("/expenses"));
      expect(list.text).not.toContain("Solo de Casa");
      expect(Object.keys(await balances(ana, otra))).toEqual([m.otraAna]);
      expect(JSON.stringify((await ana.get(E(`/expenses/${id}`))).json)).toBe(before);
      await assertInvariants();
      await assertInvariants(otra);
    });

    it("RF-NUC-56 (gastos): con el módulo desactivado en el hogar, todas sus rutas responden 404 y los datos siguen ahí al reactivarlo", async () => {
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Sin gastos", type: "HOME" })).json?.["id"]);
      const X = (rest: string) => H(household, `/expenses${rest}`);
      const expense = await ana.send("POST", X("/expenses"), { description: "Antes de apagar", amountCents: 100 });
      expect(expense.status).toBe(201);

      expect((await ana.send("PUT", H(household, "/modules/expenses"), { enabled: false })).status).toBe(200);
      for (const [method, rest, body] of [
        ["GET", "/expenses", undefined],
        ["POST", "/expenses", { description: "Apagado", amountCents: 100 }],
        ["GET", `/expenses/${String(expense.json?.["id"])}`, undefined],
        ["PATCH", `/expenses/${String(expense.json?.["id"])}`, { amountCents: 5 }],
        ["DELETE", `/expenses/${String(expense.json?.["id"])}`, {}],
        ["GET", "/balances", undefined],
        ["GET", "/categories", undefined],
        ["POST", "/categories", { name: "Apagada", emoji: "🔒", icon: "Tag", hex: "#f87171" }],
        ["GET", "/tags", undefined],
        ["POST", "/tags", { name: "Apagada" }],
        ["GET", "/member-profiles", undefined],
        ["GET", "/settings", undefined],
        ["PUT", "/settings", { defaultSplitStrategy: "SHARES" }],
      ] as const) {
        const reply = method === "GET" ? await ana.get(X(rest)) : await ana.send(method, X(rest), body);
        expect(reply.status, `${method} ${rest}`).toBe(404);
        expect(reply.json).toMatchObject({ code: "NOT_FOUND" });
      }
      expect((await ana.send("PUT", H(household, "/modules/expenses"), { enabled: true })).status).toBe(200);
      expect((await ana.get(X(`/expenses/${String(expense.json?.["id"])}`))).json).toMatchObject({ description: "Antes de apagar", amountCents: 100 });
    });

    it("RF-GAS-09 CA1: con el hogar «cerrado para liquidar» o archivado solo valen las lecturas; toda escritura responde 409 HOUSEHOLD_NOT_WRITABLE y no cambia nada", async () => {
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Estados", type: "HOME" })).json?.["id"]);
      const X = (rest: string) => H(household, `/expenses${rest}`);
      const me = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", household).executeTakeFirstOrThrow()).id;
      const expense = String((await ana.send("POST", X("/expenses"), { description: "Activo", amountCents: 100 })).json?.["id"]);
      const tag = String((await ana.send("POST", X("/tags"), { name: "Activa" })).json?.["id"]);
      const category = String((await ana.send("POST", X("/categories"), { name: "Activa", emoji: "🔒", icon: "Tag", hex: "#f87171" })).json?.["id"]);

      const writes = [
        ["POST", "/expenses", { description: "Cerrado", amountCents: 100 }],
        ["PATCH", `/expenses/${expense}`, { amountCents: 999 }],
        ["DELETE", `/expenses/${expense}`, {}],
        ["POST", "/categories", { name: "Cerrada", emoji: "🔒", icon: "Tag", hex: "#f87171" }],
        ["PATCH", `/categories/${category}`, { name: "Cerrada" }],
        ["POST", `/categories/${category}/duplicate`, {}],
        ["PUT", "/categories/order", { ids: [category] }],
        ["DELETE", `/categories/${category}`, { reassignTo: "sys_other" }],
        ["POST", "/tags", { name: "Cerrada" }],
        ["PATCH", `/tags/${tag}`, { name: "Cerrada" }],
        ["DELETE", `/tags/${tag}`, {}],
        ["PUT", `/member-profiles/${me}`, { defaultShares: 4 }],
        ["PUT", "/settings", { defaultSplitStrategy: "SHARES" }],
      ] as const;
      const state = async () =>
        JSON.stringify([
          (await ana.get(X("/expenses"))).json,
          (await ana.get(X("/categories"))).json,
          (await ana.get(X("/tags"))).json,
          (await ana.get(X("/member-profiles"))).json,
          (await ana.get(X("/settings"))).json,
          (await ana.get(X("/balances"))).json,
        ]);
      const before = await state();

      // `SETTLING` se fuerza en la base de datos para abreviar; por la API lo recorre `expenses-settlements.int.test.ts`.
      for (const status of ["SETTLING", "ARCHIVED"] as const) {
        await integrationDb().updateTable("core_household").set({ status }).where("id", "=", household).execute();
        for (const [method, rest, body] of writes) {
          const reply = await ana.send(method, X(rest), body);
          expect(reply.status, `${status}: ${method} ${rest} → ${reply.text}`).toBe(409);
          expect(reply.json?.["code"], `${status}: ${method} ${rest}`).toBe("HOUSEHOLD_NOT_WRITABLE");
        }
        expect(await state(), status).toBe(before);
      }
      await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", household).execute();
      expect((await ana.send("PATCH", X(`/expenses/${expense}`), { amountCents: 999 })).status).toBe(200);
    });

    it("RF-GAS-34, RF-GAS-35 (invariantes del apartado 4.4): tras todas las altas, ediciones y borrados de esta batería, cada gasto suma sus partes, cada asiento suma cero y los saldos coinciden con el recálculo", async () => {
      await assertInvariants();
      await assertInvariants(otra);
      await assertInvariants(personal);
    });
  });
});
