import { describe, expect, it } from "vitest";
import vectors from "./__vectors__/payment-plan.json";
import { balancesFromEntries, directBalances, expenseDedupeKey, expenseLedgerEntries, LedgerError, ledgerContributionChange, paymentPlan } from "./ledger";
import { pendingTotals, projectedBalance } from "./settlements";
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

describe("RF-GAS-34 CA6: rastro del cambio de saldo al editar o borrar un gasto", () => {
  const split = (parts: Record<string, number>) => Object.entries(parts).map(([memberId, amountCents]) => ({ memberId, amountCents }));

  it("RF-GAS-34 CA6: con la misma estrategia, cambiar las partes anota la aportación de antes y de después de cada miembro afectado (delta = to − from)", () => {
    const before = { amountCents: 1000, paidByMemberId: "a", splits: split({ a: 500, b: 500 }) };
    const after = { amountCents: 1000, paidByMemberId: "a", splits: split({ a: 300, b: 700 }) };
    expect(ledgerContributionChange(before, after)).toEqual({ from: { a: 500, b: -500 }, to: { a: 700, b: -700 } });
  });

  it("RF-GAS-34 CA6: quien entra o sale del reparto cuenta con 0, y quien no cambia no aparece", () => {
    const before = { amountCents: 900, paidByMemberId: "a", splits: split({ a: 300, b: 300, c: 300 }) };
    const after = { amountCents: 900, paidByMemberId: "a", splits: split({ a: 300, b: 300, d: 300 }) };
    expect(ledgerContributionChange(before, after)).toEqual({ from: { c: -300, d: 0 }, to: { c: 0, d: -300 } });
  });

  it("RF-GAS-34 CA6: un borrado lleva a 0 la aportación de cada miembro; sin cambio de saldo, null", () => {
    const expense = { amountCents: 1000, paidByMemberId: "a", splits: split({ b: 1000 }) };
    expect(ledgerContributionChange(expense, null)).toEqual({ from: { a: 1000, b: -1000 }, to: { a: 0, b: 0 } });
    expect(ledgerContributionChange(expense, { ...expense })).toBeNull();
    // Lo devuelto a un tutor en la misma edición (RF-GAS-19 CA4): «b» queda como estaba y no aparece.
    expect(ledgerContributionChange(expense, null, [{ memberId: "b", amountCents: -1000 }, { memberId: "g", amountCents: 1000 }])).toEqual({ from: { a: 1000, g: 0 }, to: { a: 0, g: 1000 } });
    // Un gasto personal (sin entradas) no deja rastro ni al borrarlo.
    expect(ledgerContributionChange({ amountCents: 500, paidByMemberId: "a", splits: split({ a: 500 }) }, null)).toBeNull();
  });

  it("RF-GAS-34 CA6 (propiedad): aplicar el delta a los saldos de antes da los saldos de después", () => {
    const next = generator(346);
    const order = ["m0", "m1", "m2", "m3"];
    const random = () => {
      const amountCents = 1 + next(50_000);
      const participants = order.filter(() => next(2) > 0);
      const chosen = participants.length > 0 ? participants : ["m0"];
      return { amountCents, paidByMemberId: order[next(4)] as string, splits: computeSplit(amountCents, { strategy: "SHARES", participants: chosen.map((memberId) => ({ memberId, value: 1 + next(4) })) }, order) };
    };
    for (let round = 0; round < 200; round += 1) {
      const before = random();
      const after = random();
      const change = ledgerContributionChange(before, after);
      const balances = balancesFromEntries(expenseLedgerEntries(before));
      for (const memberId of Object.keys(change?.to ?? {})) balances.set(memberId, (balances.get(memberId) ?? 0) + (change?.to[memberId] ?? 0) - (change?.from[memberId] ?? 0));
      const expected = balancesFromEntries(expenseLedgerEntries(after));
      for (const memberId of order) expect(balances.get(memberId) ?? 0, memberId).toBe(expected.get(memberId) ?? 0);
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
    // Plazo propio: son 1650 planes de pago (0,2 s a solas y hasta 1,1 s en el CI).
  }, 30_000);
});

describe("RF-GAS-36, RF-GAS-35 CA4 (propiedades): el plan sobre saldos proyectados no repite lo pendiente", () => {
  type Payment = { fromMemberId: string; toMemberId: string; amountCents: number };
  const projected = (balances: ReadonlyArray<{ memberId: string; balanceCents: number }>, pending: readonly Payment[]) => {
    const totals = pendingTotals(pending);
    return balances.map((balance) => ({ memberId: balance.memberId, balanceCents: projectedBalance(balance.balanceCents, totals.get(balance.memberId)) }));
  };
  /** Aplica pagos a los saldos: quien paga sube hacia cero y quien cobra baja hacia cero. */
  const settle = (balances: ReadonlyArray<{ memberId: string; balanceCents: number }>, payments: readonly Payment[]) => {
    const after = new Map(balances.map((balance) => [balance.memberId, balance.balanceCents]));
    for (const payment of payments) {
      after.set(payment.fromMemberId, (after.get(payment.fromMemberId) ?? 0) + payment.amountCents);
      after.set(payment.toMemberId, (after.get(payment.toMemberId) ?? 0) - payment.amountCents);
    }
    return after;
  };
  const randomBalances = (next: (max: number) => number, size: number) => {
    const balances = Array.from({ length: size - 1 }, (_, index) => ({ memberId: `m${index}`, balanceCents: next(4) === 0 ? 0 : next(20_001) - 10_000 }));
    balances.push({ memberId: `m${size - 1}`, balanceCents: -sum(balances.map((balance) => balance.balanceCents)) });
    return balances;
  };

  it("entre dos: con el pago pendiente por toda la deuda el plan queda vacío; con uno parcial, solo sugiere lo que falta", () => {
    const balances = [{ memberId: "ana", balanceCents: 1500 }, { memberId: "nico", balanceCents: -1500 }];
    expect(paymentPlan(projected(balances, [{ fromMemberId: "nico", toMemberId: "ana", amountCents: 1500 }]))).toEqual([]);
    expect(paymentPlan(projected(balances, [{ fromMemberId: "nico", toMemberId: "ana", amountCents: 500 }]))).toEqual([{ fromMemberId: "nico", toMemberId: "ana", amountCents: 1000 }]);
  });

  it("si todo el plan está pendiente de confirmar, el plan nuevo está vacío", () => {
    const next = generator(3601);
    for (let size = 2; size <= 10; size += 1) {
      for (let round = 0; round < 100; round += 1) {
        const balances = randomBalances(next, size);
        expect(paymentPlan(projected(balances, paymentPlan(balances)))).toEqual([]);
      }
    }
  });

  it("con pagos pendientes cualesquiera: lo pendiente más el plan nuevo deja todos los saldos a cero, y quien ya tiene su deuda cubierta por lo pendiente no aparece en el plan", () => {
    const next = generator(3602);
    for (let size = 2; size <= 10; size += 1) {
      for (let round = 0; round < 150; round += 1) {
        const balances = randomBalances(next, size);
        // Pagos pendientes: parte del plan original y algún pago de más o entre otro par.
        const pending: Payment[] = paymentPlan(balances).filter(() => next(2) === 0);
        if (size > 2 && next(3) === 0) {
          const from = next(size);
          const to = (from + 1 + next(size - 1)) % size;
          pending.push({ fromMemberId: `m${from}`, toMemberId: `m${to}`, amountCents: 1 + next(5_000) });
        }
        const view = projected(balances, pending);
        const plan = paymentPlan(view);
        expect([...settle(balances, [...pending, ...plan]).values()].every((value) => value === 0)).toBe(true);
        const covered = new Set(view.filter((balance) => balance.balanceCents === 0).map((balance) => balance.memberId));
        for (const payment of plan) {
          expect(covered.has(payment.fromMemberId)).toBe(false);
          expect(covered.has(payment.toMemberId)).toBe(false);
        }
      }
    }
  });

  it("con solo parte del plan pendiente, el plan nuevo NO es necesariamente «el resto del anterior»: se recalcula entero y puede sugerir otro pago, por lo que aún se debe, entre un par que ya tiene uno pendiente", () => {
    // Caso hallado con datos generados: m0 tiene pendiente 22,42 € a m7 y aún debe 29,24 €; el
    // voraz, sobre los saldos proyectados, le hace pagar 19,50 € a m2 y 9,74 € a m7.
    const balances = [
      { memberId: "m0", balanceCents: -5166 },
      { memberId: "m1", balanceCents: -6701 },
      { memberId: "m2", balanceCents: 9625 },
      { memberId: "m3", balanceCents: -379 },
      { memberId: "m4", balanceCents: -7393 },
      { memberId: "m5", balanceCents: -7675 },
      { memberId: "m6", balanceCents: -6344 },
      { memberId: "m7", balanceCents: 24033 },
    ];
    const pending = [
      { fromMemberId: "m4", toMemberId: "m7", amountCents: 7393 },
      { fromMemberId: "m6", toMemberId: "m7", amountCents: 6344 },
      { fromMemberId: "m0", toMemberId: "m7", amountCents: 2242 },
    ];
    expect(paymentPlan(balances)).toContainEqual({ fromMemberId: "m0", toMemberId: "m2", amountCents: 2924 });
    const plan = paymentPlan(projected(balances, pending));
    expect(plan).toEqual([
      { fromMemberId: "m5", toMemberId: "m2", amountCents: 7675 },
      { fromMemberId: "m1", toMemberId: "m7", amountCents: 6701 },
      { fromMemberId: "m0", toMemberId: "m2", amountCents: 1950 },
      { fromMemberId: "m0", toMemberId: "m7", amountCents: 974 },
      { fromMemberId: "m3", toMemberId: "m7", amountCents: 379 },
    ]);
    // Ningún pago pendiente se repite tal cual, y el total sigue cuadrando.
    for (const payment of pending) expect(plan).not.toContainEqual(payment);
    expect([...settle(balances, [...pending, ...plan]).values()].every((value) => value === 0)).toBe(true);
  });
});
