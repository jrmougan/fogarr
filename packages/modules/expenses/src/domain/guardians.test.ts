import { describe, expect, it } from "vitest";
import { balancesForPlan, chargesFor, effectiveGuardians, guardiansForEdit, guardianTransferEntries, openDebt, outstandingDebt, transfersForChange, type StoredTransfer } from "./guardians";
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

  it("RF-GAS-19 CA4: lo que debe es su saldo menos lo que ya ha declarado pagar, y se asume a partes iguales", () => {
    expect(outstandingDebt({ balanceCents: -1000, pendingOutCents: 400 })).toBe(600);
    expect(outstandingDebt({ balanceCents: 700, pendingOutCents: 0 })).toBe(0);
    expect(openDebt("n", 1001, ["A", "B"]).map((item) => item.amountCents)).toEqual([501, 500]);
    expect(guardianTransferEntries({ dependentMemberId: "n", guardianMemberId: "A", amountCents: 501 })).toEqual([{ memberId: "n", amountCents: 501 }, { memberId: "A", amountCents: -501 }]);
  });

  /** Un hogar mínimo: lo que cada gasto y cada pago aportan al saldo del menor (el último, el más reciente) y sus traspasos. */
  function scenario() {
    const causes = new Map<string, number>();
    const payments = new Map<string, number>();
    const rows: StoredTransfer[] = [];
    let debts = 0;
    let guardians: string[] = [];
    let pendingOutCents = 0;
    const sum = (values: Iterable<number>) => [...values].reduce((result, value) => result + value, 0);
    const own = () => sum(causes.values()) + sum(payments.values()) + sum(rows.map((row) => row.amountCents));
    const owes = () => {
      const result: Record<string, number> = {};
      for (const row of rows) result[row.guardianMemberId] = (result[row.guardianMemberId] ?? 0) + row.amountCents;
      return Object.fromEntries(Object.entries(result).filter(([, cents]) => cents !== 0).sort());
    };
    const settle = (editedId: string | null = null, contributionsChanged = true) => {
      const { adjusted, opened } = transfersForChange({ dependentMemberId: "n", guardianIds: guardians, stored: rows, contributions: new Map([...causes].reverse()), contributionsChanged, editedId, balanceCents: own(), pendingOutCents });
      for (const { debtId, guardianMemberId, amountCents } of adjusted) rows.push({ ...(rows.find((row) => row.debtId === debtId) as StoredTransfer), opens: false, guardianMemberId, amountCents });
      for (const { transfers, ...origin } of opened) {
        debts += 1;
        for (const { guardianMemberId, amountCents } of transfers) rows.push({ ...origin, debtId: `d${debts}`, opens: true, guardianMemberId, amountCents });
      }
    };
    return {
      own,
      owes,
      /** Lo que él ha puesto: gastos que le dan saldo y pagos hechos. */
      credit: () => sum([...causes.values()].map((cents) => Math.max(0, cents))) + sum(payments.values()),
      name: (...ids: string[]) => {
        guardians = ids;
        settle(null, false);
      },
      declare: (cents: number) => {
        pendingOutCents = cents;
        settle(null, false);
      },
      /** Pone o cambia lo que un gasto le aporta; nulo, se borra. */
      set: (id: string, cents: number | null) => {
        if (cents === null) causes.delete(id);
        else causes.set(id, cents);
        settle(cents === null ? null : id);
      },
      /** Un pago que cobra (negativo) o su anulación (nulo): no se edita. */
      receive: (id: string, cents: number | null) => {
        if (cents === null) causes.delete(id);
        else causes.set(id, -cents);
        settle();
      },
      pay: (id: string, cents: number | null) => {
        if (cents === null) payments.delete(id);
        else payments.set(id, cents);
        settle();
      },
    };
  }

  it("RF-GAS-19 CA4: corregir quién pagó o el importe y volver atrás deja a todos como estaban", () => {
    const home = scenario();
    home.set("X", -600);
    home.set("Y", 600);
    home.name("Ana");
    home.set("Y", 0);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600 }]);
    home.set("Y", 600);
    expect([home.own(), home.owes()]).toEqual([0, {}]);
  });

  it("RF-GAS-19 CA4: se devuelve a quien asumió ESE gasto, y una errata corregida no cambia de tutor lo asumido", () => {
    const home = scenario();
    home.set("E1", -1000);
    home.name("Ana");
    home.name("Carlos");
    home.set("E2", -1000);
    expect(home.owes()).toEqual({ Ana: 1000, Carlos: 1000 });
    home.set("E2", null);
    expect(home.owes()).toEqual({ Ana: 1000 });
    home.set("E1", -10_000);
    expect(home.owes()).toEqual({ Ana: 1000, Carlos: 9000 });
    home.set("E1", -1000);
    home.set("E1", -600);
    home.name();
    home.set("E1", -1000);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: el saldo a favor del menor es suyo: ni paga una deuda asumida ni, al perderlo, crea otra", () => {
    const home = scenario();
    home.set("E1", -1000);
    home.name("Ana");
    home.set("Z", 600);
    expect([home.own(), home.owes()]).toEqual([600, { Ana: 1000 }]);
    home.set("E1", -600);
    home.set("E1", -1000);
    expect([home.own(), home.owes()]).toEqual([600, { Ana: 1000 }]);
    home.set("Z", null);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: una errata en un gasto que cubría el saldo del menor, o de cuando ya no tiene tutores, no le cuesta nada a nadie", () => {
    const covered = scenario();
    covered.set("Z", 5000);
    covered.set("E", -753);
    covered.name("Ana");
    covered.set("E", -146);
    covered.set("E", -753);
    expect([covered.own(), covered.owes()]).toEqual([4247, {}]);
    const orphan = scenario();
    orphan.set("E", -1000);
    orphan.name("Ana");
    orphan.name();
    orphan.set("E", -3000);
    orphan.set("E", -1000);
    expect([orphan.own(), orphan.owes()]).toEqual([0, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: dos deudas asumidas por el mismo gasto no devuelven dos veces la misma rebaja", () => {
    const home = scenario();
    home.set("E", -1000);
    home.declare(400);
    home.name("Ana");
    home.name("Bea");
    home.declare(0);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600, Bea: 400 }]);
    home.set("E", -800);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 400, Bea: 400 }]);
    home.set("E", -300);
    expect([home.own(), home.owes()]).toEqual([0, { Bea: 300 }]);
    home.set("E", -1000);
    expect([home.own(), home.owes()]).toEqual([0, { Ana: 600, Bea: 400 }]);
  });

  it("RF-GAS-19 CA4: una deuda devuelta no vuelve por un gasto posterior, y anular o borrar se la devuelve a quien asumió eso", () => {
    const gone = scenario();
    gone.set("E", -500);
    gone.set("Z", 500);
    gone.name("Ana");
    gone.set("Z", null);
    expect(gone.owes()).toEqual({ Ana: 500 });
    gone.set("E", null);
    gone.name();
    gone.set("F", -700);
    gone.set("F", -800);
    gone.set("F", -700);
    expect([gone.own(), gone.owes()]).toEqual([-700, {}]);

    const received = scenario();
    received.receive("P", 1000);
    received.name("Ana");
    received.name("Dani");
    received.set("E", -300);
    expect(received.owes()).toEqual({ Ana: 1000, Dani: 300 });
    received.receive("P", null);
    expect([received.own(), received.owes()]).toEqual([0, { Dani: 300 }]);

    const voided = scenario();
    voided.set("E1", -1000);
    voided.pay("P", 1000);
    voided.name("Ana");
    voided.pay("P", null);
    voided.name("Dani");
    voided.set("E2", -1000);
    voided.set("E1", null);
    expect([voided.own(), voided.owes()]).toEqual([0, { Dani: 1000 }]);
  });

  it("RF-GAS-19 CA4: tras corregir una errata, cambiar o quitar los tutores no mueve lo ya asumido, y deshacer otra edición tampoco", () => {
    const corrected = () => {
      const home = scenario();
      home.set("E1", -1000);
      home.set("E2", -1000);
      home.set("Z", 2000);
      home.name("Ana");
      home.set("Z", 0);
      home.set("Z", 1000);
      expect([home.own(), home.owes()]).toEqual([0, { Ana: 1000 }]);
      return home;
    };
    for (const next of [["Carlos"], []]) {
      const home = corrected();
      home.name(...next);
      expect([home.own(), home.owes()]).toEqual([0, { Ana: 1000 }]);
    }
    const home = corrected();
    home.set("Y", 1000);
    home.set("Y", 400);
    home.set("Y", 1000);
    expect([home.own(), home.owes()]).toEqual([1000, { Ana: 1000 }]);
  });

  it("RF-GAS-19 CA4: al azar, deshacer una edición deja los mismos saldos, el menor no debe ni se le debe más de lo que ha puesto", () => {
    let seed = 77;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >> 8) % max;
    };
    const sets = [["Ana"], ["Ana", "Bea", "Carlos"], ["Carlos"], []];
    let undone = 0;
    let drifted = 0;
    for (let round = 0; round < 2000; round += 1) {
      const home = scenario();
      const expenses = new Map<string, number>();
      let guardians: string[] = [];
      for (let step = 0; step < 25; step += 1) {
        const kind = random(10);
        if (kind === 0) {
          const before = home.owes();
          home.name(...(guardians = sets[random(4)] as string[]));
          for (const [id, cents] of Object.entries(before)) expect(home.owes()[id]).toBeGreaterThanOrEqual(cents);
        }
        else if (kind === 1) home.declare(random(2) ? random(500) : 0);
        else if (kind === 2) home.pay(`p${random(3)}`, random(3) ? random(1500) : null);
        else if (kind === 3) home.receive(`r${step}`, random(1500));
        else if (kind === 4) home.receive(`r${random(step + 1)}`, null);
        else if (kind === 5) {
          const id = `e${random(5)}`;
          expenses.delete(id);
          home.set(id, null);
        } else {
          const id = `e${random(5)}`;
          const cents = random(3000) - 2000;
          const previous = expenses.get(id);
          if (previous !== undefined) {
            const before = [home.own(), home.owes()];
            home.set(id, cents);
            home.set(id, random(3000) - 1500);
            home.set(id, previous);
            undone += 1;
            if (JSON.stringify([home.own(), home.owes()]) !== JSON.stringify(before)) drifted += 1;
          }
          expenses.set(id, cents);
          home.set(id, cents);
        }
        for (const cents of Object.values(home.owes())) expect(cents).toBeGreaterThanOrEqual(0);
        if (guardians.length > 0) expect(home.own()).toBeGreaterThanOrEqual(-500);
        expect(home.own()).toBeLessThanOrEqual(home.credit());
      }
      home.declare(0);
      if (guardians.length > 0) expect(home.own()).toBeGreaterThanOrEqual(0);
      for (const id of expenses.keys()) home.set(id, null);
      for (let step = 0; step < 25; step += 1) home.receive(`r${step}`, null);
      for (let id = 0; id < 3; id += 1) home.pay(`p${id}`, null);
      expect([home.own(), home.owes()]).toEqual([0, {}]);
    }
    // Lo demás no admite excepciones; deshacer tiene la holgura que explica `transfersForChange`.
    expect(undone).toBeGreaterThan(5000);
    expect(drifted / undone).toBeLessThan(0.001);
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
