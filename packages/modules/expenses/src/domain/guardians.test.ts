import { describe, expect, it } from "vitest";
import { balancesForPlan, chargesFor, debtTransfers, effectiveGuardians, guardiansForEdit, guardianTransferEntries, returnedTransfers } from "./guardians";
import { balancesFromEntries, directBalances, expenseLedgerEntries, LedgerError, paymentPlan } from "./ledger";

const member = (id: string, hasAccount: boolean, active = true) => ({ id, hasAccount, active });
const sorted = (entries: ReadonlyArray<{ memberId: string; amountCents: number }>) => Object.fromEntries(entries.map((entry) => [entry.memberId, entry.amountCents]));

describe("tutores económicos", () => {
  it("RF-GAS-19 CA1: niño con tutores A y B y parte de 1000 → A y B reciben −500 cada uno y el niño, nada", () => {
    const splits = [{ memberId: "nino", amountCents: 1000 }];
    const charges = chargesFor(splits, new Map([["nino", ["A", "B"]]]));
    expect(sorted(expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "C", splits, charges }))).toEqual({ C: 1000, A: -500, B: -500 });
  });

  it("RF-GAS-19 CA1: el céntimo suelto va siempre al primero en orden canónico, y la suma es exacta", () => {
    expect(chargesFor([{ memberId: "n", amountCents: 1001 }], new Map([["n", ["A", "B"]]])).map((charge) => charge.amountCents)).toEqual([501, 500]);
    expect(chargesFor([{ memberId: "n", amountCents: 1 }], new Map([["n", ["A", "B"]]])).map((charge) => charge.amountCents)).toEqual([1, 0]);
    expect(chargesFor([{ memberId: "n", amountCents: 0 }], new Map([["n", ["A", "B"]]])).map((charge) => charge.amountCents)).toEqual([0, 0]);
  });

  it("RF-GAS-19 CA1: si paga el único tutor, no hay asiento; si paga el niño, lo que puso sigue siendo suyo", () => {
    const splits = [{ memberId: "n", amountCents: 1000 }];
    const charges = chargesFor(splits, new Map([["n", ["A"]]]));
    expect(expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "A", splits, charges })).toEqual([]);
    expect(sorted(expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "n", splits, charges }))).toEqual({ n: 1000, A: -1000 });
  });

  it("RF-GAS-19: unos cargos que no suman la parte, repetidos, de un extraño o de uno mismo se rechazan", () => {
    const expense = { amountCents: 1000, paidByMemberId: "A", splits: [{ memberId: "n", amountCents: 1000 }] };
    const charge = (dependentMemberId: string, guardianMemberId: string, amountCents: number) => ({ dependentMemberId, guardianMemberId, amountCents });
    for (const charges of [[charge("n", "B", 999)], [charge("n", "B", 500), charge("n", "B", 500)], [charge("x", "B", 1000)], [charge("n", "n", 1000)], [charge("n", "B", 1001), charge("n", "C", -1)]]) {
      expect(() => expenseLedgerEntries({ ...expense, charges })).toThrow(LedgerError);
    }
  });

  it("RF-GAS-19: solo cuentan los tutores activos con cuenta de un miembro activo sin cuenta", () => {
    const rows = [
      { dependentMemberId: "n", guardianMemberId: "B" },
      { dependentMemberId: "n", guardianMemberId: "A" },
      { dependentMemberId: "n", guardianMemberId: "ido" },
      { dependentMemberId: "crecido", guardianMemberId: "A" },
      { dependentMemberId: "solo", guardianMemberId: "ido" },
    ];
    const members = [member("A", true), member("B", true), member("ido", true, false), member("n", false), member("crecido", true), member("solo", false)];
    expect([...effectiveGuardians(members, rows)]).toEqual([["n", ["A", "B"]]]);
  });

  it("RF-GAS-19 CA3: al editar, quien ya participaba conserva sus tutores de entonces (o ninguno) y quien entra usa los de ahora", () => {
    const stored = {
      parts: [{ memberId: "n" }, { memberId: "sin" }],
      charges: [{ dependentMemberId: "n", guardianMemberId: "ido", amountCents: 0 }, { dependentMemberId: "n", guardianMemberId: "A", amountCents: 0 }],
    };
    const current = new Map([["n", ["B"]], ["sin", ["B"]], ["nuevo", ["B"]]]);
    expect(Object.fromEntries(guardiansForEdit(stored, current, ["A", "B", "ido", "n", "sin", "nuevo"]))).toEqual({ n: ["A", "ido"], nuevo: ["B"] });
  });

  it("RF-GAS-19 CA3: quien tuvo tutores en un gasto y hoy es tutor de otro responde solo de lo del otro", () => {
    const splits = [{ memberId: "X", amountCents: 400 }, { memberId: "Y", amountCents: 600 }];
    const charges = [{ dependentMemberId: "Y", guardianMemberId: "X", amountCents: 600 }, { dependentMemberId: "X", guardianMemberId: "A", amountCents: 400 }];
    expect(sorted(expenseLedgerEntries({ amountCents: 1000, paidByMemberId: "P", splits, charges }))).toEqual({ P: 1000, X: -600, A: -400 });
  });

  it("RF-GAS-19 CA2: la deuda anterior de un miembro con tutores sale en el plan a nombre de ellos; lo que le deben, no", () => {
    const guardians = new Map([["n", ["A", "B"]]]);
    const plan = paymentPlan(balancesForPlan([{ memberId: "A", balanceCents: 0 }, { memberId: "B", balanceCents: 0 }, { memberId: "C", balanceCents: 1001 }, { memberId: "n", balanceCents: -1001 }], guardians));
    expect(plan).toEqual([{ fromMemberId: "A", toMemberId: "C", amountCents: 501 }, { fromMemberId: "B", toMemberId: "C", amountCents: 500 }]);
    const credit = [{ memberId: "A", balanceCents: -300 }, { memberId: "B", balanceCents: 0 }, { memberId: "n", balanceCents: 300 }];
    expect(balancesForPlan(credit, guardians)).toEqual(credit);
  });

  it("RF-GAS-19 CA4: los tutores asumen lo que el miembro debe, menos lo que ya ha declarado pagar; un saldo a favor no se toca", () => {
    const debt = (balanceCents: number, pendingOutCents = 0) => debtTransfers({ memberId: "n", balanceCents, pendingOutCents }, ["A", "B"]).map((item) => item.amountCents);
    expect(debt(-1001)).toEqual([501, 500]);
    expect(debt(-1000, 400)).toEqual([300, 300]);
    expect(debt(-1)).toEqual([1]);
    expect(debt(-1000, 1000)).toEqual([]);
    expect(debt(700)).toEqual([]);
    expect(guardianTransferEntries({ dependentMemberId: "n", guardianMemberId: "A", amountCents: 501 })).toEqual([{ memberId: "n", amountCents: 501 }, { memberId: "A", amountCents: -501 }]);
  });

  it("RF-GAS-19 CA4: al corregir un gasto anterior se devuelve lo asumido de más, sin pasar de lo asumido ni de lo que le queda a favor", () => {
    const assumed = [{ guardianMemberId: "A", amountCents: 501 }, { guardianMemberId: "B", amountCents: 500 }];
    const back = (balanceCents: number, released: number) => returnedTransfers({ memberId: "n", balanceCents }, released, assumed).map((item) => item.amountCents);
    expect(back(1001, 1001)).toEqual([-501, -500]);
    expect(back(400, 400)).toEqual([-200, -200]);
    expect(back(0, 400)).toEqual([]);
    expect(back(5000, 5000)).toEqual([-501, -500]);
    expect(back(600, 0)).toEqual([]);
  });

  it("RF-GAS-19 y RF-GAS-34 CA5: con tutores al azar, el libro coincide con la fórmula directa, suma cero y ningún tutelado sale como deudor", () => {
    let seed = 20261223;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return seed % max;
    };
    const adults = ["A", "B", "C"];
    const kids = ["n1", "n2"];
    const people = [...adults, ...kids];
    for (let round = 0; round < 300; round += 1) {
      let guardians = new Map<string, string[]>();
      const expenses = [];
      for (let index = 0; index < 8; index += 1) {
        if (random(3) === 0) guardians = new Map(kids.flatMap((kid) => { const own = adults.filter(() => random(2) === 0); return own.length ? [[kid, own] as const] : []; }));
        const splits = people.map((memberId) => ({ memberId, amountCents: random(500) }));
        const amountCents = splits.reduce((sum, split) => sum + split.amountCents, 0);
        if (amountCents === 0) continue;
        expenses.push({ amountCents, paidByMemberId: people[random(people.length)] as string, splits, charges: chargesFor(splits, guardians) });
      }
      const ledger = balancesFromEntries(expenses.flatMap((expense) => expenseLedgerEntries(expense)));
      const direct = directBalances(expenses);
      const rows = people.map((memberId) => ({ memberId, balanceCents: ledger.get(memberId) ?? 0 }));
      for (const row of rows) expect(row.balanceCents).toBe(direct.get(row.memberId) ?? 0);
      expect(rows.reduce((sum, row) => sum + row.balanceCents, 0)).toBe(0);
      const plan = paymentPlan(balancesForPlan(rows, guardians));
      expect(plan.some((payment) => guardians.has(payment.fromMemberId))).toBe(false);
    }
  });
});
