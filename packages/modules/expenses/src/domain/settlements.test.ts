import { describe, expect, it } from "vitest";
import { balancesFromEntries, directBalances, expenseLedgerEntries, LedgerError, paymentPlan, type LedgerEntry } from "./ledger";
import {
  affectsBalance,
  canActAlone,
  canCreateSettlement,
  canTransition,
  initialSettlementStatus,
  pendingTotals,
  projectedBalance,
  SETTLEMENT_STATUSES,
  settlementCapabilities,
  settlementDedupeKey,
  settlementLedgerEntries,
  type SettlementFacts,
  type SettlementStatus,
} from "./settlements";
import { computeSplit } from "./splits";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function generator(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % max;
  };
}

const withAccount = { hasAccount: true, active: true };
const managed = { hasAccount: false, active: true };
const former = { hasAccount: true, active: false };

const debtor = { memberId: "ana", canManage: false };
const receiver = { memberId: "luis", canManage: false };
const bystander = { memberId: "eva", canManage: false };
const admin = { memberId: "dani", canManage: true };

const facts = (overrides: Partial<SettlementFacts> = {}): SettlementFacts => ({ status: "PENDING", fromMemberId: "ana", toMemberId: "luis", createdByMemberId: "ana", receiver: withAccount, ...overrides });

describe("RF-GAS-38, RF-GAS-39, RF-GAS-40: estados de una liquidación", () => {
  it("una pendiente se confirma, se rechaza o se cancela; una confirmada solo se anula; el resto son finales", () => {
    const allowed = SETTLEMENT_STATUSES.flatMap((from) => SETTLEMENT_STATUSES.filter((to) => canTransition(from, to)).map((to) => `${from}→${to}`));
    expect(allowed).toEqual(["PENDING→CONFIRMED", "PENDING→REJECTED", "PENDING→CANCELLED", "CONFIRMED→VOIDED"]);
  });

  it("RF-GAS-38 CA4: solo las confirmadas afectan al saldo", () => {
    expect(SETTLEMENT_STATUSES.filter(affectsBalance)).toEqual(["CONFIRMED"]);
  });
});

describe("RF-GAS-37, RF-GAS-41: quién declara un pago y con qué estado nace", () => {
  it("el deudor o el receptor declaran el suyo; entre terceros hace falta gestionar liquidaciones", () => {
    const parties = { fromMemberId: "ana", toMemberId: "luis" };
    expect(canCreateSettlement(debtor, parties)).toBe(true);
    expect(canCreateSettlement(receiver, parties)).toBe(true);
    expect(canCreateSettlement(bystander, parties)).toBe(false);
    expect(canCreateSettlement(admin, parties)).toBe(true);
  });

  it("declarado por el deudor nace PENDING; por el receptor («Me han pagado»), CONFIRMED", () => {
    const parties = { fromMemberId: "ana", toMemberId: "luis", receiver: withAccount };
    expect(initialSettlementStatus(debtor, parties)).toBe("PENDING");
    expect(initialSettlementStatus(receiver, parties)).toBe("CONFIRMED");
  });

  it("un administrador entre otros dos: PENDING si el receptor puede confirmar; CONFIRMED si no tiene cuenta o ya no está", () => {
    expect(initialSettlementStatus(admin, { fromMemberId: "ana", toMemberId: "luis", receiver: withAccount })).toBe("PENDING");
    expect(initialSettlementStatus(admin, { fromMemberId: "ana", toMemberId: "nico", receiver: managed })).toBe("CONFIRMED");
    expect(initialSettlementStatus(admin, { fromMemberId: "ana", toMemberId: "ex", receiver: former })).toBe("CONFIRMED");
  });

  it("el pago propio de un administrador a un miembro sin cuenta nace PENDING (confirmarlo es otro paso), y el de un miembro corriente también", () => {
    expect(initialSettlementStatus(admin, { fromMemberId: "dani", toMemberId: "nico", receiver: managed })).toBe("PENDING");
    expect(initialSettlementStatus(debtor, { fromMemberId: "ana", toMemberId: "nico", receiver: managed })).toBe("PENDING");
  });

  it("solo quien tiene cuenta y sigue en el hogar puede actuar por sí mismo", () => {
    expect([withAccount, managed, former].map(canActAlone)).toEqual([true, false, false]);
  });
});

describe("RF-GAS-38, RF-GAS-39, RF-GAS-40, RF-GAS-41: qué puede hacer cada cual con una liquidación", () => {
  const none = { update: false, cancel: false, confirm: false, reject: false, void: false };

  it("RF-GAS-38 CA1: una pendiente la confirma o la rechaza SOLO el receptor; ni el deudor ni un tercero ni un administrador si el receptor puede actuar", () => {
    expect(settlementCapabilities(receiver, facts())).toEqual({ ...none, confirm: true, reject: true });
    expect(settlementCapabilities(debtor, facts())).toMatchObject({ confirm: false, reject: false });
    expect(settlementCapabilities(bystander, facts())).toEqual(none);
    expect(settlementCapabilities(admin, facts())).toMatchObject({ confirm: false, reject: false });
  });

  it("RF-GAS-41, RF-GAS-18 CA3: un administrador confirma o rechaza en nombre de un miembro sin cuenta o de un ex miembro", () => {
    expect(settlementCapabilities(admin, facts({ toMemberId: "nico", receiver: managed }))).toMatchObject({ confirm: true, reject: true });
    expect(settlementCapabilities(admin, facts({ toMemberId: "ex", receiver: former }))).toMatchObject({ confirm: true, reject: true });
    // Sin gestionar liquidaciones, nadie más puede.
    expect(settlementCapabilities(debtor, facts({ toMemberId: "nico", receiver: managed }))).toMatchObject({ confirm: false, reject: false });
  });

  it("RF-GAS-39 CA2: un administrador registra un pago de Ana a Luis; Ana (deudora) y el administrador la editan o cancelan, Luis no", () => {
    const registered = facts({ createdByMemberId: "dani" });
    expect(settlementCapabilities(debtor, registered)).toMatchObject({ update: true, cancel: true });
    expect(settlementCapabilities(admin, registered)).toMatchObject({ update: true, cancel: true });
    expect(settlementCapabilities(receiver, registered)).toMatchObject({ update: false, cancel: false });
    expect(settlementCapabilities(bystander, registered)).toEqual(none);
  });

  it("RF-GAS-39: quien la registró la edita aunque no sea el deudor ni administre", () => {
    expect(settlementCapabilities(bystander, facts({ createdByMemberId: "eva" }))).toMatchObject({ update: true, cancel: true });
  });

  it("RF-GAS-39 CA1: una liquidación resuelta no se edita, cancela, confirma ni rechaza", () => {
    for (const status of ["CONFIRMED", "REJECTED", "CANCELLED", "VOIDED"] as SettlementStatus[]) {
      for (const actor of [debtor, receiver, admin]) {
        expect(settlementCapabilities(actor, facts({ status })), `${status} · ${actor.memberId}`).toMatchObject({ update: false, cancel: false, confirm: false, reject: false });
      }
    }
  });

  it("RF-GAS-40: una confirmada la anula el receptor o un administrador; el deudor no; y solo una confirmada", () => {
    const confirmed = facts({ status: "CONFIRMED" });
    expect(settlementCapabilities(receiver, confirmed)).toEqual({ ...none, void: true });
    expect(settlementCapabilities(admin, confirmed)).toEqual({ ...none, void: true });
    expect(settlementCapabilities(debtor, confirmed)).toEqual(none);
    for (const status of ["PENDING", "REJECTED", "CANCELLED", "VOIDED"] as SettlementStatus[]) expect(settlementCapabilities(admin, facts({ status })).void, status).toBe(false);
  });
});

describe("RF-GAS-34: asiento de una liquidación", () => {
  it("al confirmar: deudor +importe, receptor −importe; al anular, lo inverso; los dos suman cero", () => {
    const settlement = { fromMemberId: "ana", toMemberId: "luis", amountCents: 4000 };
    const confirm = settlementLedgerEntries(settlement, "confirm");
    const voided = settlementLedgerEntries(settlement, "void");
    expect(confirm).toEqual([{ memberId: "ana", amountCents: 4000 }, { memberId: "luis", amountCents: -4000 }]);
    expect(voided).toEqual([{ memberId: "ana", amountCents: -4000 }, { memberId: "luis", amountCents: 4000 }]);
    // RF-GAS-40 CA1: tras anular, los saldos son los de antes de confirmar.
    expect([...balancesFromEntries([...confirm, ...voided]).values()]).toEqual([0, 0]);
  });

  it("RF-GAS-37 CA2 y CA5: no hay asiento de un pago a uno mismo, de 0 céntimos, negativo ni fraccionario", () => {
    expect(() => settlementLedgerEntries({ fromMemberId: "ana", toMemberId: "ana", amountCents: 100 }, "confirm")).toThrow(LedgerError);
    for (const amountCents of [0, -1, 10.5, Number.NaN]) expect(() => settlementLedgerEntries({ fromMemberId: "ana", toMemberId: "luis", amountCents }, "confirm"), String(amountCents)).toThrow(LedgerError);
  });

  it("RF-GAS-34 CA3: las claves de deduplicación son settlement:<id>:confirm y settlement:<id>:void", () => {
    expect([settlementDedupeKey("s1", "confirm"), settlementDedupeKey("s1", "void")]).toEqual(["settlement:s1:confirm", "settlement:s1:void"]);
  });
});

describe("RF-GAS-35, RF-GAS-36: pagos pendientes y saldo proyectado", () => {
  it("RF-GAS-35 CA4: junto a cada saldo, lo que ha declarado y lo que le han declarado y sigue pendiente", () => {
    const totals = pendingTotals([
      { fromMemberId: "a", toMemberId: "b", amountCents: 3000 },
      { fromMemberId: "a", toMemberId: "c", amountCents: 500 },
      { fromMemberId: "c", toMemberId: "b", amountCents: 100 },
    ]);
    expect(Object.fromEntries(totals)).toEqual({
      a: { pendingOutCents: 3500, pendingInCents: 0 },
      b: { pendingOutCents: 0, pendingInCents: 3100 },
      c: { pendingOutCents: 100, pendingInCents: 500 },
    });
  });

  it("RF-GAS-36: el plan se calcula sobre el saldo proyectado: quien ya declaró su pago no vuelve a aparecer como deudor", () => {
    // A debe 50 a B y C: ya ha declarado 40 a B (pendiente). Solo queda A → C 10.
    const balances = { A: -5000, B: 4000, C: 1000 };
    const totals = pendingTotals([{ fromMemberId: "A", toMemberId: "B", amountCents: 4000 }]);
    const projected = Object.entries(balances).map(([memberId, balanceCents]) => ({ memberId, balanceCents: projectedBalance(balanceCents, totals.get(memberId)) }));
    expect(projected).toEqual([{ memberId: "A", balanceCents: -1000 }, { memberId: "B", balanceCents: 0 }, { memberId: "C", balanceCents: 1000 }]);
    expect(paymentPlan(projected)).toEqual([{ fromMemberId: "A", toMemberId: "C", amountCents: 1000 }]);
  });

  it("RF-GAS-37 CA1: un pago pendiente mayor que la deuda da la vuelta al plan (se puede pagar de más)", () => {
    const totals = pendingTotals([{ fromMemberId: "A", toMemberId: "B", amountCents: 7000 }]);
    const projected = [{ memberId: "A", balanceCents: projectedBalance(-5000, totals.get("A")) }, { memberId: "B", balanceCents: projectedBalance(5000, totals.get("B")) }];
    expect(paymentPlan(projected)).toEqual([{ fromMemberId: "B", toMemberId: "A", amountCents: 2000 }]);
  });
});

describe("RF-GAS-34, RF-GAS-35, RF-GAS-36: el libro cuadra tras cualquier secuencia de operaciones", () => {
  interface SimExpense {
    id: number;
    amountCents: number;
    paidByMemberId: string;
    splits: Array<{ memberId: string; amountCents: number }>;
  }
  interface SimSettlement {
    id: number;
    fromMemberId: string;
    toMemberId: string;
    amountCents: number;
    status: SettlementStatus;
  }

  /**
   * Simula el libro como lo lleva el servidor: un asiento por gasto (se sustituye al editar y
   * desaparece al borrar), uno al confirmar un pago y otro, inverso, al anularlo.
   */
  function simulate(seed: number, size: number, steps: number) {
    const next = generator(seed);
    const members = Array.from({ length: size }, (_, index) => `m${index}`);
    const expenses = new Map<number, SimExpense>();
    const settlements: SimSettlement[] = [];
    /** Asientos por clave de deduplicación. */
    const ledger = new Map<string, LedgerEntry[]>();
    let ids = 0;

    const randomExpense = (id: number): SimExpense => {
      const amountCents = 1 + next(500_000);
      const participants = members.filter(() => next(3) > 0);
      const chosen = participants.length > 0 ? participants : [members[next(size)] as string];
      const strategy = (["EQUAL", "SHARES", "EXCLUSIVE"] as const)[next(3)] as "EQUAL" | "SHARES" | "EXCLUSIVE";
      const split = strategy === "EXCLUSIVE" ? { strategy, participants: [{ memberId: chosen[0] as string }] } : { strategy, participants: chosen.map((memberId) => ({ memberId, value: 1 + next(5) })) };
      return { id, amountCents, paidByMemberId: members[next(size)] as string, splits: computeSplit(amountCents, split, members) };
    };
    const publishExpense = (expense: SimExpense) => {
      const entries = expenseLedgerEntries(expense);
      if (entries.length === 0) ledger.delete(`expense:${expense.id}`);
      else ledger.set(`expense:${expense.id}`, entries);
    };
    const move = (settlement: SimSettlement, to: SettlementStatus) => {
      if (!canTransition(settlement.status, to)) return;
      settlement.status = to;
      if (to === "CONFIRMED") ledger.set(settlementDedupeKey(String(settlement.id), "confirm"), settlementLedgerEntries(settlement, "confirm"));
      if (to === "VOIDED") ledger.set(settlementDedupeKey(String(settlement.id), "void"), settlementLedgerEntries(settlement, "void"));
    };

    const check = (step: number) => {
      const entries = [...ledger.values()].flat();
      for (const [key, own] of ledger) expect(sum(own.map((entry) => entry.amountCents)), `${key} en el paso ${step}`).toBe(0);
      const balances = balancesFromEntries(entries);
      // Σ saldos = 0.
      expect(sum([...balances.values()]), `paso ${step}`).toBe(0);
      // Libro = fórmula directa (Σ pagado − Σ partes ± liquidaciones confirmadas).
      const direct = directBalances([...expenses.values()], settlements.filter((settlement) => affectsBalance(settlement.status)));
      for (const memberId of members) expect(balances.get(memberId) ?? 0, `${memberId} en el paso ${step}`).toBe(direct.get(memberId) ?? 0);
      // El plan sobre los saldos proyectados es válido y los deja a cero.
      const totals = pendingTotals(settlements.filter((settlement) => settlement.status === "PENDING"));
      const projected = members.map((memberId) => ({ memberId, balanceCents: projectedBalance(balances.get(memberId) ?? 0, totals.get(memberId)) }));
      expect(sum(projected.map((row) => row.balanceCents)), `proyectados en el paso ${step}`).toBe(0);
      const plan = paymentPlan(projected);
      expect(plan.length).toBeLessThanOrEqual(Math.max(0, projected.filter((row) => row.balanceCents !== 0).length - 1));
      const after = new Map(projected.map((row) => [row.memberId, row.balanceCents]));
      for (const payment of plan) {
        after.set(payment.fromMemberId, (after.get(payment.fromMemberId) ?? 0) + payment.amountCents);
        after.set(payment.toMemberId, (after.get(payment.toMemberId) ?? 0) - payment.amountCents);
      }
      expect([...after.values()].every((value) => value === 0), `plan en el paso ${step}`).toBe(true);
      return { balances: members.map((memberId) => balances.get(memberId) ?? 0), plan };
    };

    const trace: unknown[] = [];
    for (let step = 0; step < steps; step += 1) {
      const action = next(10);
      const existing = [...expenses.values()];
      if (action <= 2 || existing.length === 0) {
        const expense = randomExpense((ids += 1));
        expenses.set(expense.id, expense);
        publishExpense(expense);
      } else if (action === 3) {
        const target = existing[next(existing.length)] as SimExpense;
        const edited = randomExpense(target.id);
        expenses.set(target.id, edited);
        publishExpense(edited);
      } else if (action === 4) {
        const target = existing[next(existing.length)] as SimExpense;
        expenses.delete(target.id);
        ledger.delete(`expense:${target.id}`);
      } else if (action <= 6 && size > 1) {
        const from = next(size);
        const to = (from + 1 + next(size - 1)) % size;
        const settlement: SimSettlement = { id: (ids += 1), fromMemberId: members[from] as string, toMemberId: members[to] as string, amountCents: 1 + next(300_000), status: "PENDING" };
        settlements.push(settlement);
        // Uno de cada tres nace confirmado («Me han pagado»).
        if (next(3) === 0) move(settlement, "CONFIRMED");
      } else if (settlements.length > 0) {
        const target = settlements[next(settlements.length)] as SimSettlement;
        move(target, (["CONFIRMED", "REJECTED", "CANCELLED", "VOIDED", "VOIDED"] as const)[next(5)] as SettlementStatus);
      }
      trace.push(check(step));
    }
    return trace;
  }

  it("propiedad: con secuencias aleatorias de altas, ediciones, borrados, pagos, confirmaciones, rechazos, cancelaciones y anulaciones, cada asiento suma cero, Σ saldos = 0, el libro coincide con la fórmula directa y el plan deja los saldos proyectados a cero", () => {
    for (let size = 1; size <= 7; size += 1) {
      for (let seed = 1; seed <= 6; seed += 1) simulate(seed * 100 + size, size, 250);
    }
    // Plazo propio: son 42 simulaciones de 250 pasos (1,5 s a solas) y, con la máquina del CI
    // cargada, pasó de los 5 s por defecto. Las semillas son fijas: tarde lo que tarde, el resultado es el mismo.
  }, 30_000);

  it("es determinista: la misma semilla da los mismos saldos y el mismo plan en cada paso", () => {
    expect(simulate(4242, 5, 120)).toEqual(simulate(4242, 5, 120));
  });

  it("RF-GAS-40 CA1: confirmar y anular cada pago deja los saldos como si no hubiera habido pagos", () => {
    const next = generator(40);
    const members = ["a", "b", "c", "d"];
    const entries: LedgerEntry[] = [];
    for (let index = 0; index < 200; index += 1) {
      const from = next(4);
      const settlement = { fromMemberId: members[from] as string, toMemberId: members[(from + 1 + next(3)) % 4] as string, amountCents: 1 + next(99_999) };
      entries.push(...settlementLedgerEntries(settlement, "confirm"), ...settlementLedgerEntries(settlement, "void"));
    }
    expect([...balancesFromEntries(entries).values()].every((value) => value === 0)).toBe(true);
  });
});
