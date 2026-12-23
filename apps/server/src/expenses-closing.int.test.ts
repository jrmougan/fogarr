import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import type { Balances, Expense, Settlement } from "@fogarr/module-expenses/domain/types";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { createMcpHarness, type McpPerson } from "@/core/testing/mcp";
import { seedExpenses } from "@/modules/expenses/seed";
import { proposeClosingPayments } from "@/modules/expenses/server/closing.service";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";

// Cerrar para liquidar (docs/spec/02-gastos.md, RF-GAS-42) contra PostgreSQL REAL: el cambio de estado
// por la API y su entrega por el trabajo del bus, ejecutado aquí mismo.

const JOB = "event.core.household.statusChanged.expenses";

interface Reply<T> {
  status: number;
  json: T & { code?: string };
  text: string;
}
type Page<T> = { items: T[] };
interface Home {
  ana: McpPerson;
  bea: McpPerson;
  carlos: McpPerson;
  dani: McpPerson;
}

describe.skipIf(!integrationDatabaseAvailable())("gastos: cerrar para liquidar (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const mcp = createMcpHarness(() => app);

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_closing");
    deps = await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: "https://fogarr.test", FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off" }));
    app = createApp(deps);
    await seedExpenses({ db: integrationDb() });
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
  });

  async function api<T = Record<string, unknown>>(who: McpPerson, method: string, url: string, body?: unknown): Promise<Reply<T>> {
    const response = await app.request(`/api/v1/households/${who.householdId}${url}`, {
      method,
      headers: { authorization: `Bearer ${who.key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, json: (text ? JSON.parse(text) : {}) as Reply<T>["json"] };
  }
  async function ok<T = Record<string, unknown>>(who: McpPerson, method: string, url: string, body?: unknown): Promise<T> {
    const reply = await api<T>(who, method, url, body);
    expect(reply.status, reply.text).toBeLessThan(300);
    return reply.json;
  }

  /** Ana (`OWNER`), Bea, Carlos y Dani. */
  async function home(): Promise<Home> {
    const ana = await mcp.household({ name: "Piso", modules: ["expenses"] });
    const join = (name: string, role: MemberRole = "MEMBER") => mcp.join(ana.householdId, role, name);
    return { ana, bea: await join("Bea"), carlos: await join("Carlos"), dani: await join("Dani") };
  }
  const owe = (h: Home, debtor: string, payer: string, amountCents: number) =>
    ok<Expense>(h.ana, "POST", "/expenses/expenses", { description: "Deuda", amountCents, paidByMemberId: payer, split: { strategy: "EXCLUSIVE", participants: [{ memberId: debtor }] } });
  const setStatus = (h: Home, status: string) => ok(h.ana, "POST", "/status", { status });
  const deliveries = (h: Home) =>
    integrationDb().selectFrom("core_event_outbox").selectAll().where("householdId", "=", h.ana.householdId).where("event", "=", "core.household.statusChanged").where("consumer", "=", "expenses").orderBy("createdAt").orderBy("id").execute();
  async function deliver(row: Awaited<ReturnType<typeof deliveries>>[number]): Promise<void> {
    const job = deps.jobs.jobs.find((candidate) => candidate.name === JOB);
    if (!job) throw new Error(`no existe el trabajo ${JOB}`);
    const data = { deliveryId: row.id, householdId: row.householdId, event: row.event, payload: row.payload, actorKind: row.actorKind, actorMemberId: row.actorMemberId, occurredAt: row.occurredAt.toISOString() };
    await (await job.handler())(data, { id: createId(), attempt: 1, signal: new AbortController().signal, now: new Date() });
  }
  async function close(h: Home) {
    await setStatus(h, "SETTLING");
    const row = (await deliveries(h)).at(-1);
    if (!row) throw new Error("el cambio de estado no tiene entrega para Gastos");
    await deliver(row);
    return row;
  }
  const settlements = async (h: Home, who = h.ana) => (await ok<Page<Settlement>>(who, "GET", "/expenses/settlements?limit=100")).items;
  const payments = async (h: Home) => (await settlements(h)).filter((item) => item.status === "PENDING").map((item) => [item.fromMemberId, item.toMemberId, item.amountCents]).sort((a, b) => Number(b[2]) - Number(a[2]));
  const notices = async (who: McpPerson) =>
    (await ok<Page<{ type: string; title: string; body: string; path?: string | null }>>(who, "GET", "/notifications?limit=100")).items.filter((item) => item.type.startsWith("expenses.settlement."));
  const balances = (h: Home) => ok<Balances>(h.ana, "GET", "/expenses/balances");
  const verify = async (h: Home) => expect(await verifyHouseholdLedger(integrationDb(), h.ana.householdId)).toEqual([]);

  it("RF-GAS-42 CA1, CA3, CA4: propone el plan completo, avisa a cada deudor y no mueve ningún saldo", async () => {
    const h = await home();
    await ok(h.ana, "PUT", "/expenses/settings", { settlementMethods: ["TRANSFER", "BIZUM"] });
    await owe(h, h.ana.memberId, h.bea.memberId, 3000);
    await owe(h, h.carlos.memberId, h.bea.memberId, 2000);
    await owe(h, h.dani.memberId, h.bea.memberId, 1000);
    const before = await balances(h);
    await close(h);
    expect(await payments(h)).toEqual([
      [h.ana.memberId, h.bea.memberId, 3000],
      [h.carlos.memberId, h.bea.memberId, 2000],
      [h.dani.memberId, h.bea.memberId, 1000],
    ]);
    for (const item of await settlements(h)) expect(item).toMatchObject({ origin: "CLOSING", method: "BIZUM", createdByMemberId: null, resolvedAt: null, currency: "EUR" });
    const after = await balances(h);
    expect(after.plan).toEqual([]);
    expect(after.members.map((row) => row.balanceCents)).toEqual(before.members.map((row) => row.balanceCents));

    // También a quien ha cerrado, que debe. A quien cobra, nada: nadie ha dicho que le haya pagado.
    for (const who of [h.ana, h.carlos, h.dani]) expect(await notices(who)).toMatchObject([{ type: "expenses.settlement.proposed", title: "Toca saldar cuentas" }]);
    const [notice] = await notices(h.carlos);
    expect(notice?.body.replace(/\s/g, " ")).toBe("Debes 20,00 € a Bea en Piso");
    const own = (await settlements(h)).find((item) => item.fromMemberId === h.carlos.memberId);
    expect(JSON.stringify(notice)).toContain(`/expenses/settlements/${own?.id}`);
    expect(await notices(h.bea)).toEqual([]);
    const activity = await api(h.bea, "GET", "/activity?limit=100");
    expect(activity.text).toContain("Al saldar cuentas se propuso un pago de Carlos a Bea");
    await verify(h);
  });

  it("RF-GAS-42 CA2: repetir la entrega, dos a la vez o después de rechazar una propuesta no crea ninguna más", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 2000);
    await setStatus(h, "SETTLING");
    const [row] = await deliveries(h);
    if (!row) throw new Error("sin entrega");
    await Promise.all([deliver(row), deliver(row), deliver(row)]);
    await deliver(row);
    const [proposal, ...rest] = await settlements(h);
    expect(rest).toEqual([]);
    expect(await notices(h.carlos)).toHaveLength(1);
    await ok(h.bea, "POST", `/expenses/settlements/${proposal?.id}/reject`, {});
    await deliver(row);
    expect(await payments(h)).toEqual([]);
  });

  it("RF-GAS-42 CA4: descuenta lo ya declarado, y una propuesta confirmada, rechazada o anulada se comporta como cualquier pago", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 5000);
    await ok(h.carlos, "POST", "/expenses/settlements", { toMemberId: h.bea.memberId, amountCents: 3000 });
    await close(h);
    expect(await payments(h)).toEqual([
      [h.carlos.memberId, h.bea.memberId, 3000],
      [h.carlos.memberId, h.bea.memberId, 2000],
    ]);
    const all = await settlements(h);
    expect(all.map((item) => item.origin).sort()).toEqual(["CLOSING", "DECLARED"]);
    const proposal = all.find((item) => item.origin === "CLOSING") as Settlement;
    expect((await api(h.carlos, "POST", `/expenses/settlements/${proposal.id}/confirm`, {})).status).toBe(403);
    expect(proposal.can).toEqual({ update: true, cancel: true, confirm: false, reject: false, void: false });
    expect((await settlements(h, h.dani)).find((item) => item.id === proposal.id)?.can).toEqual({ update: false, cancel: false, confirm: false, reject: false, void: false });
    for (const item of all) await ok(h.bea, "POST", `/expenses/settlements/${item.id}/confirm`, {});
    expect((await balances(h)).members.every((row) => row.balanceCents === 0)).toBe(true);
    await ok(h.bea, "POST", `/expenses/settlements/${proposal.id}/void`, {});
    expect((await balances(h)).plan).toEqual([{ fromMemberId: h.carlos.memberId, toMemberId: h.bea.memberId, amountCents: 2000 }]);
    await verify(h);
  });

  it("RF-GAS-42 CA4, RF-GAS-39 CA4: cambiar una propuesta avisa a las dos partes sin decir que alguien haya pagado", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 2000);
    await close(h);
    const [proposal] = await settlements(h);
    await ok(h.ana, "PATCH", `/expenses/settlements/${proposal?.id}`, { amountCents: 1500 });
    for (const who of [h.bea, h.carlos]) {
      const text = JSON.stringify(await notices(who));
      expect(text).toContain("Pago propuesto cambiado");
      expect(text).not.toContain("dice");
    }
    expect((await settlements(h))[0]?.origin).toBe("CLOSING");
  });

  it("RF-GAS-42 CA2: registrar a mano el pago propuesto lo sustituye, también si se declara mientras se cierra", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 2000);
    await owe(h, h.dani.memberId, h.bea.memberId, 1000);
    await close(h);
    const id = createId();
    const body = { id, fromMemberId: h.carlos.memberId, toMemberId: h.bea.memberId, amountCents: 2000 };
    expect((await ok<Settlement>(h.bea, "POST", "/expenses/settlements", body)).status).toBe("CONFIRMED");
    await ok(h.bea, "POST", "/expenses/settlements", body);
    expect(await payments(h)).toEqual([[h.dani.memberId, h.bea.memberId, 1000]]);
    expect((await balances(h)).plan).toEqual([]);
    await verify(h);

    // Cierre y declaración simultáneos: gane quien gane, queda UN pago.
    for (let round = 0; round < 4; round += 1) {
      const other = await home();
      await owe(other, other.carlos.memberId, other.bea.memberId, 700);
      await setStatus(other, "SETTLING");
      const [row] = await deliveries(other);
      if (!row) throw new Error("sin entrega");
      await Promise.all([deliver(row), ok(other.carlos, "POST", "/expenses/settlements", { toMemberId: other.bea.memberId, amountCents: 700 })]);
      expect(await payments(other)).toEqual([[other.carlos.memberId, other.bea.memberId, 700]]);
      expect((await balances(other)).plan).toEqual([]);
    }
  });

  it("RF-GAS-42 (a la vez): el cierre espera a la escritura en curso y cuenta con ella", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 900);
    await setStatus(h, "SETTLING");
    const [row] = await deliveries(h);
    if (!row) throw new Error("sin entrega");
    const held = await holdInTransaction((trx) =>
      trx
        .insertInto("expenses_settlement")
        .values({ id: createId(), householdId: h.ana.householdId, fromMemberId: h.carlos.memberId, toMemberId: h.bea.memberId, amountCents: 900, currency: "EUR", date: "2026-01-01" })
        .execute(),
    );
    const pending = deliver(row);
    await waitForLockWaiters(1);
    await held.release();
    await pending;
    expect(await payments(h)).toHaveLength(1);
  });

  it("RF-GAS-42 CA5: volver a activo no cancela las propuestas; si ya no se salda al llegar la entrega, no propone; cerrar otra vez propone solo lo nuevo", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 2000);
    await setStatus(h, "SETTLING");
    await setStatus(h, "ACTIVE");
    for (const row of await deliveries(h)) await deliver(row);
    expect(await settlements(h)).toEqual([]);
    await close(h);
    await setStatus(h, "ACTIVE");
    expect(await payments(h)).toHaveLength(1);
    await owe(h, h.dani.memberId, h.bea.memberId, 500);
    await close(h);
    expect(await payments(h)).toEqual([
      [h.carlos.memberId, h.bea.memberId, 2000],
      [h.dani.memberId, h.bea.memberId, 500],
    ]);
  });

  it("RF-GAS-42, RF-GAS-19 CA2: lo de un menor lo pagan sus tutores; sin tutores y un ex miembro también tienen su propuesta", async () => {
    const h = await home();
    const [nico, vera] = [createId(), createId()];
    await integrationDb()
      .insertInto("core_member")
      .values([
        { id: nico, householdId: h.ana.householdId, displayName: "Nico", role: "LIMITED" },
        { id: vera, householdId: h.ana.householdId, displayName: "Vera", role: "LIMITED" },
      ])
      .execute();
    await owe(h, nico, h.bea.memberId, 1001); // antes de tener tutores
    await ok(h.ana, "PUT", `/expenses/member-profiles/${nico}/guardians`, { guardianMemberIds: [h.ana.memberId, h.carlos.memberId] });
    await owe(h, vera, h.bea.memberId, 300);
    await owe(h, h.dani.memberId, h.bea.memberId, 200);
    await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", h.dani.memberId).execute();
    const { plan } = await balances(h);
    await close(h);
    expect(await payments(h)).toEqual([
      [h.ana.memberId, h.bea.memberId, 501],
      [h.carlos.memberId, h.bea.memberId, 500],
      [vera, h.bea.memberId, 300],
      [h.dani.memberId, h.bea.memberId, 200],
    ]);
    // Es exactamente el plan que se veía en la pantalla.
    expect(plan.map((item) => [item.fromMemberId, item.toMemberId, item.amountCents]).sort((a, b) => Number(b[2]) - Number(a[2]))).toEqual(await payments(h));
    expect((await balances(h)).plan).toEqual([]);
    await verify(h);
  });

  it("RF-GAS-42: con Gastos desactivado al cerrar no se propone nada, y al activarlo sí, una sola vez", async () => {
    const h = await home();
    await owe(h, h.carlos.memberId, h.bea.memberId, 2000);
    await mcp.setModule(h.ana.householdId, "expenses", false);
    const row = await close(h);
    expect(await integrationDb().selectFrom("expenses_settlement").select("id").where("householdId", "=", h.ana.householdId).execute()).toEqual([]);
    await ok(h.ana, "PUT", "/modules/expenses", { enabled: true });
    expect(await payments(h)).toEqual([[h.carlos.memberId, h.bea.memberId, 2000]]);
    await deliver(row);
    expect(await payments(h)).toHaveLength(1);
  });

  it("RF-GAS-42: sin deudas, archivado o en otro hogar no hace nada", async () => {
    const h = await home();
    await close(h);
    expect(await settlements(h)).toEqual([]);
    const other = await home();
    await owe(other, other.carlos.memberId, other.bea.memberId, 100);
    await mcp.setStatus(other.ana.householdId, "ARCHIVED");
    expect(await proposeClosingPayments({ householdId: other.ana.householdId, db: tenantDb(integrationDb(), other.ana.householdId), now: new Date() })).toBe(0);
  });
});
