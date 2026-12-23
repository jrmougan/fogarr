import { describe, expect, it } from "vitest";
import { balancesForPlan, chargesFor, costOf, debtByExpense, effectiveGuardians, guardiansForEdit, guardianTransferEntries, openDebt, outstandingDebt, transfersForChange, type StoredTransfer } from "./guardians";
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

  it("RF-GAS-19 CA4: al nombrar tutores se asume lo que debe, menos lo que ya ha declarado pagar, y se sabe de qué gastos viene", () => {
    expect(outstandingDebt({ balanceCents: -1000, pendingOutCents: 400 })).toBe(600);
    expect(outstandingDebt({ balanceCents: 700, pendingOutCents: 0 })).toBe(0);
    expect(debtByExpense(1500, [{ expenseId: "nuevo", amountCents: 1000 }, { expenseId: "viejo", amountCents: 1000 }])).toEqual([{ expenseId: "nuevo", amountCents: 1000 }, { expenseId: "viejo", amountCents: 500 }]);
    expect(debtByExpense(300, [{ expenseId: "e", amountCents: 100 }])).toEqual([{ expenseId: "e", amountCents: 100 }, { expenseId: null, amountCents: 200 }]);
    expect(openDebt("n", 1001, ["A", "B"]).map((item) => item.amountCents)).toEqual([501, 500]);
    expect(guardianTransferEntries({ dependentMemberId: "n", guardianMemberId: "A", amountCents: 501 })).toEqual([{ memberId: "n", amountCents: 501 }, { memberId: "A", amountCents: -501 }]);
  });

  /** Un hogar mínimo: lo que cada causa aporta al saldo del menor y sus traspasos. */
  function scenario() {
    const causes = new Map<string, { cents: number }>();
    const rows: StoredTransfer[] = [];
    let debts = 0;
    const own = () => [...causes.values()].reduce((sum, cause) => sum + cause.cents, 0) + rows.reduce((sum, row) => sum + row.amountCents, 0);
    const owes = () => {
      const result: Record<string, number> = {};
      for (const row of rows) result[row.guardianMemberId] = (result[row.guardianMemberId] ?? 0) + row.amountCents;
      return Object.fromEntries(Object.entries(result).filter(([, cents]) => cents !== 0).sort());
    };
    /** `paid` − `share` es lo que la causa aporta al menor. */
    const set = (cause: string, paid: number, share: number, guardianIds: string[], pendingOutCents = 0) => {
      causes.set(cause, { cents: paid - share });
      const { adjusted, opened } = transfersForChange({ dependentMemberId: "n", guardianIds, stored: rows, contributions: new Map([...causes].map(([id, item]) => [id, item.cents])), obligationsCents: [...causes.values()].reduce((sum, item) => sum + costOf(item.cents), 0), balanceCents: own(), pendingOutCents });
      for (const row of adjusted) rows.push({ ...(rows.find((item) => item.debtId === row.debtId) as StoredTransfer), opens: false, guardianMemberId: row.guardianMemberId, amountCents: row.amountCents });
      if (opened.length > 0) debts += 1;
      for (const row of opened) rows.push({ cause, contributionCents: paid - share, debtId: `d${debts}`, opens: true, guardianMemberId: row.guardianMemberId, amountCents: row.amountCents });
    };
    return { set, own, owes };
  }

  it("RF-GAS-19 CA4: corregir quién pagó o el importe y volver atrás deja a todos como estaban", () => {
    const home = scenario();
    home.set("X", 0, 600, []);
    home.set("Y", 600, 0, []);
    home.set("Y", 0, 0, ["Ana"]);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600 }]);
    home.set("Y", 600, 0, ["Ana"]);
    expect([home.own(), home.owes()]).toEqual([0, {}]);
  });

  it("RF-GAS-19 CA4: se devuelve a quien asumió ESE gasto, y una errata corregida no cambia de tutor lo asumido", () => {
    const home = scenario();
    home.set("E1", 0, 1000, ["Ana"]);
    home.set("E2", 0, 1000, ["Carlos"]);
    home.set("E2", 0, 0, ["Carlos"]);
    expect(home.owes()).toEqual({ Ana: 1000 });
    home.set("E1", 0, 10_000, ["Carlos"]);
    expect(home.owes()).toEqual({ Ana: 1000, Carlos: 9000 });
    home.set("E1", 0, 1000, ["Carlos"]);
    home.set("E1", 0, 600, ["Carlos"]);
    home.set("E1", 0, 1000, []);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: el saldo a favor del menor es suyo: ni paga una deuda asumida ni, al perderlo, crea otra", () => {
    const home = scenario();
    home.set("E1", 0, 1000, ["Ana"]);
    home.set("Z", 600, 0, ["Ana"]);
    expect([home.own(), home.owes()]).toEqual([600, { Ana: 1000 }]);
    home.set("E1", 0, 600, ["Ana"]);
    home.set("E1", 0, 1000, ["Ana"]);
    expect([home.own(), home.owes()]).toEqual([600, { Ana: 1000 }]);
    home.set("Z", 0, 0, ["Ana"]);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: una errata en un gasto que cubría el saldo del menor, o de cuando ya no tiene tutores, no le cuesta nada a nadie", () => {
    const covered = scenario();
    covered.set("Z", 5000, 0, []);
    covered.set("E", 0, 753, []);
    covered.set("E", 0, 146, ["Ana"]);
    covered.set("E", 0, 753, ["Ana"]);
    expect([covered.own(), covered.owes()]).toEqual([4247, {}]);
    const orphan = scenario();
    orphan.set("E", 0, 1000, ["Ana"]);
    orphan.set("E", 0, 3000, []);
    orphan.set("E", 0, 1000, []);
    expect([orphan.own(), orphan.owes()]).toEqual([0, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: dos deudas asumidas por el mismo gasto no devuelven dos veces la misma rebaja", () => {
    const home = scenario();
    home.set("E", 0, 1000, ["Ana"], 400);
    expect([home.own(), home.owes()]).toEqual([-400, { Ana: 600 }]);
    home.set("E", 0, 1000, ["Bea"]);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600, Bea: 400 }]);
    home.set("E", 0, 800, ["Bea"]);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600, Bea: 200 }]);
    home.set("E", 0, 300, ["Bea"]);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 300 }]);
    home.set("E", 0, 1000, ["Bea"]);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600, Bea: 400 }]);
  });

  it("RF-GAS-19 CA4: al azar, un cambio y su contrario dejan los mismos saldos, el menor nunca debe y nadie asume en negativo", () => {
    let seed = 77;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % max;
    };
    for (let round = 0; round < 400; round += 1) {
      const home = scenario();
      const state = new Map<string, [number, number]>();
      const sets = [["Ana"], ["Ana", "Bea", "Carlos"], ["Carlos"]];
      for (let step = 0; step < 12; step += 1) {
        const guardians = sets[random(3)] as string[];
        const cause = `c${random(4)}`;
        const [paid, share] = state.get(cause) ?? [0, 0];
        const next: [number, number] = random(2) ? [paid, random(2000)] : [random(3) ? 0 : random(2000), share];
        // Un pago declarado y luego rechazado abre otra deuda por la misma causa.
        if (random(3) === 0) {
          home.set(cause, paid, share + 300, guardians, random(300));
          home.set(cause, paid, share + 300, guardians);
          home.set(cause, paid, share, guardians);
        }
        const before = [home.own(), home.owes()];
        home.set(cause, ...next, guardians);
        expect(home.own()).toBeGreaterThanOrEqual(0);
        home.set(cause, paid, share, guardians);
        expect([home.own(), home.owes()]).toEqual(before);
        home.set(cause, ...next, sets[random(3)] as string[]);
        state.set(cause, next);
        for (const cents of Object.values(home.owes())) expect(cents).toBeGreaterThanOrEqual(0);
      }
      for (const cause of state.keys()) home.set(cause, 0, 0, ["Ana"]);
      expect([home.own(), home.owes()]).toEqual([0, {}]);
    }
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
