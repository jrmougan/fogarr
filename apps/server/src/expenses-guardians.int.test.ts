import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { chargesFor, type SplitCharge } from "@fogarr/module-expenses/domain/guardians";
import { directBalances } from "@fogarr/module-expenses/domain/ledger";
import type { Balances, Expense, MemberProfile, Settlement } from "@fogarr/module-expenses/domain/types";
import { createAccountHarness, ORIGIN, type Person } from "@/core/account/testing";
import { settleLastSeen } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { proposeClosingPayments } from "@/modules/expenses/server/closing.service";
import { onMembershipChanged } from "@/modules/expenses/server/guardians.service";
import { GUARDIAN_DEBT_LOCK } from "@/modules/expenses/server/locks";
import { materializeHousehold } from "@/modules/expenses/server/recurring.service";
import { registry } from "@/modules/registry";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Tutores económicos (docs/spec/02-gastos.md, RF-GAS-19) de extremo a extremo contra PostgreSQL real.
// Cada prueba trabaja en un hogar nuevo.

const TZ = "Europe/Madrid";
const today = () => todayIn(TZ, new Date());
const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

describe.skipIf(!integrationDatabaseAvailable())("gastos: tutores económicos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-guardians-"));
  const h = createAccountHarness(() => app);
  const db = () => integrationDb();
  let ana: Person;
  let dani: Person;
  let carlos: Person;
  let eva: Person;

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_guardians");
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_PUSH: "off", FOGARR_REGISTRATION: "open", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    await seedExpenses({ db: db() });
    ana = await h.createPerson("Ana");
    dani = await h.createPerson("Dani");
    carlos = await h.createPerson("Carlos");
    eva = await h.createPerson("Eva");
  });
  afterAll(async () => {
    await settleLastSeen();
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  interface Home {
    id: string;
    /** En orden canónico: Ana (OWNER), Dani (ADMIN), Carlos (MEMBER), Eva (LIMITED) y dos niños sin cuenta. */
    m: { ana: string; dani: string; carlos: string; eva: string; nico: string; lola: string };
    E(rest?: string): string;
  }

  let tick = 0;
  async function join(householdId: string, displayName: string, role: MemberRole, person?: Person): Promise<string> {
    const id = createId();
    tick += 1;
    await db().insertInto("core_member").values({ id, householdId, userId: person?.id ?? null, displayName, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, tick)) }).execute();
    return id;
  }
  async function newHome(name: string): Promise<Home> {
    const id = await h.createHousehold(ana, name);
    return {
      id,
      m: {
        ana: await h.memberId(id, ana),
        dani: await join(id, "Dani", "ADMIN", dani),
        carlos: await join(id, "Carlos", "MEMBER", carlos),
        eva: await join(id, "Eva", "LIMITED", eva),
        nico: await join(id, "Nico", "LIMITED"),
        lola: await join(id, "Lola", "LIMITED"),
      },
      E: (rest = "") => H(id, `/expenses${rest}`),
    };
  }

  const setGuardians = (home: Home, memberId: string, guardianMemberIds: string[], person: Person = ana) => h.as(person).send("PUT", home.E(`/member-profiles/${memberId}/guardians`), { guardianMemberIds });
  async function guard(home: Home, memberId: string, guardianMemberIds: string[]): Promise<MemberProfile> {
    const reply = await setGuardians(home, memberId, guardianMemberIds);
    expect(reply.status, reply.text).toBe(200);
    return reply.json as MemberProfile;
  }
  /** Reparto a medida: `{ miembro: céntimos }`. */
  const custom = (parts: Record<string, number>) => ({ strategy: "CUSTOM", participants: Object.entries(parts).map(([memberId, value]) => ({ memberId, value })) });
  const sum = (parts: Record<string, number>) => Object.values(parts).reduce((total, cents) => total + cents, 0);
  async function spend(home: Home, paidByMemberId: string, parts: Record<string, number>, body: Record<string, unknown> = {}): Promise<Expense> {
    return (await h.as(ana).ok("POST", home.E("/expenses"), { description: "Gasto", amountCents: sum(parts), paidByMemberId, split: custom(parts), ...body })).json;
  }
  const edit = async (home: Home, id: string, body: Record<string, unknown>): Promise<Expense> => (await h.as(ana).ok("PATCH", home.E(`/expenses/${id}`), body)).json;
  const balancesOf = async (home: Home, person: Person = ana): Promise<Balances> => (await h.as(person).ok("GET", home.E("/balances"))).json;
  const shownOf = async (home: Home) => Object.fromEntries((await balancesOf(home)).members.map((row) => [row.memberId, row.balanceCents]));
  const planOf = async (home: Home) => (await balancesOf(home)).plan.map((payment) => [payment.fromMemberId, payment.toMemberId, payment.amountCents]);
  const chargedOf = (expense: Expense, memberId: string) => expense.splits.find((split) => split.memberId === memberId)?.chargedTo;

  /** Entradas del asiento de un gasto, por miembro; `null` si no tiene asiento. */
  async function entriesOf(home: Home, expenseId: string): Promise<Record<string, number> | null> {
    const rows = await db()
      .selectFrom("expenses_ledger_entry as e")
      .innerJoin("expenses_ledger_transaction as t", "t.id", "e.transactionId")
      .innerJoin("expenses_ledger_account as a", "a.id", "e.accountId")
      .select(["a.memberId", "e.amountCents"])
      .where("t.householdId", "=", home.id)
      .where("t.expenseId", "=", expenseId)
      .execute();
    return rows.length === 0 ? null : Object.fromEntries(rows.map((row) => [row.memberId, row.amountCents]));
  }
  async function ledgerOf(home: Home): Promise<Map<string, number>> {
    const rows = await db().selectFrom("expenses_ledger_entry as e").innerJoin("expenses_ledger_account as a", "a.id", "e.accountId").select(["a.memberId", "e.amountCents"]).where("e.householdId", "=", home.id).execute();
    const totals = new Map<string, number>();
    for (const row of rows) totals.set(row.memberId, (totals.get(row.memberId) ?? 0) + row.amountCents);
    return totals;
  }
  const activityOf = async (home: Home, event: string) =>
    ((await h.as(ana).ok("GET", H(home.id, "/activity?limit=100"))).json.items as Array<Record<string, any>>).filter((entry) => entry["event"] === event); // oxlint-disable-line typescript/no-explicit-any
  const sound = async (home: Home) => expect(await verifyHouseholdLedger(db(), home.id)).toEqual([]);
  const leave = (home: Home, memberId: string) => h.as(ana).ok("DELETE", H(home.id, `/members/${memberId}`), {});

  it("RF-GAS-19 CA1: un niño con dos tutores y parte de 1000 → en el asiento −500 cada tutor y el niño nada; su consumo sigue siendo suyo", async () => {
    const home = await newHome("CA1");
    const profile = await guard(home, home.m.nico, [home.m.dani, home.m.ana, home.m.dani]);
    expect(profile).toMatchObject({ memberId: home.m.nico, guardianMemberIds: [home.m.ana, home.m.dani] });
    const expense = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    expect(await entriesOf(home, expense.id)).toEqual({ [home.m.carlos]: 1000, [home.m.ana]: -500, [home.m.dani]: -500 });
    expect(expense.splits).toEqual([{ memberId: home.m.nico, amountCents: 1000, inputValue: 1000, chargedTo: [{ memberId: home.m.ana, amountCents: 500 }, { memberId: home.m.dani, amountCents: 500 }] }]);
    const listed = (await h.as(carlos).ok("GET", home.E("/expenses"))).json.items[0] as Expense;
    expect(listed.splits).toEqual(expense.splits);

    const view = await balancesOf(home);
    const row = (memberId: string) => view.members.find((candidate) => candidate.memberId === memberId);
    expect(row(home.m.nico)).toMatchObject({ balanceCents: 0, projectedCents: 0, guardianMemberIds: [home.m.ana, home.m.dani] });
    expect(row(home.m.ana)).toMatchObject({ balanceCents: -500, assumed: [{ memberId: home.m.nico, amountCents: 500, carriedCents: 0 }] });
    expect(row(home.m.carlos)).not.toHaveProperty("assumed");
    expect(row(home.m.lola)).not.toHaveProperty("guardianMemberIds");
    expect(view.myDebts).toEqual([{ fromMemberId: home.m.ana, toMemberId: home.m.carlos, amountCents: 500 }]);

    // La analítica del niño cuenta su parte, y la de su tutora no.
    const share = async (memberId: string) => (await h.as(ana).ok("GET", home.E(`/analytics/summary?memberId=${memberId}`))).json;
    expect(JSON.stringify(await share(home.m.nico))).toContain('"shareCents":1000');
    expect(JSON.stringify(await share(home.m.ana))).not.toContain('"shareCents":500');
    // Sin tutores, la salida no lleva el campo.
    expect(chargedOf(await spend(home, home.m.carlos, { [home.m.lola]: 100 }), home.m.lola)).toBeUndefined();
    await sound(home);
  });

  it("RF-GAS-19 CA1: el céntimo suelto va al primer tutor; una parte de un céntimo deja al segundo a 0 y no cuenta en lo asumido", async () => {
    const home = await newHome("Céntimos");
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    const odd = await spend(home, home.m.carlos, { [home.m.nico]: 1001 });
    expect(await entriesOf(home, odd.id)).toEqual({ [home.m.carlos]: 1001, [home.m.ana]: -501, [home.m.dani]: -500 });
    await h.as(ana).ok("DELETE", home.E(`/expenses/${odd.id}`));
    const cent = await spend(home, home.m.carlos, { [home.m.nico]: 1 });
    expect(chargedOf(cent, home.m.nico)).toEqual([{ memberId: home.m.ana, amountCents: 1 }, { memberId: home.m.dani, amountCents: 0 }]);
    expect(await entriesOf(home, cent.id)).toEqual({ [home.m.carlos]: 1, [home.m.ana]: -1 });
    expect((await balancesOf(home)).members.find((row) => row.memberId === home.m.dani)).not.toHaveProperty("assumed");
    await sound(home);
  });

  const pay = async (home: Home, fromMemberId: string, toMemberId: string, amountCents: number) => (await h.as(ana).ok("POST", home.E("/settlements"), { fromMemberId, toMemberId, amountCents })).json as Settlement;
  const resolve = (home: Home, id: string, verb: "confirm" | "reject" | "void", person: Person) => h.as(person).ok("POST", home.E(`/settlements/${id}/${verb}`), {});
  /** Pago ya cobrado: lo declara Ana y lo confirma quien cobra. */
  async function paid(home: Home, fromMemberId: string, toMemberId: string, amountCents: number, receiver: Person): Promise<string> {
    const settlement = await pay(home, fromMemberId, toMemberId, amountCents);
    if (settlement.status === "PENDING") await resolve(home, settlement.id, "confirm", receiver);
    return settlement.id;
  }
  /** Entrega al módulo los avisos de altas y bajas del hogar, como hace la cola. */
  async function deliver(home: Home, memberId: string, occurredAt = new Date()): Promise<void> {
    await onMembershipChanged({ id: createId(), event: "core.member.left", householdId: home.id, payload: { memberId, reason: "LEFT" }, actor: { kind: "system", memberId: null }, occurredAt, db: tenantDb(db(), home.id), now: new Date() });
  }
  const guardianRows = async (home: Home) => (await db().selectFrom("expenses_member_guardian").select(["dependentMemberId", "guardianMemberId"]).where("householdId", "=", home.id).execute()).map((row) => [row.dependentMemberId, row.guardianMemberId]);
  const transfersOf = async (home: Home) => (await db().selectFrom("expenses_guardian_transfer").select(["dependentMemberId", "guardianMemberId", "amountCents"]).where("householdId", "=", home.id).orderBy("createdAt").execute()).map((row) => [row.dependentMemberId, row.guardianMemberId, row.amountCents]);
  async function propose(home: Home): Promise<number> {
    await h.as(ana).ok("POST", H(home.id, "/status"), { status: "SETTLING" });
    return proposeClosingPayments({ householdId: home.id, db: tenantDb(db(), home.id), now: new Date() });
  }

  it("RF-GAS-19 CA4: la deuda anterior la asumen los tutores al nombrarlos, con su asiento; pagarla la salda y quitarlos no la devuelve", async () => {
    const home = await newHome("CA4");
    await spend(home, home.m.carlos, { [home.m.nico]: 1001 });
    expect(await planOf(home)).toEqual([[home.m.nico, home.m.carlos, 1001]]);
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    const view = await balancesOf(home);
    expect(view.plan).toEqual([{ fromMemberId: home.m.ana, toMemberId: home.m.carlos, amountCents: 501 }, { fromMemberId: home.m.dani, toMemberId: home.m.carlos, amountCents: 500 }]);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -501, [home.m.dani]: -500, [home.m.carlos]: 1001 });
    expect(view.members.find((row) => row.memberId === home.m.ana)?.assumed).toEqual([{ memberId: home.m.nico, amountCents: 0, carriedCents: 501 }]);
    // La evolución del saldo sale del mismo libro.
    const trend = (await h.as(ana).ok("GET", home.E(`/analytics/summary?memberId=${home.m.ana}`))).json;
    expect(JSON.stringify(trend)).toContain("-501");

    const payment = await pay(home, home.m.ana, home.m.carlos, 501);
    expect(await planOf(home)).toEqual([[home.m.dani, home.m.carlos, 500]]);
    expect(await shownOf(home)).toMatchObject({ [home.m.ana]: -501 });
    await resolve(home, payment.id, "confirm", carlos);
    await paid(home, home.m.dani, home.m.carlos, 500, carlos);
    for (const ids of [[], [home.m.eva], [home.m.ana, home.m.eva], []]) {
      await guard(home, home.m.nico, ids);
      expect(await planOf(home)).toEqual([]);
    }
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: 0, [home.m.dani]: 0, [home.m.carlos]: 0 });
    expect(await transfersOf(home)).toHaveLength(2);
    await sound(home);
  });

  it("RF-GAS-19 CA4: pagada la deuda, añadir, cambiar o quitar tutores no reclama nada; lo que el menor pague después es suyo", async () => {
    const home = await newHome("Secuencia A");
    await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await guard(home, home.m.nico, [home.m.ana]);
    await paid(home, home.m.ana, home.m.carlos, 1000, carlos);
    for (const ids of [[home.m.ana, home.m.dani], [home.m.dani], [], [home.m.ana]]) {
      await guard(home, home.m.nico, ids);
      expect(await planOf(home)).toEqual([]);
    }
    await spend(home, home.m.nico, { [home.m.carlos]: 600 });
    expect(await planOf(home)).toEqual([[home.m.carlos, home.m.nico, 600]]);
    await sound(home);
  });

  it("RF-GAS-19 CA4 y CA5: pagada la deuda, dar de baja a un tutor o al menor y cerrar no genera ningún pago; sin pagar, sigue siendo de los tutores", async () => {
    for (const leaver of ["dani", "nico"] as const) {
      const home = await newHome(`Secuencia B ${leaver}`);
      await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
      await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
      await paid(home, home.m.ana, home.m.carlos, 500, carlos);
      await paid(home, home.m.dani, home.m.carlos, 500, carlos);
      await leave(home, home.m[leaver]);
      await deliver(home, home.m[leaver]);
      expect(await planOf(home)).toEqual([]);
      expect(await propose(home)).toBe(0);
      await sound(home);
    }
    const home = await newHome("Sin pagar");
    await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await guard(home, home.m.nico, [home.m.ana]);
    await leave(home, home.m.nico);
    expect(await planOf(home)).toEqual([[home.m.ana, home.m.carlos, 1000]]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: de lo que el menor tiene declarado se asume solo lo que falta; al bajarlo, rechazarlo, cancelarlo o anularlo, el resto", async () => {
    const home = await newHome("Declarado");
    await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    const payment = await pay(home, home.m.nico, home.m.carlos, 700);
    await guard(home, home.m.nico, [home.m.ana]);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: -700, [home.m.ana]: -300 });
    expect(await planOf(home)).toEqual([[home.m.ana, home.m.carlos, 300]]);
    await h.as(ana).ok("PATCH", home.E(`/settlements/${payment.id}`), { amountCents: 600 });
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: -600, [home.m.ana]: -400 });
    await resolve(home, payment.id, "reject", carlos);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1000 });
    // Lo que el menor paga de verdad, después de asumirse, se le debe a él; anularlo lo deja como estaba.
    const real = await paid(home, home.m.nico, home.m.carlos, 1000, carlos);
    expect(await planOf(home)).toEqual([[home.m.ana, home.m.nico, 1000]]);
    await resolve(home, real, "void", carlos);
    expect(await planOf(home)).toEqual([[home.m.ana, home.m.carlos, 1000]]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: si el menor cobra de más lo asumen sus tutores, y al anular ese cobro lo recuperan", async () => {
    const home = await newHome("Cobro de más");
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    await spend(home, home.m.nico, { [home.m.carlos]: 500 });
    const received = await pay(home, home.m.carlos, home.m.nico, 800);
    expect(received.status).toBe("CONFIRMED");
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -150, [home.m.dani]: -150, [home.m.carlos]: 300 });
    await resolve(home, received.id, "void", ana);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 500, [home.m.ana]: 0, [home.m.dani]: 0, [home.m.carlos]: -500 });
    await sound(home);
  });

  it("RF-GAS-19 CA4: corregir o borrar un gasto anterior a los tutores les devuelve lo asumido de más, también a quien ya no lo es o salió, y queda en el rastro", async () => {
    const home = await newHome("Devolver");
    const old = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    await edit(home, old.id, { amountCents: 600 });
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -300, [home.m.dani]: -300, [home.m.carlos]: 600 });
    // El saldo de Nico no cambia (debe 400 menos y los devuelve): no sale en el rastro.
    const [updated] = await activityOf(home, "expenses.expense.updated");
    expect(updated?.["changes"].balanceByMember).toEqual({ from: { [home.m.carlos]: 1000, [home.m.ana]: 0, [home.m.dani]: 0 }, to: { [home.m.carlos]: 600, [home.m.ana]: 200, [home.m.dani]: 200 } });
    // Sube otra vez, ya con otra tutora: hasta donde estaba es de quienes lo asumieron y lo nuevo, suyo. Y se borra todo, con Dani fuera del hogar.
    await guard(home, home.m.nico, [home.m.eva]);
    await edit(home, old.id, { amountCents: 1600 });
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -500, [home.m.dani]: -500, [home.m.eva]: -600 });
    await leave(home, home.m.dani);
    await deliver(home, home.m.dani);
    await guard(home, home.m.nico, []);
    await h.as(ana).ok("DELETE", home.E(`/expenses/${old.id}`));
    expect([...(await ledgerOf(home)).values()].every((cents) => cents === 0)).toBe(true);
    expect(await planOf(home)).toEqual([]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: borrar el gasto ya pagado por la tutora se lo devuelve a ella, no al menor", async () => {
    const home = await newHome("Borrar pagado");
    const old = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await guard(home, home.m.nico, [home.m.ana]);
    await paid(home, home.m.ana, home.m.carlos, 1000, carlos);
    expect(((await h.as(ana).ok("GET", home.E(`/expenses/${old.id}`))).json as Expense).affectsSettledBalance).toBe(true);
    await h.as(ana).ok("DELETE", home.E(`/expenses/${old.id}`));
    expect(await planOf(home)).toEqual([[home.m.carlos, home.m.ana, 1000]]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: si se borra lo que el menor había adelantado, lo que queda debiendo lo asumen sus tutores", async () => {
    const home = await newHome("Adelanto borrado");
    const credit = await spend(home, home.m.nico, { [home.m.carlos]: 800 });
    await spend(home, home.m.carlos, { [home.m.nico]: 500 });
    await guard(home, home.m.nico, [home.m.ana]);
    expect(await transfersOf(home)).toEqual([]);
    await h.as(ana).ok("DELETE", home.E(`/expenses/${credit.id}`));
    expect(await transfersOf(home)).toEqual([[home.m.nico, home.m.ana, 500]]);
    expect(await planOf(home)).toEqual([[home.m.ana, home.m.carlos, 500]]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: dos cobros del menor confirmados a la vez dejan asumido justo lo que falta", async () => {
    const home = await newHome("A la vez");
    await guard(home, home.m.nico, [home.m.ana]);
    await spend(home, home.m.nico, { [home.m.carlos]: 500 });
    await Promise.all(Array.from({ length: 6 }, () => pay(home, home.m.carlos, home.m.nico, 300)));
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1300, [home.m.carlos]: 1300 });
    await sound(home);
  });

  /** Saldos de todos y plan: lo que debe quedar igual al deshacer. */
  const stateOf = async (home: Home) => ({ balances: await shownOf(home), plan: await planOf(home) });

  it("RF-GAS-19 CA4: corregir el pagador o el importe de un gasto que pagó el menor y deshacerlo no le cuesta nada a nadie", async () => {
    const home = await newHome("Deshacer");
    await spend(home, home.m.carlos, { [home.m.nico]: 6000 });
    const own = await spend(home, home.m.nico, { [home.m.carlos]: 6000 });
    await guard(home, home.m.nico, [home.m.ana]);
    const before = await stateOf(home);
    await edit(home, own.id, { paidByMemberId: home.m.eva });
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -6000 });
    await edit(home, own.id, { paidByMemberId: home.m.nico });
    expect(await stateOf(home)).toEqual(before);
    await edit(home, own.id, { amountCents: 600 });
    await edit(home, own.id, { amountCents: 6000 });
    expect(await stateOf(home)).toEqual(before);
    await sound(home);
  });

  it("RF-GAS-19 CA4: se devuelve a quien asumió ESE gasto, aunque no sea el último, y una errata corregida no cambia de tutor lo asumido", async () => {
    const home = await newHome("Cada uno lo suyo");
    const first = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await guard(home, home.m.nico, [home.m.ana]);
    await guard(home, home.m.nico, []);
    // Más antiguo por fecha que el que ya asumió Ana: la deuda nueva es suya, no del otro.
    const second = await spend(home, home.m.carlos, { [home.m.nico]: 1000 }, { date: addToPlainDate(today(), { days: -30 }) });
    await guard(home, home.m.nico, [home.m.dani]);
    const before = await stateOf(home);
    expect(before.balances).toMatchObject({ [home.m.ana]: -1000, [home.m.dani]: -1000 });
    await edit(home, first.id, { amountCents: 10_000 });
    expect(await shownOf(home)).toMatchObject({ [home.m.ana]: -1000, [home.m.dani]: -10_000 });
    await edit(home, first.id, { amountCents: 1000 });
    expect(await stateOf(home)).toEqual(before);
    await h.as(ana).ok("DELETE", home.E(`/expenses/${first.id}`));
    expect(await shownOf(home)).toMatchObject({ [home.m.ana]: 0, [home.m.dani]: -1000, [home.m.carlos]: 1000 });
    await h.as(ana).ok("DELETE", home.E(`/expenses/${second.id}`));
    expect(await planOf(home)).toEqual([]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: una errata en un gasto que cubría el saldo del menor, o de cuando ya no tiene tutores, no le cuesta nada a nadie", async () => {
    const home = await newHome("Errata");
    await spend(home, home.m.nico, { [home.m.eva]: 5000 });
    const covered = await spend(home, home.m.carlos, { [home.m.nico]: 753 });
    const orphan = await spend(home, home.m.carlos, { [home.m.lola]: 1000 });
    await guard(home, home.m.nico, [home.m.ana]);
    await guard(home, home.m.lola, [home.m.ana]);
    await guard(home, home.m.lola, []);
    const before = await stateOf(home);
    expect(before.balances).toMatchObject({ [home.m.nico]: 4247, [home.m.lola]: 0, [home.m.ana]: -1000 });
    await edit(home, covered.id, { amountCents: 146 });
    await edit(home, covered.id, { amountCents: 753 });
    expect(await stateOf(home)).toEqual(before);
    await edit(home, orphan.id, { amountCents: 3000 });
    expect(await shownOf(home)).toMatchObject({ [home.m.lola]: -2000, [home.m.ana]: -1000 });
    await edit(home, orphan.id, { amountCents: 1000 });
    expect(await stateOf(home)).toEqual(before);
    await sound(home);
  });

  it("RF-GAS-19 CA4: al anular un cobro del menor, la tutora de entonces no responde de un gasto posterior", async () => {
    for (const later of ["sin tutores", "con Dani"]) {
      const home = await newHome(`Cobro ${later}`);
      const received = await paid(home, home.m.carlos, home.m.nico, 1000, ana);
      await guard(home, home.m.nico, [home.m.ana]);
      expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1000 });
      await guard(home, home.m.nico, []);
      const after = await spend(home, home.m.carlos, { [home.m.nico]: 300 });
      if (later === "con Dani") await guard(home, home.m.nico, [home.m.dani]);
      await resolve(home, received, "void", ana);
      const before = await stateOf(home);
      const [nico, daniOwes] = later === "con Dani" ? [0, -300] : [-300, 0];
      expect(before.balances, later).toMatchObject({ [home.m.ana]: 0, [home.m.nico]: nico, [home.m.dani]: daniOwes, [home.m.carlos]: 300 });
      await edit(home, after.id, { amountCents: 200 });
      await edit(home, after.id, { amountCents: 300 });
      expect(await stateOf(home), later).toEqual(before);
      await sound(home);
    }
  });

  it("RF-GAS-19 CA4: una deuda ya devuelta no vuelve con un gasto posterior, tenga el menor otro tutor, ninguno o ya cuenta", async () => {
    for (const later of ["sin tutores", "con Dani", "con cuenta"]) {
      const home = await newHome(`Devuelta ${later}`);
      const owed = await spend(home, home.m.carlos, { [home.m.nico]: 500 });
      const advanced = await spend(home, home.m.nico, { [home.m.eva]: 500 });
      await guard(home, home.m.nico, [home.m.ana]);
      await h.as(ana).ok("DELETE", home.E(`/expenses/${advanced.id}`));
      expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -500 });
      await h.as(ana).ok("DELETE", home.E(`/expenses/${owed.id}`));
      expect(await planOf(home)).toEqual([]);
      await guard(home, home.m.nico, []);
      if (later === "con cuenta") await db().updateTable("core_member").set({ userId: (await h.createPerson("Nico")).id }).where("id", "=", home.m.nico).execute();
      const next = await spend(home, home.m.carlos, { [home.m.nico]: 700 });
      if (later === "con Dani") await guard(home, home.m.nico, [home.m.dani]);
      const before = await stateOf(home);
      expect(before.balances, later).toMatchObject({ [home.m.ana]: 0, [home.m.carlos]: 700 });
      await edit(home, next.id, { amountCents: 800 });
      expect(await shownOf(home), later).toMatchObject({ [home.m.ana]: 0, [home.m.carlos]: 800 });
      await edit(home, next.id, { amountCents: 700 });
      expect(await stateOf(home), later).toEqual(before);
      await sound(home);
    }
  });

  it("RF-GAS-19 CA4: tras corregir una errata, cambiar o quitar los tutores no mueve lo ya asumido, esté pagado o no", async () => {
    for (const [how, next, settled] of [["Carlos", "carlos", false], ["Carlos, ya pagado", "carlos", true], ["nadie", null, false]] as const) {
      const home = await newHome(`Errata y ${how}`);
      const { nico, eva, ana: anaId, dani: daniId, carlos: carlosId } = home.m;
      await spend(home, daniId, { [nico]: 1000 });
      await spend(home, daniId, { [nico]: 1000 });
      const advanced = await spend(home, nico, { [eva]: 2000 });
      await guard(home, nico, [anaId]);
      await edit(home, advanced.id, { paidByMemberId: daniId });
      expect(await shownOf(home), how).toMatchObject({ [nico]: 0, [anaId]: -2000 });
      await edit(home, advanced.id, { paidByMemberId: nico, amountCents: 1000, split: custom({ [eva]: 1000 }) });
      expect(await shownOf(home), how).toMatchObject({ [nico]: 0, [anaId]: -1000 });
      if (settled) await paid(home, anaId, daniId, 1000, dani);
      const before = await shownOf(home);
      await guard(home, nico, next ? [home.m[next]] : []);
      expect(await shownOf(home), how).toEqual(before);
      expect(before[carlosId], how).toBe(0);
      await sound(home);
    }
  });

  it("RF-GAS-19 CA4: borrar un gasto devuelve lo asumido por él a quien lo asumió, aunque fuera al anular un pago", async () => {
    const home = await newHome("A cada uno");
    const first = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    const payment = await paid(home, home.m.nico, home.m.carlos, 1000, carlos);
    await guard(home, home.m.nico, [home.m.ana]);
    await resolve(home, payment, "void", carlos);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1000 });
    await guard(home, home.m.nico, []);
    await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await guard(home, home.m.nico, [home.m.dani]);
    await h.as(ana).ok("DELETE", home.E(`/expenses/${first.id}`));
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: 0, [home.m.dani]: -1000, [home.m.carlos]: 1000 });
    await sound(home);
  });

  it("RF-GAS-19 CA3 y CA4 (excepción): quitar al menor del reparto y volver a ponerlo es una entrada nueva, de los tutores de ese momento", async () => {
    for (const how of ["cargado", "cargado y pagado", "asumido", "sin tutores"]) {
      const home = await newHome(`Volver ${how}`);
      const { ana: anaId, dani: daniId, carlos: carlosId, nico } = home.m;
      if (how !== "asumido") await guard(home, nico, [anaId]);
      const expense = await spend(home, carlosId, { [nico]: 1000 });
      if (how === "asumido") await guard(home, nico, [anaId]);
      if (how === "cargado y pagado") await paid(home, anaId, carlosId, 1000, carlos);
      await guard(home, nico, how === "sin tutores" ? [] : [daniId]);
      expect(await shownOf(home), how).toMatchObject({ [nico]: 0, [anaId]: how === "cargado y pagado" ? 0 : -1000, [daniId]: 0 });
      await edit(home, expense.id, { split: custom({ [carlosId]: 1000 }) });
      await edit(home, expense.id, { split: custom({ [nico]: 1000 }) });
      // Lo que Ana pagó se le debe a ella.
      const [anaCents, carlosCents] = how === "cargado y pagado" ? [1000, 0] : [0, 1000];
      expect(await shownOf(home), how).toMatchObject({ [anaId]: anaCents, [carlosId]: carlosCents, ...(how === "sin tutores" ? { [nico]: -1000, [daniId]: 0 } : { [nico]: 0, [daniId]: -1000 }) });
      await sound(home);
    }
  });

  it("RF-GAS-19 CA4: un cobro del menor confirmado por error y anulado deja a todos como estaban", async () => {
    const home = await newHome("Cobro anulado");
    await spend(home, home.m.carlos, { [home.m.nico]: 600 });
    await guard(home, home.m.nico, [home.m.ana]);
    const before = await stateOf(home);
    const received = await pay(home, home.m.eva, home.m.nico, 500);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1100 });
    await resolve(home, received.id, "void", ana);
    expect(await stateOf(home)).toEqual(before);
    await sound(home);
  });

  it("RF-GAS-19 CA4: confirmar o anular un pago que hace el menor no recalcula lo que su tutora ya había asumido", async () => {
    const home = await newHome("Pago del menor");
    const { ana: tutora, dani: otra, nico } = home.m;
    const [first, second] = [await spend(home, nico, { [otra]: 200 }), await spend(home, nico, { [otra]: 200 })];
    await spend(home, otra, { [nico]: 300 });
    await spend(home, otra, { [nico]: 500 });
    await guard(home, nico, [tutora]);
    expect(await shownOf(home)).toMatchObject({ [tutora]: -400, [otra]: 400, [nico]: 0 });
    // Dos correcciones que dejan lo asumido donde un recálculo entero no lo dejaría.
    await edit(home, first.id, { amountCents: 1000, paidByMemberId: otra, split: custom({ [otra]: 1000 }) });
    await edit(home, first.id, { amountCents: 100, paidByMemberId: nico, split: custom({ [otra]: 100 }) });
    await edit(home, second.id, { paidByMemberId: otra });
    const before = { [tutora]: -700, [otra]: 700, [nico]: 0 };
    expect(await shownOf(home)).toMatchObject(before);
    const payment = (await h.as(ana).ok("POST", home.E("/settlements"), { fromMemberId: nico, toMemberId: otra, amountCents: 300 })).json as Settlement;
    await h.as(dani).ok("POST", home.E(`/settlements/${payment.id}/confirm`), {});
    expect(await shownOf(home)).toMatchObject({ [tutora]: -700, [otra]: 400, [nico]: 300 });
    await h.as(ana).ok("POST", home.E(`/settlements/${payment.id}/void`), {});
    expect(await shownOf(home)).toMatchObject(before);
  });

  it("RF-GAS-19 CA4 y RF-GAS-42: nombrar tutores cancela las propuestas de cierre del menor y asumen toda su deuda", async () => {
    const home = await newHome("Propuesta");
    await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    expect(await propose(home)).toBe(1);
    await h.as(ana).ok("POST", H(home.id, "/status"), { status: "ACTIVE" });
    await guard(home, home.m.nico, [home.m.ana]);
    const [proposal] = (await h.as(ana).ok("GET", home.E("/settlements"))).json.items as Settlement[];
    expect(proposal).toMatchObject({ origin: "CLOSING", status: "CANCELLED", fromMemberId: home.m.nico });
    expect(await activityOf(home, "expenses.settlement.cancelled")).toHaveLength(1);
    expect(await planOf(home)).toEqual([[home.m.ana, home.m.carlos, 1000]]);
    await paid(home, home.m.ana, home.m.carlos, 1000, carlos);
    expect(await planOf(home)).toEqual([]);
    await sound(home);
  });

  it("RF-GAS-19 CA4: cancelar un pago del menor mientras se confirma otro que él cobra no se interbloquea", async () => {
    const home = await newHome("Dos traspasos");
    await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    const declared = await pay(home, home.m.nico, home.m.carlos, 1000);
    await guard(home, home.m.nico, [home.m.dani]);
    // La primera vez que Dani entra en el libro sería con cualquiera de los dos.
    const received = (await h.as(dani).ok("POST", home.E("/settlements"), { fromMemberId: home.m.dani, toMemberId: home.m.nico, amountCents: 100 })).json as Settlement;
    const held = await holdInTransaction((trx) => tenantDb(trx, home.id).lockKey(GUARDIAN_DEBT_LOCK));
    const cancel = h.as(ana).ok("POST", home.E(`/settlements/${declared.id}/cancel`), {});
    await waitForLockWaiters(1);
    const confirm = h.as(ana).ok("POST", home.E(`/settlements/${received.id}/confirm`), {});
    await waitForLockWaiters(2);
    await held.release();
    await Promise.all([cancel, confirm]);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.dani]: -1000, [home.m.carlos]: 1000 });
    await sound(home);
  });

  it("RF-GAS-19 CA4 y RF-NUC-174: borrar un vehículo o una mascota con gastos del menor mientras se edita uno imputado no se interbloquea", async () => {
    for (const kind of ["vehicles", "pets"] as const) {
      const home = await newHome(`Borrar ${kind}`);
      await h.as(ana).ok("PUT", H(home.id, `/modules/${kind}`), { enabled: true });
      const id = createId();
      const base = { id, householdId: home.id, name: "León", createdByMemberId: home.m.ana };
      if (kind === "vehicles") await db().insertInto("vehicles_vehicle").values({ ...base, type: "CAR" }).execute();
      else await db().insertInto("pets_pet").values({ ...base, speciesKey: "dog" }).execute();
      const path = kind === "vehicles" ? `/vehicles/vehicles/${id}` : `/pets/pets/${id}`;
      if (kind === "vehicles") await h.as(ana).ok("POST", H(home.id, `${path}/inspections`), { result: "FAVORABLE", inspectionDate: addToPlainDate(today(), { days: -1 }), amountCents: 5000 });
      else await h.as(ana).ok("POST", H(home.id, "/pets/visits"), { petId: id, status: "COMPLETED", visitDate: today(), cost: { amountCents: 5000 } });
      const linked = await db().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).executeTakeFirstOrThrow();
      await edit(home, linked.id, { split: custom({ [home.m.nico]: 5000 }), paidByMemberId: home.m.carlos });
      const allocated = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
      await h.as(ana).ok("POST", H(home.id, "/costs/allocate"), { expenseId: allocated.id, subject: { moduleId: kind, entityType: kind === "vehicles" ? "vehicle" : "pet", entityId: id } });
      await guard(home, home.m.nico, [home.m.ana]);
      expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -6000 });

      const held = await holdInTransaction((trx) => tenantDb(trx, home.id).lockKey(GUARDIAN_DEBT_LOCK));
      const change = edit(home, allocated.id, { amountCents: 900 });
      await waitForLockWaiters(1);
      const removal = h.as(ana).ok("DELETE", H(home.id, path), { confirmName: "León", deleteExpenses: true });
      await waitForLockWaiters(2);
      await held.release();
      await Promise.all([change, removal]);
      expect(await shownOf(home), kind).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -900, [home.m.carlos]: 900 });
      await sound(home);
    }
  });

  it("RF-GAS-19 CA4 y RF-MAS-09: borrar una mascota mientras se edita el gasto de un pago compartido de su póliza no se interbloquea", async () => {
    const home = await newHome("Póliza");
    await h.as(ana).ok("PUT", H(home.id, "/modules/pets"), { enabled: true });
    const post = async (path: string, body: object) => (await h.as(ana).ok("POST", H(home.id, path), body)).json.id as string;
    const petId = await post("/pets/pets", { name: "Nube", speciesKey: "dog" });
    const other = await post("/pets/pets", { name: "Luna", speciesKey: "dog" });
    await post("/pets/visits", { petId, status: "COMPLETED", visitDate: today(), cost: { amountCents: 5000 } });
    const policyId = await post("/pets/insurance-policies", { insurerName: "Mutua", type: "HEALTH", petIds: [petId, other] });
    const payment = await post("/pets/service-records", { policyId, kind: "INSURANCE_PREMIUM", title: "Prima", startDate: today(), cost: { amountCents: 3000 } });
    // El pago era de las dos; sin Luna, la póliza es solo de Nube y se va con ella.
    await h.as(ana).ok("DELETE", H(home.id, `/pets/pets/${other}`), { confirmName: "Luna" });
    const costs = await db().selectFrom("core_cost").select(["sourceId", "providerRefId"]).where("householdId", "=", home.id).execute();
    expect(costs).toHaveLength(2);
    for (const cost of costs) await edit(home, cost.providerRefId ?? "", { split: custom({ [home.m.nico]: cost.sourceId === payment ? 3000 : 5000 }), paidByMemberId: home.m.carlos });
    await guard(home, home.m.nico, [home.m.ana]);
    const shared = costs.find((cost) => cost.sourceId === payment)?.providerRefId ?? "";

    const held = await holdInTransaction((trx) => tenantDb(trx, home.id).lockKey(GUARDIAN_DEBT_LOCK));
    const removal = h.as(ana).ok("DELETE", H(home.id, `/pets/pets/${petId}`), { confirmName: "Nube", deleteExpenses: true });
    await waitForLockWaiters(1);
    const change = h.as(ana).send("PATCH", home.E(`/expenses/${shared}`), { amountCents: 2900 });
    await waitForLockWaiters(2);
    await held.release();
    await removal;
    expect((await change).status).toBeLessThan(500);
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0 });
    await sound(home);
  });

  it("RF-GAS-19 CA4: pagos, tutores, ediciones, borrados y una baja a la vez: ningún error y el menor no queda debiendo", async () => {
    for (let round = 0; round < 8; round += 1) {
      const home = await newHome(`Todo a la vez ${round}`);
      const old = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
      const other = await spend(home, home.m.dani, { [home.m.nico]: 700 });
      const payment = await pay(home, home.m.nico, home.m.carlos, 400);
      if (round % 2 === 1) await guard(home, home.m.nico, [home.m.dani]);
      const replies = await Promise.all([
        setGuardians(home, home.m.nico, [home.m.ana, home.m.eva]),
        h.as(carlos).send("POST", home.E(`/settlements/${payment.id}/confirm`), {}),
        h.as(ana).send("POST", home.E(`/settlements/${payment.id}/cancel`), {}),
        h.as(ana).send("PATCH", home.E(`/expenses/${old.id}`), { amountCents: 1500 }),
        h.as(ana).send("DELETE", home.E(`/expenses/${other.id}`)),
        h.as(ana).send("DELETE", H(home.id, `/members/${home.m.eva}`), {}),
      ]);
      for (const reply of replies) expect(reply.status, reply.text).toBeLessThan(500);
      // `verify-ledger` señala a un menor con tutores que deba.
      await sound(home);
    }
  });

  it("RF-GAS-19 CA5: quien sale o gana cuenta pierde la tutela aunque vuelva; un aviso atrasado no quita la que se fijó después", async () => {
    const home = await newHome("Vuelve");
    await guard(home, home.m.nico, [home.m.dani]);
    await guard(home, home.m.lola, [home.m.dani, home.m.ana]);
    const status = (value: "LEFT" | "ACTIVE") => db().updateTable("core_member").set({ status: value }).where("id", "=", home.m.dani).execute();
    const left = new Date();
    await status("LEFT");
    await status("ACTIVE");
    await deliver(home, home.m.dani, left);
    expect(await guardianRows(home)).toEqual([[home.m.lola, home.m.ana]]);
    expect(chargedOf(await spend(home, home.m.carlos, { [home.m.nico]: 100 }), home.m.nico)).toBeUndefined();
    await guard(home, home.m.nico, [home.m.dani]);
    await deliver(home, home.m.dani, left);
    expect(await guardianRows(home)).toContainEqual([home.m.nico, home.m.dani]);

    // Los avisos llegan por el bus: la baja y la unión dejan su entrega para Gastos.
    await leave(home, home.m.dani);
    const outbox = await db().selectFrom("core_event_outbox").select("event").where("householdId", "=", home.id).where("consumer", "=", "expenses").execute();
    expect(outbox.map((row) => row.event)).toContain("core.member.left");

    // Con el módulo desactivado no llegan: al activarlo se repasa.
    await h.as(ana).ok("PUT", H(home.id, "/modules/expenses"), { enabled: false });
    await leave(home, home.m.lola);
    await h.as(ana).ok("PUT", H(home.id, "/modules/expenses"), { enabled: true });
    expect(await guardianRows(home)).toEqual([]);
    await sound(home);
  });

  it("RF-GAS-19 CA2: lo que se le debe al menor sigue siendo suyo", async () => {
    const home = await newHome("A favor");
    await guard(home, home.m.nico, [home.m.ana]);
    const paid = await spend(home, home.m.nico, { [home.m.nico]: 400, [home.m.carlos]: 600 });
    // Puso 1000: se le deben; de su parte responde Ana.
    expect(await entriesOf(home, paid.id)).toEqual({ [home.m.nico]: 1000, [home.m.ana]: -400, [home.m.carlos]: -600 });
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 1000, [home.m.ana]: -400, [home.m.carlos]: -600 });
    await sound(home);
  });

  it("RF-GAS-19 CA1: si paga el único tutor no hay asiento, pero queda a quién se cargó", async () => {
    const home = await newHome("Paga el tutor");
    await guard(home, home.m.nico, [home.m.ana]);
    const own = await spend(home, home.m.ana, { [home.m.nico]: 1000 });
    expect(await entriesOf(home, own.id)).toBeNull();
    expect(chargedOf(own, home.m.nico)).toEqual([{ memberId: home.m.ana, amountCents: 1000 }]);
    // Con otro pagador aparece el asiento, a nombre de la tutora.
    await edit(home, own.id, { paidByMemberId: home.m.carlos });
    expect(await entriesOf(home, own.id)).toEqual({ [home.m.carlos]: 1000, [home.m.ana]: -1000 });
    // Una tutora que además consume: su parte y la del niño, en una sola entrada.
    const both = await spend(home, home.m.carlos, { [home.m.ana]: 300, [home.m.nico]: 700 });
    expect(await entriesOf(home, both.id)).toEqual({ [home.m.carlos]: 1000, [home.m.ana]: -1000 });
    await sound(home);
  });

  it("RF-GAS-19 CA3: cambiar o quitar tutores no toca los asientos anteriores; editar conserva los de entonces y quien entra usa los de ahora", async () => {
    const home = await newHome("CA3");
    const bare = await spend(home, home.m.carlos, { [home.m.nico]: 200 });
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    const old = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    const entries = await entriesOf(home, old.id);
    await guard(home, home.m.nico, [home.m.dani]);
    await guard(home, home.m.lola, [home.m.eva]);
    expect(await entriesOf(home, old.id)).toEqual(entries);

    // Descripción y pagador: ni las partes ni los cargos cambian.
    const renamed = await edit(home, old.id, { description: "Otro nombre", paidByMemberId: home.m.eva });
    expect(chargedOf(renamed, home.m.nico)).toEqual([{ memberId: home.m.ana, amountCents: 500 }, { memberId: home.m.dani, amountCents: 500 }]);
    // Importe: los mismos tutores, con lo que toca ahora. Entra Lola con la suya.
    const changed = await edit(home, old.id, { amountCents: 1501, split: custom({ [home.m.nico]: 901, [home.m.lola]: 600 }) });
    expect(chargedOf(changed, home.m.nico)).toEqual([{ memberId: home.m.ana, amountCents: 451 }, { memberId: home.m.dani, amountCents: 450 }]);
    expect(chargedOf(changed, home.m.lola)).toEqual([{ memberId: home.m.eva, amountCents: 600 }]);
    expect(await entriesOf(home, old.id)).toEqual({ [home.m.eva]: 901, [home.m.ana]: -451, [home.m.dani]: -450 });
    // El rastro del saldo nombra a quien de verdad responde, al editar y al borrar.
    const [updated] = await activityOf(home, "expenses.expense.updated");
    expect(updated?.["changes"].balanceByMember).toEqual({ from: { [home.m.eva]: 1000, [home.m.ana]: -500, [home.m.dani]: -500 }, to: { [home.m.eva]: 901, [home.m.ana]: -451, [home.m.dani]: -450 } });
    await h.as(ana).ok("DELETE", home.E(`/expenses/${old.id}`));
    const [deleted] = await activityOf(home, "expenses.expense.deleted");
    expect(deleted?.["changes"].balanceByMember.from).toEqual({ [home.m.eva]: 901, [home.m.ana]: -451, [home.m.dani]: -450 });
    expect(await db().selectFrom("expenses_split_charge").select("id").where("expenseId", "=", old.id).execute()).toEqual([]);

    // El gasto de antes de tener tutores sigue siendo suyo aunque se edite.
    expect(chargedOf(await edit(home, bare.id, { amountCents: 300 }), home.m.nico)).toBeUndefined();
    expect(await entriesOf(home, bare.id)).toEqual({ [home.m.carlos]: 300, [home.m.nico]: -300 });
    await sound(home);
  });

  it("RF-GAS-19: si un tutor sale responden los demás; sin ninguno, el menor; lo ya cargado al que salió se conserva también al editar", async () => {
    const home = await newHome("Sale un tutor");
    await guard(home, home.m.nico, [home.m.dani, home.m.eva]);
    const old = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await leave(home, home.m.dani);
    expect(chargedOf(await spend(home, home.m.carlos, { [home.m.nico]: 100 }), home.m.nico)).toEqual([{ memberId: home.m.eva, amountCents: 100 }]);
    expect(chargedOf(await edit(home, old.id, { amountCents: 2000 }), home.m.nico)).toEqual([{ memberId: home.m.dani, amountCents: 1000 }, { memberId: home.m.eva, amountCents: 1000 }]);
    expect((await balancesOf(home)).members.find((row) => row.memberId === home.m.dani)).toMatchObject({ status: "FORMER", balanceCents: -1000 });
    // Guardar otra vez a quien queda no es un cambio visible, pero olvida a quien salió: si volviera, no sería tutor.
    const events = (await activityOf(home, "expenses.memberProfile.guardiansChanged")).length;
    await guard(home, home.m.nico, [home.m.eva]);
    expect((await activityOf(home, "expenses.memberProfile.guardiansChanged")).length).toBe(events);
    expect((await db().selectFrom("expenses_member_guardian").select("guardianMemberId").where("householdId", "=", home.id).execute()).map((row) => row.guardianMemberId)).toEqual([home.m.eva]);

    await leave(home, home.m.eva);
    const last = await spend(home, home.m.carlos, { [home.m.nico]: 100 });
    expect(chargedOf(last, home.m.nico)).toBeUndefined();
    expect(await entriesOf(home, last.id)).toEqual({ [home.m.carlos]: 100, [home.m.nico]: -100 });
    await sound(home);
  });

  it("RF-GAS-19: un menor que pasa a tener cuenta responde de lo nuevo; lo cargado y lo asumido se quedan como estaban", async () => {
    const home = await newHome("Con cuenta");
    await spend(home, home.m.carlos, { [home.m.nico]: 300 });
    await guard(home, home.m.nico, [home.m.ana]);
    const old = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1300 });
    const nico = await h.createPerson("Nico");
    await db().updateTable("core_member").set({ userId: nico.id }).where("id", "=", home.m.nico).execute();
    expect(await shownOf(home)).toMatchObject({ [home.m.nico]: 0, [home.m.ana]: -1300 });
    expect(chargedOf(await spend(home, home.m.carlos, { [home.m.nico]: 50 }), home.m.nico)).toBeUndefined();
    expect(chargedOf(await edit(home, old.id, { amountCents: 1200 }), home.m.nico)).toEqual([{ memberId: home.m.ana, amountCents: 1200 }]);
    expect((await h.as(ana).ok("GET", home.E(`/member-profiles/${home.m.nico}`))).json.guardianMemberIds).toEqual([]);
    expect(await setGuardians(home, home.m.nico, [home.m.ana])).toMatchObject({ status: 422, json: { code: "DEPENDENT_HAS_ACCOUNT" } });
    await sound(home);
  });

  it("RF-GAS-19 y RF-GAS-26: en un reparto por líneas del ticket se carga la parte que salga de ellas, también al cambiarlas", async () => {
    const home = await newHome("Por líneas");
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    const line = (description: string, totalCents: number, assigneeMemberIds: string[]) => ({ description, quantity: "1", unitPriceCents: totalCents, totalCents, assigneeMemberIds });
    const split = { strategy: "ITEMIZED", participants: [{ memberId: home.m.carlos }, { memberId: home.m.nico }] };
    const expense = (await h.as(ana).ok("POST", home.E("/expenses"), { description: "Súper", amountCents: 1000, paidByMemberId: home.m.carlos, split, receipt: { lines: [line("Pan", 299, [home.m.carlos]), line("Zumo", 701, [home.m.nico])] } })).json as Expense;
    expect(await entriesOf(home, expense.id)).toEqual({ [home.m.carlos]: 701, [home.m.ana]: -351, [home.m.dani]: -350 });
    const next = await edit(home, expense.id, { receipt: { lines: [line("Pan", 600, [home.m.carlos]), line("Zumo", 400, [home.m.nico])] } });
    expect(chargedOf(next, home.m.nico)).toEqual([{ memberId: home.m.ana, amountCents: 200 }, { memberId: home.m.dani, amountCents: 200 }]);
    expect(await entriesOf(home, expense.id)).toEqual({ [home.m.carlos]: 400, [home.m.ana]: -200, [home.m.dani]: -200 });
    await sound(home);
  });

  it("RF-GAS-19, RF-GAS-51 y RF-GAS-53: las ocurrencias de una serie y los gastos importados usan los tutores del momento", async () => {
    const home = await newHome("Series y CSV");
    const start = addToPlainDate(today(), { days: -8 });
    const first = await spend(home, home.m.carlos, { [home.m.nico]: 1000 }, { date: start, recurrence: { unit: "WEEK", every: 1 } });
    expect(chargedOf(first, home.m.nico)).toBeUndefined();
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    const household = await db().selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).where("id", "=", home.id).executeTakeFirstOrThrow();
    expect(await materializeHousehold({ householdId: home.id, household, db: tenantDb(db(), home.id), actor: { kind: "system", memberId: null }, now: new Date() })).toEqual({ created: 1, failed: 0 });
    const occurrence = await db().selectFrom("expenses_expense").select("id").where("householdId", "=", home.id).where("id", "<>", first.id).executeTakeFirstOrThrow();
    expect(await entriesOf(home, occurrence.id)).toEqual({ [home.m.carlos]: 1000, [home.m.ana]: -500, [home.m.dani]: -500 });

    await h.as(ana).ok("PUT", home.E(`/member-profiles/${home.m.nico}`), { includeInDefaultSplit: true });
    for (const memberId of [home.m.dani, home.m.carlos, home.m.eva]) await h.as(ana).ok("PUT", home.E(`/member-profiles/${memberId}`), { includeInDefaultSplit: false });
    await h.as(carlos).ok("POST", home.E("/imports"), { rows: [{ date: today(), amountCents: 1000, description: "Recibo A" }, { date: today(), amountCents: 501, description: "Recibo B" }] });
    const imported = await db().selectFrom("expenses_expense").select(["id", "amountCents"]).where("householdId", "=", home.id).where("importFingerprint", "is not", null).orderBy("amountCents", "desc").execute();
    // A medias entre Ana y Nico; la mitad de Nico, entre Ana y Dani.
    expect(await entriesOf(home, imported[0]?.id ?? "")).toEqual({ [home.m.carlos]: 1000, [home.m.ana]: -750, [home.m.dani]: -250 });
    expect(await entriesOf(home, imported[1]?.id ?? "")).toEqual({ [home.m.carlos]: 501, [home.m.ana]: -376, [home.m.dani]: -125 });
    await sound(home);
  });

  it("RF-GAS-19 y RF-GAS-04 CA6: un pago ya confirmado de un tutor cuenta como saldo liquidado del gasto del menor", async () => {
    const home = await newHome("Liquidado");
    await guard(home, home.m.nico, [home.m.dani]);
    const expense = await spend(home, home.m.carlos, { [home.m.nico]: 500 });
    const covered = async () => ((await h.as(ana).ok("GET", home.E(`/expenses/${expense.id}`))).json as Expense).affectsSettledBalance;
    expect(await covered()).toBe(false);
    const payment = (await h.as(dani).ok("POST", home.E("/settlements"), { toMemberId: home.m.eva, amountCents: 100 })).json;
    await h.as(eva).ok("POST", home.E(`/settlements/${payment.id}/confirm`), {});
    expect(await covered()).toBe(true);
  });

  it("RF-GAS-19: los tutores los cambian OWNER y ADMIN; cada rechazo con su código, y el hogar o el miembro ajeno, 404", async () => {
    const home = await newHome("Permisos");
    const other = await newHome("Otro hogar");
    for (const person of [carlos, eva]) expect((await setGuardians(home, home.m.nico, [home.m.ana], person)).status).toBe(403);
    expect((await setGuardians(home, home.m.nico, [home.m.ana], dani)).status).toBe(200);
    expect((await setGuardians(home, home.m.nico, [home.m.ana], await h.createPerson("Extra"))).status).toBe(404);
    expect((await setGuardians(home, other.m.nico, [home.m.ana])).status).toBe(404);
    expect((await setGuardians(home, createId(), [])).status).toBe(404);
    expect(await setGuardians(home, home.m.carlos, [home.m.ana])).toMatchObject({ status: 422, json: { code: "DEPENDENT_HAS_ACCOUNT" } });
    // Sin cuenta, él mismo, de otro hogar o inexistente: el mismo error, y nada cambia.
    for (const guardian of [home.m.lola, home.m.nico, other.m.ana, createId()]) {
      expect(await setGuardians(home, home.m.nico, [home.m.dani, guardian])).toMatchObject({ status: 422, json: { code: "GUARDIAN_INVALID" } });
    }
    await leave(home, home.m.eva);
    expect(await setGuardians(home, home.m.nico, [home.m.eva])).toMatchObject({ status: 422, json: { code: "GUARDIAN_INVALID" } });
    expect((await h.as(eva).get(home.E("/member-profiles"))).status).toBe(404);
    await leave(home, home.m.lola);
    expect((await setGuardians(home, home.m.lola, [home.m.ana])).status).toBe(404);
    expect((await h.as(carlos).ok("GET", home.E(`/member-profiles/${home.m.nico}`))).json.guardianMemberIds).toEqual([home.m.ana]);
    // Cambiar el peso no toca los tutores, y la respuesta los trae.
    expect((await h.as(ana).ok("PUT", home.E(`/member-profiles/${home.m.nico}`), { defaultShares: 3 })).json).toMatchObject({ defaultShares: 3, guardianMemberIds: [home.m.ana] });

    for (const status of ["SETTLING", "ARCHIVED"] as const) {
      await db().updateTable("core_household").set({ status }).where("id", "=", home.id).execute();
      expect(await setGuardians(home, home.m.nico, [])).toMatchObject({ status: 409, json: { code: "HOUSEHOLD_NOT_WRITABLE" } });
      expect((await balancesOf(home)).members.find((row) => row.memberId === home.m.nico)?.guardianMemberIds).toEqual([home.m.ana]);
    }
  });

  it("RF-GAS-19 y RF-NUC-112: el cambio queda en la actividad con los nombres; repetirlo no deja otra entrada", async () => {
    const home = await newHome("Actividad");
    await guard(home, home.m.nico, [home.m.ana]);
    await guard(home, home.m.nico, [home.m.ana]);
    await guard(home, home.m.nico, [home.m.dani, home.m.ana]);
    const entries = await activityOf(home, "expenses.memberProfile.guardiansChanged");
    expect(entries).toHaveLength(2);
    expect(JSON.stringify(entries[0])).toContain("Se cambiaron los tutores de Nico");
    expect(entries[0]).toMatchObject({ ref: { moduleId: "core", entityType: "member", entityId: home.m.nico }, details: [{ field: "guardians", label: "Tutores", from: "Ana", to: "Ana, Dani" }] });
  });

  it("RF-GAS-19, RF-NUC-28 (a la vez): si el hogar se cierra para borrarse, ni cambian los tutores ni se traspasa ninguna deuda", async () => {
    const home = await newHome("Se cierra");
    await guard(home, home.m.lola, [home.m.ana]);
    const own = await spend(home, home.m.carlos, { [home.m.nico]: 500, [home.m.lola]: 700 });
    const snapshot = async () => ({
      guardians: await db().selectFrom("expenses_member_guardian").select(["dependentMemberId", "guardianMemberId"]).where("householdId", "=", home.id).execute(),
      transfers: await db().selectFrom("expenses_guardian_transfer").select("id").where("householdId", "=", home.id).execute(),
      entries: await db().selectFrom("expenses_ledger_entry").select(["id", "amountCents"]).where("householdId", "=", home.id).orderBy("id").execute(),
    });
    const before = await snapshot();
    const attempts = [
      () => setGuardians(home, home.m.nico, [home.m.dani]),
      () => h.as(ana).send("PATCH", home.E(`/expenses/${own.id}`), { amountCents: 2000, split: custom({ [home.m.nico]: 900, [home.m.lola]: 1100 }) }),
    ];
    for (const attempt of attempts) {
      const held = await holdInTransaction((trx) =>
        trx.updateTable("core_household").set({ removalRequestedAt: new Date(), removalDueAt: new Date(Date.now() + 7 * 86_400_000) }).where("id", "=", home.id).execute().then(() => trx.selectFrom("core_household").select("id").where("id", "=", home.id).forUpdate().execute()),
      );
      const pending = attempt();
      await waitForLockWaiters(1);
      await held.release();
      expect((await pending).status).toBe(404);
      expect(await snapshot()).toEqual(before);
      await db().updateTable("core_household").set({ removalRequestedAt: null, removalDueAt: null }).where("id", "=", home.id).execute();
    }
    expect(await verifyHouseholdLedger(db(), home.id)).toEqual([]);
  });

  it("RF-GAS-19: un cambio de tutores espera a un alta en curso, y el alta que llega después ve los nuevos", async () => {
    const home = await newHome("Espera");
    await guard(home, home.m.nico, [home.m.ana]);
    // Un alta a medias: tiene el hogar y los miembros como los deja `lockActiveMembers`.
    const held = await holdInTransaction(async (trx) => {
      await trx.selectFrom("core_household").select("id").where("id", "=", home.id).forKeyShare().execute();
    });
    let done = false;
    const change = guard(home, home.m.nico, [home.m.dani]).then((profile) => {
      done = true;
      return profile;
    });
    await waitForLockWaiters(1);
    expect(done).toBe(false);
    await held.release();
    expect((await change).guardianMemberIds).toEqual([home.m.dani]);
    expect(chargedOf(await spend(home, home.m.carlos, { [home.m.nico]: 10 }), home.m.nico)).toEqual([{ memberId: home.m.dani, amountCents: 10 }]);
  });

  it("RF-GAS-19: cambios de tutores a la vez que altas: cada gasto lleva un conjunto entero, nunca una mezcla, y los cambios tampoco se mezclan", async () => {
    const home = await newHome("Carrera");
    const sets = [[home.m.ana], [home.m.dani, home.m.carlos], [home.m.ana, home.m.eva], []];
    const allowed = new Set(sets.map((ids) => ids.join()));
    for (let round = 0; round < 6; round += 1) {
      const changes = sets.map((ids) => guard(home, home.m.nico, ids));
      const creations = Array.from({ length: 6 }, (_, index) => spend(home, home.m.carlos, { [home.m.nico]: 1000 + index, [home.m.ana]: 10 }));
      const [profiles, expenses] = await Promise.all([Promise.all(changes), Promise.all(creations)]);
      expect(profiles.map((profile) => profile.guardianMemberIds?.join())).toEqual(sets.map((ids) => ids.join()));
      for (const expense of expenses) expect(allowed).toContain((chargedOf(expense, home.m.nico) ?? []).map((charge) => charge.memberId).join());
      const stored = (await h.as(ana).ok("GET", home.E(`/member-profiles/${home.m.nico}`))).json.guardianMemberIds as string[];
      expect(allowed).toContain(stored.join());
    }
    await sound(home);
  });

  it("RF-GAS-19: `verify-ledger` avisa de un cargo tocado a mano y sigue comparando el resto", async () => {
    const home = await newHome("Corrupto");
    await guard(home, home.m.nico, [home.m.ana, home.m.dani]);
    const expense = await spend(home, home.m.carlos, { [home.m.nico]: 1000 });
    await db().updateTable("expenses_split_charge").set({ amountCents: 1 }).where("expenseId", "=", expense.id).where("guardianMemberId", "=", home.m.ana).execute();
    await db().updateTable("expenses_ledger_transaction").set({ postedDate: "2020-01-01" }).where("expenseId", "=", expense.id).execute();
    expect((await verifyHouseholdLedger(db(), home.id)).map((difference) => [difference.code, difference.key])).toEqual([
      ["CHARGE_INVALID", `expense:${expense.id}`],
      ["MISMATCH", `expense:${expense.id}`],
    ]);
  });

  it("RF-GAS-19 y RF-GAS-34 CA5: tras cada paso de secuencias al azar, el libro suma cero y coincide con la fórmula directa y con `verify-ledger`", async () => {
    let seed = 20261223;
    let undone = 0;
    let drifted = 0;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % max;
    };
    const pick = <T>(items: readonly T[]): T => items[random(items.length)] as T;

    const done = new Set<string>();
    for (let sequence = 0; sequence < 4; sequence += 1) {
      const home = await newHome(`Secuencia ${sequence}`);
      const people = Object.values(home.m);
      const adults = [home.m.ana, home.m.dani, home.m.carlos, home.m.eva];
      const kids = [home.m.nico, home.m.lola];
      // Modelo propio, sin leer los cargos de la base de datos.
      let guardians = new Map<string, string[]>();
      const gone = new Set<string>();
      const present = (ids: readonly string[]) => ids.filter((id) => !gone.has(id));
      const expenses = new Map<string, { amountCents: number; paidByMemberId: string; parts: Record<string, number>; used: Map<string, string[]> }>();
      const settlements = new Map<string, { fromMemberId: string; toMemberId: string; amountCents: number; status: string }>();
      const randomParts = () => {
        const chosen = present(people).filter(() => random(2) === 0);
        return Object.fromEntries((chosen.length > 0 ? chosen : [home.m.nico]).map((memberId) => [memberId, 1 + random(2000)]));
      };
      const chargesOf = (expense: { parts: Record<string, number>; used: Map<string, string[]> }): SplitCharge[] =>
        chargesFor(Object.entries(expense.parts).map(([memberId, amountCents]) => ({ memberId, amountCents })), expense.used);
      const usedBy = (parts: Record<string, number>, previous?: { parts: Record<string, number>; used: Map<string, string[]> }) =>
        new Map(
          Object.keys(parts).flatMap((memberId) => {
            const ids = previous && memberId in previous.parts ? previous.used.get(memberId) : guardians.get(memberId);
            return ids?.length ? [[memberId, ids] as const] : [];
          }),
        );

      for (let step = 0; step < 60; step += 1) {
        const action = pick(["create", "create", "create", "edit", "edit", "amount", "undo", "undo", "remove", "guardians", "guardians", "settle", "settle", "resolve", "resolve", "void", "leave"]);
        const expenseId = expenses.size > 0 ? pick([...expenses.keys()]) : undefined;
        const current = expenseId === undefined ? undefined : expenses.get(expenseId);
        if (action === "create") {
          const parts = randomParts();
          const paidByMemberId = pick(present(people));
          const created = await spend(home, paidByMemberId, parts);
          expenses.set(created.id, { amountCents: sum(parts), paidByMemberId, parts, used: usedBy(parts) });
        } else if (action === "edit" && expenseId && current) {
          const parts = randomParts();
          const paidByMemberId = pick(present(people));
          await edit(home, expenseId, { amountCents: sum(parts), paidByMemberId, split: custom(parts) });
          expenses.set(expenseId, { amountCents: sum(parts), paidByMemberId, parts, used: usedBy(parts, current) });
        } else if (action === "amount" && expenseId && current) {
          if (Object.keys(current.parts).some((memberId) => gone.has(memberId))) continue;
          // Solo el importe: se reaplica la estrategia guardada; las partes las dice la respuesta.
          const amountCents = current.amountCents + 1 + random(500);
          const edited = await edit(home, expenseId, { amountCents, split: { strategy: "EQUAL", participants: Object.keys(current.parts).map((memberId) => ({ memberId })) } });
          expenses.set(expenseId, { ...current, amountCents, parts: Object.fromEntries(edited.splits.map((split) => [split.memberId, split.amountCents])) });
        } else if (action === "undo" && expenseId && current) {
          // Una errata cualquiera (importe, pagador, alguien de más) y su corrección.
          if ([current.paidByMemberId, ...Object.keys(current.parts)].some((memberId) => gone.has(memberId))) continue;
          const before = await ledgerOf(home);
          const wrong = Object.fromEntries([...new Set([...Object.keys(current.parts), pick(present(people))])].map((memberId) => [memberId, 1 + random(4000)]));
          await edit(home, expenseId, { amountCents: sum(wrong), split: custom(wrong), paidByMemberId: pick(present(people)) });
          await edit(home, expenseId, { amountCents: current.amountCents, split: custom(current.parts), paidByMemberId: current.paidByMemberId });
          const after = await ledgerOf(home);
          undone += 1;
          if (people.some((memberId) => (after.get(memberId) ?? 0) !== (before.get(memberId) ?? 0))) drifted += 1;
        } else if (action === "remove" && expenseId) {
          await h.as(ana).ok("DELETE", home.E(`/expenses/${expenseId}`));
          expenses.delete(expenseId);
        } else if (action === "leave") {
          // Una baja por secuencia, a mitad: un tutor posible o un niño.
          if (step < 25 || gone.size > 0) continue;
          const memberId = pick([home.m.dani, home.m.eva, home.m.lola]);
          await leave(home, memberId);
          await deliver(home, memberId);
          gone.add(memberId);
          guardians = new Map([...guardians].flatMap(([kid, ids]) => {
            const rest = ids.filter((id) => id !== memberId);
            return kid === memberId || rest.length === 0 ? [] : [[kid, rest] as const];
          }));
        } else if (action === "guardians") {
          const kid = pick(present(kids));
          const ids = present(adults).filter(() => random(2) === 0);
          await guard(home, kid, ids);
          guardians = new Map(guardians);
          if (ids.length > 0) guardians.set(kid, ids);
          else guardians.delete(kid);
        } else if (action === "settle") {
          const fromMemberId = pick(people);
          const toMemberId = pick(people.filter((memberId) => memberId !== fromMemberId));
          const amountCents = 1 + random(1500);
          const settlement = (await h.as(ana).ok("POST", home.E("/settlements"), { fromMemberId, toMemberId, amountCents })).json;
          settlements.set(settlement.id, { fromMemberId, toMemberId, amountCents, status: settlement.status });
        } else {
          const wanted = action === "resolve" ? "PENDING" : action === "void" ? "CONFIRMED" : null;
          const found = [...settlements].find(([, settlement]) => settlement.status === wanted);
          if (!found) continue;
          // Quien no tiene cuenta o ha salido no puede: lo resuelve la administradora.
          const receiver = (gone.has(found[1].toMemberId) ? undefined : [ana, dani, carlos, eva][adults.indexOf(found[1].toMemberId)]) ?? ana;
          const verb = action === "void" ? "void" : random(3) === 0 ? "reject" : "confirm";
          await h.as(verb === "void" ? ana : receiver).ok("POST", home.E(`/settlements/${found[0]}/${verb}`), {});
          found[1].status = verb === "void" ? "VOIDED" : verb === "reject" ? "REJECTED" : "CONFIRMED";
        }
        done.add(action);

        const where = `secuencia ${sequence}, paso ${step} (${action})`;
        const expected = directBalances(
          [...expenses.values()].map((expense) => ({ ...expense, splits: Object.entries(expense.parts).map(([memberId, amountCents]) => ({ memberId, amountCents })), charges: chargesOf(expense) })),
          [...settlements.values()].filter((settlement) => settlement.status === "CONFIRMED"),
        );
        const ledger = await ledgerOf(home);
        expect([...ledger.values()].reduce((total, cents) => total + cents, 0), where).toBe(0);
        const transfers = await db().selectFrom("expenses_guardian_transfer").select(["dependentMemberId", "guardianMemberId", "amountCents"]).where("householdId", "=", home.id).execute();
        const moved = (memberId: string) => transfers.reduce((total, row) => total + (row.dependentMemberId === memberId ? row.amountCents : row.guardianMemberId === memberId ? -row.amountCents : 0), 0);
        for (const memberId of people) expect(ledger.get(memberId) ?? 0, `${where}: libro de ${memberId}`).toBe((expected.get(memberId) ?? 0) + moved(memberId));
        expect(await verifyHouseholdLedger(db(), home.id), where).toEqual([]);
        const total = (status: string, side: "fromMemberId" | "toMemberId", memberId: string) => [...settlements.values()].filter((row) => row.status === status && row[side] === memberId).reduce((cents, row) => cents + row.amountCents, 0);
        for (const kid of kids) {
          const balance = ledger.get(kid) ?? 0;
          if (guardians.has(kid)) expect(balance + total("PENDING", "fromMemberId", kid), `${where}: un menor con tutores solo debe lo que tiene declarado`).toBeGreaterThanOrEqual(0);
          // Lo que aporta cada gasto a su saldo, si le favorece, y los pagos que ha hecho.
          const put = [...expenses.values()].reduce((cents, expense) => cents + Math.max(0, (expense.paidByMemberId === kid ? expense.amountCents : 0) - (expense.used.has(kid) ? 0 : (expense.parts[kid] ?? 0))), 0) + total("CONFIRMED", "fromMemberId", kid);
          expect(balance, `${where}: a un menor no se le debe más de lo que ha puesto`).toBeLessThanOrEqual(put);
          expect(moved(kid), `${where}: nunca se devuelve más de lo asumido`).toBeGreaterThanOrEqual(0);
        }
        const view = await balancesOf(home);
        for (const row of view.members) expect(row.balanceCents, where).toBe(ledger.get(row.memberId) ?? 0);
        expect(view.members.reduce((cents, row) => cents + row.projectedCents, 0), where).toBe(0);
        expect(view.plan.some((payment) => guardians.has(payment.fromMemberId)), `${where}: ningún menor con tutores debe`).toBe(false);
      }
    }
    // Lo de arriba no admite excepciones; deshacer tiene la holgura que explica `transfersForChange`, muy por debajo
    // de una en las pocas ediciones que caben aquí. La proporción la mide la prueba del dominio.
    expect(undone).toBeGreaterThanOrEqual(5);
    expect(drifted).toBeLessThanOrEqual(1);
    // La semilla recorre todas las operaciones.
    expect([...done].sort()).toEqual(["amount", "create", "edit", "guardians", "leave", "remove", "resolve", "settle", "undo", "void"]);
  }, 120_000);
});
