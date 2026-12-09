import { describe, expect, it } from "vitest";
import vectors from "./__vectors__/payment-plan.json";
import { balancesFromEntries, directBalances, expenseDedupeKey, expenseLedgerEntries, LedgerError, paymentPlan } from "./ledger";
import { computeSplit, type SplitInput } from "./splits";

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function generator(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % max;
  };
}

describe("RF-GAS-34: asiento de un gasto", () => {
  it("entrada de cada persona = (importe si pagó) − (su parte): paga m1 1000 con partes 400/600 → m1 +600, m2 −600", () => {
    const entries = expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "m1", splits: [{ memberId: "m1", amountCents: 400 }, { memberId: "m2", amountCents: 600 }] });
    expect(entries).toEqual([{ memberId: "m1", amountCents: 600 }, { memberId: "m2", amountCents: -600 }]);
  });

  it("RF-GAS-15: favor para alguien: paga A 1000 con beneficiario B → A +1000, B −1000", () => {
    expect(expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "A", splits: [{ memberId: "B", amountCents: 1000 }] })).toEqual([
      { memberId: "A", amountCents: 1000 },
      { memberId: "B", amountCents: -1000 },
    ]);
  });

  it("las personas del asiento son pagador ∪ titulares de partes, y las entradas a cero se omiten", () => {
    // Paga quien no participa; uno de los participantes tiene parte 0.
    const entries = expenseLedgerEntries({
      amountCents: 900,
      paidByMemberId: "p",
      splits: [{ memberId: "a", amountCents: 900 }, { memberId: "b", amountCents: 0 }],
    });
    expect(entries).toEqual([{ memberId: "p", amountCents: 900 }, { memberId: "a", amountCents: -900 }]);
  });

  it("RF-GAS-03: un gasto con una única parte por el total de quien paga no genera entradas", () => {
    expect(expenseLedgerEntries({ amountCents: 1250, paidByMemberId: "yo", splits: [{ memberId: "yo", amountCents: 1250 }] })).toEqual([]);
  });

  it("si las partes no suman el importe lanza, y también con partes repetidas o negativas", () => {
    expect(() => expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "a", splits: [{ memberId: "a", amountCents: 400 }, { memberId: "b", amountCents: 500 }] })).toThrow(LedgerError);
    expect(() => expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "a", splits: [{ memberId: "b", amountCents: 500 }, { memberId: "b", amountCents: 500 }] })).toThrow(LedgerError);
    expect(() => expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "a", splits: [{ memberId: "a", amountCents: 1100 }, { memberId: "b", amountCents: -100 }] })).toThrow(LedgerError);
  });

  it("la clave de deduplicación es expense:<id>", () => {
    expect(expenseDedupeKey("abc")).toBe("expense:abc");
  });

  it("propiedad: todo asiento suma cero y los saldos del libro coinciden con la fórmula directa Σ pagado − Σ partes", () => {
    const next = generator(34);
    for (let size = 1; size <= 8; size += 1) {
      const order = Array.from({ length: size }, (_, index) => `m${index}`);
      const expenses = Array.from({ length: 80 }, () => {
        const amountCents = 1 + next(250_000);
        const participants = order.filter(() => next(3) > 0);
        const chosen = participants.length > 0 ? participants : [order[next(size)] as string];
        const strategy = (["EQUAL", "SHARES", "EXCLUSIVE"] as const)[next(3)] as "EQUAL" | "SHARES" | "EXCLUSIVE";
        const split: SplitInput =
          strategy === "EXCLUSIVE"
            ? { strategy, participants: [{ memberId: chosen[0] as string }] }
            : { strategy, participants: chosen.map((memberId) => ({ memberId, value: 1 + next(5) })) };
        return { amountCents, paidByMemberId: order[next(size)] as string, splits: computeSplit(amountCents, split, order) };
      });
      const entries = expenses.flatMap((expense) => {
        const own = expenseLedgerEntries(expense);
        expect(sum(own.map((entry) => entry.amountCents))).toBe(0);
        return own;
      });
      const ledger = balancesFromEntries(entries);
      const direct = directBalances(expenses);
      for (const memberId of order) expect(ledger.get(memberId) ?? 0, memberId).toBe(direct.get(memberId) ?? 0);
      expect(sum([...ledger.values()])).toBe(0);
    }
  });
});

describe("RF-GAS-35: saldos por miembro", () => {
  it("el saldo es la suma de las entradas de cada miembro y el total del hogar es cero", () => {
    const balances = balancesFromEntries([
      { memberId: "a", amountCents: 600 },
      { memberId: "b", amountCents: -600 },
      { memberId: "b", amountCents: 250 },
      { memberId: "c", amountCents: -250 },
    ]);
    expect(Object.fromEntries(balances)).toEqual({ a: 600, b: -350, c: -250 });
    expect(sum([...balances.values()])).toBe(0);
  });
});

describe("RF-GAS-36: plan de pagos simplificado", () => {
  const toBalances = (record: Record<string, number>) => Object.entries(record).map(([memberId, balanceCents]) => ({ memberId, balanceCents }));

  for (const vector of vectors.cases) {
    it(`${vector.rf}: ${"name" in vector ? vector.name : "caso de la especificación"}`, () => {
      const plan = paymentPlan(toBalances(vector.balances as unknown as Record<string, number>));
      expect(plan.map((payment) => [payment.fromMemberId, payment.toMemberId, payment.amountCents])).toEqual(vector.expected);
    });
  }

  it("con el emparejamiento exacto previo nunca hay más pagos que con el voraz simple de killbill", () => {
    for (const vector of vectors.cases) {
      if ("killbill" in vector && vector.killbill) expect(vector.expected.length).toBeLessThanOrEqual(vector.killbill.length);
    }
  });

  it("exige que los saldos sumen cero", () => {
    expect(() => paymentPlan([{ memberId: "a", balanceCents: 10 }, { memberId: "b", balanceCents: -9 }])).toThrow(LedgerError);
  });

  it("propiedad: como máximo N − 1 pagos, deja todos los saldos a cero y es determinista", () => {
    const next = generator(36);
    for (let size = 2; size <= 12; size += 1) {
      for (let round = 0; round < 150; round += 1) {
        const balances = Array.from({ length: size - 1 }, (_, index) => ({ memberId: `m${index}`, balanceCents: next(4) === 0 ? 0 : next(20_001) - 10_000 }));
        balances.push({ memberId: `m${size - 1}`, balanceCents: -sum(balances.map((balance) => balance.balanceCents)) });
        const plan = paymentPlan(balances);
        const nonZero = balances.filter((balance) => balance.balanceCents !== 0).length;
        expect(plan.length).toBeLessThanOrEqual(Math.max(0, nonZero - 1));
        const after = new Map(balances.map((balance) => [balance.memberId, balance.balanceCents]));
        for (const payment of plan) {
          expect(payment.amountCents).toBeGreaterThan(0);
          expect(payment.fromMemberId).not.toBe(payment.toMemberId);
          // Paga quien debe: el deudor sube hacia cero y el acreedor baja hacia cero.
          after.set(payment.fromMemberId, (after.get(payment.fromMemberId) ?? 0) + payment.amountCents);
          after.set(payment.toMemberId, (after.get(payment.toMemberId) ?? 0) - payment.amountCents);
        }
        expect([...after.values()].every((value) => value === 0)).toBe(true);
        expect(paymentPlan(balances)).toEqual(plan);
      }
    }
  });
});
