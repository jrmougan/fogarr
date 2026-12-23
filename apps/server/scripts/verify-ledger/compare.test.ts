import { describe, expect, it } from "vitest";
import { compareLedger, type LedgerExpense, type LedgerSettlement, type LedgerTransaction } from "./compare";
import { parseVerifyLedgerArgs } from "./index";

// Pruebas de la comparación pura de `fogarr verify-ledger` (docs/spec/02-gastos.md §4.4).
const lunch: LedgerExpense = { id: "e1", amountCents: 1000, date: "2026-03-01", paidByMemberId: "m1", splits: [{ memberId: "m1", amountCents: 400 }, { memberId: "m2", amountCents: 600 }] };
const lunchTx: LedgerTransaction = {
  id: "t1",
  kind: "EXPENSE",
  dedupeKey: "expense:e1",
  amountCents: 1000,
  postedDate: "2026-03-01",
  expenseId: "e1",
  settlementId: null,
  guardianTransferId: null,
  entries: [{ memberId: "m1", amountCents: 600 }, { memberId: "m2", amountCents: -600 }],
};
const voided: LedgerSettlement = { id: "s1", fromMemberId: "m2", toMemberId: "m1", amountCents: 600, date: "2026-03-02", status: "VOIDED" };
const voidedTxs: LedgerTransaction[] = [
  { id: "t2", kind: "SETTLEMENT", dedupeKey: "settlement:s1:confirm", amountCents: 600, postedDate: "2026-03-02", expenseId: null, settlementId: "s1", guardianTransferId: null, entries: [{ memberId: "m2", amountCents: 600 }, { memberId: "m1", amountCents: -600 }] },
  { id: "t3", kind: "SETTLEMENT_VOID", dedupeKey: "settlement:s1:void", amountCents: 600, postedDate: "2026-03-02", expenseId: null, settlementId: "s1", guardianTransferId: null, entries: [{ memberId: "m2", amountCents: -600 }, { memberId: "m1", amountCents: 600 }] },
];

describe("verify-ledger: regenerar el libro y compararlo", () => {
  it("RF-GAS-34 CA3: el libro que publicaría el servidor no tiene diferencias (gasto, liquidación anulada, gasto personal sin asiento y liquidaciones sin asiento)", () => {
    const personal: LedgerExpense = { id: "e2", amountCents: 500, date: "2026-03-03", paidByMemberId: "m1", splits: [{ memberId: "m1", amountCents: 500 }] };
    const pending: LedgerSettlement = { ...voided, id: "s2", status: "PENDING" };
    const rejected: LedgerSettlement = { ...voided, id: "s3", status: "REJECTED" };
    expect(compareLedger({ expenses: [lunch, personal], settlements: [voided, pending, rejected], transactions: [lunchTx, ...voidedTxs] })).toEqual([]);
  });

  it("RF-GAS-34 CA7 (§4.4, invariante 2): detecta un asiento descuadrado y uno sin entradas", () => {
    const unbalanced = { ...lunchTx, entries: [{ memberId: "m1", amountCents: 601 }, { memberId: "m2", amountCents: -600 }] };
    const differences = compareLedger({ expenses: [lunch], settlements: [], transactions: [unbalanced] });
    expect(differences.map((difference) => difference.code)).toEqual(["MISMATCH", "UNBALANCED"]);
    expect(differences.find((difference) => difference.code === "UNBALANCED")?.detail).toContain("suman 1");
    const empty = compareLedger({ expenses: [lunch], settlements: [], transactions: [{ ...lunchTx, entries: [] }] });
    expect(empty.map((difference) => difference.code)).toEqual(["MISMATCH", "UNBALANCED"]);
  });

  it("RF-GAS-34 CA7 (§4.4, invariante 1): unas partes que no suman el importe se señalan sin comparar su asiento", () => {
    const broken = { ...lunch, splits: [{ memberId: "m1", amountCents: 400 }, { memberId: "m2", amountCents: 500 }] };
    expect(compareLedger({ expenses: [broken], settlements: [], transactions: [lunchTx] })).toEqual([{ code: "SPLIT_SUM", key: "expense:e1", detail: expect.stringContaining("partes 900 ≠ importe 1000") }]);
  });

  it("RF-GAS-34 CA7 (§4.4, invariante 3): falta el asiento de un gasto o de una anulación, y sobra el de un gasto personal o de una liquidación pendiente", () => {
    expect(compareLedger({ expenses: [lunch], settlements: [voided], transactions: [voidedTxs[0] as LedgerTransaction] }).map((difference) => [difference.code, difference.key])).toEqual([
      ["MISSING", "expense:e1"],
      ["MISSING", "settlement:s1:void"],
    ]);
    const personal: LedgerExpense = { ...lunch, splits: [{ memberId: "m1", amountCents: 1000 }] };
    const pending: LedgerSettlement = { ...voided, status: "PENDING" };
    expect(compareLedger({ expenses: [personal], settlements: [pending], transactions: [lunchTx, ...voidedTxs] }).map((difference) => [difference.code, difference.key])).toEqual([
      ["UNEXPECTED", "expense:e1"],
      ["UNEXPECTED", "settlement:s1:confirm"],
      ["UNEXPECTED", "settlement:s1:void"],
    ]);
  });

  it("RF-GAS-34 CA1: un asiento con otro importe, otra fecha, otro origen u otras entradas es MISMATCH, con el detalle en céntimos", () => {
    const stale = { ...lunchTx, amountCents: 900, postedDate: "2026-02-28", entries: [{ memberId: "m1", amountCents: 500 }, { memberId: "m2", amountCents: -500 }] };
    const [difference] = compareLedger({ expenses: [lunch], settlements: [], transactions: [stale] });
    expect(difference).toMatchObject({ code: "MISMATCH", key: "expense:e1" });
    expect(difference?.detail).toBe("importe 900 ≠ 1000; fecha 2026-02-28 ≠ 2026-03-01; entradas [m1:500,m2:-500] ≠ [m1:600,m2:-600]");
    const wrongOrigin = compareLedger({ expenses: [lunch], settlements: [], transactions: [{ ...lunchTx, kind: "SETTLEMENT", expenseId: null, settlementId: "s9" }] });
    expect(wrongOrigin[0]?.detail).toBe("tipo SETTLEMENT ≠ EXPENSE; origen distinto");
  });

  // m1 paga 1000; m2, sin cuenta, consume 600 a cargo de m3 y m4; m5 consume 400.
  const guarded: LedgerExpense = {
    ...lunch,
    splits: [{ memberId: "m2", amountCents: 600 }, { memberId: "m5", amountCents: 400 }],
    charges: [{ dependentMemberId: "m2", guardianMemberId: "m3", amountCents: 300 }, { dependentMemberId: "m2", guardianMemberId: "m4", amountCents: 300 }],
  };
  const guardedTx: LedgerTransaction = {
    ...lunchTx,
    entries: [{ memberId: "m1", amountCents: 1000 }, { memberId: "m3", amountCents: -300 }, { memberId: "m4", amountCents: -300 }, { memberId: "m5", amountCents: -400 }],
  };
  const codes = (expense: LedgerExpense, transactions: LedgerTransaction[]) => compareLedger({ expenses: [expense], settlements: [], transactions }).map((difference) => difference.code);

  it("RF-GAS-19 CA3: el asiento se regenera con lo cargado a los tutores en ese gasto; a nombre del menor es MISMATCH", () => {
    expect(codes(guarded, [guardedTx])).toEqual([]);
    expect(codes(guarded, [{ ...lunchTx, entries: [{ memberId: "m1", amountCents: 1000 }, { memberId: "m2", amountCents: -600 }, { memberId: "m5", amountCents: -400 }] }])).toEqual(["MISMATCH"]);
    expect(codes(guarded, [])).toEqual(["MISSING"]);
  });

  it("RF-GAS-19: unos cargos corruptos se señalan sin tumbar la orden", () => {
    const [first, second] = guarded.charges as [NonNullable<LedgerExpense["charges"]>[number], NonNullable<LedgerExpense["charges"]>[number]];
    const detail = (charges: LedgerExpense["charges"]) => compareLedger({ expenses: [{ ...guarded, charges: charges ?? [] }], settlements: [], transactions: [guardedTx] }).filter((difference) => difference.code === "CHARGE_INVALID").map((difference) => difference.detail);
    expect(detail([first, { ...second, amountCents: 299 }])).toEqual(["m2: cargos 599 ≠ parte 600"]);
    expect(detail([{ ...first, amountCents: -1 }, { ...second, amountCents: 601 }])).toEqual(["m2: hay un cargo negativo"]);
    expect(detail([first, second, { dependentMemberId: "m9", guardianMemberId: "m3", amountCents: 5 }])).toEqual(["m9: no participa en el gasto"]);
    expect(detail([first, first])).toEqual(["m2: hay cargos repetidos a un tutor"]);
    expect(detail([first, { ...second, guardianMemberId: "m2" }])).toEqual(["m2: se carga a sí mismo"]);
  });

  it("RF-GAS-19: un cargo corrupto no tapa lo demás: partes, asiento descuadrado, fecha, entradas de otros y asiento que falta", () => {
    const broken: LedgerExpense = { ...guarded, charges: [{ dependentMemberId: "m2", guardianMemberId: "m3", amountCents: 1 }, { dependentMemberId: "m2", guardianMemberId: "m4", amountCents: 1 }] };
    expect(codes(broken, [guardedTx])).toEqual(["CHARGE_INVALID"]);
    expect(codes(broken, [])).toEqual(["CHARGE_INVALID", "MISSING"]);
    expect(codes(broken, [{ ...guardedTx, postedDate: "2026-02-01" }])).toEqual(["CHARGE_INVALID", "MISMATCH"]);
    expect(codes(broken, [{ ...guardedTx, entries: guardedTx.entries.map((entry) => (entry.memberId === "m5" ? { ...entry, amountCents: -399 } : entry)) }])).toEqual(["CHARGE_INVALID", "MISMATCH", "UNBALANCED"]);
    expect(codes(broken, [{ ...guardedTx, entries: guardedTx.entries.map((entry) => (entry.memberId === "m3" ? { ...entry, amountCents: -299 } : entry)) }])).toEqual(["CHARGE_INVALID", "UNBALANCED"]);
    expect(codes({ ...broken, amountCents: 1001 }, [guardedTx])).toEqual(["CHARGE_INVALID", "SPLIT_SUM"]);
  });

  it("RF-GAS-19 CA4: los traspasos a tutores se regeneran en los dos sentidos: falta, sobra o no coincide su asiento", () => {
    const transfer = { id: "g1", debtId: "d1", dependentMemberId: "m2", guardianMemberId: "m3", amountCents: 600, date: "2026-03-05" };
    const back = { ...transfer, id: "g2", amountCents: -200 };
    const posted = (id: string, amountCents: number, dependentCents: number): LedgerTransaction => ({ id: `t-${id}`, kind: "GUARDIAN_TRANSFER", dedupeKey: `guardian-transfer:${id}`, amountCents, postedDate: "2026-03-05", expenseId: null, settlementId: null, guardianTransferId: id, entries: [{ memberId: "m2", amountCents: dependentCents }, { memberId: "m3", amountCents: -dependentCents }] });
    const [first, second] = [posted("g1", 600, 600), posted("g2", 200, -200)];
    const found = (transfers: Array<typeof transfer>, transactions: LedgerTransaction[]) => compareLedger({ expenses: [], settlements: [], transfers, transactions }).map((difference) => [difference.code, difference.key]);
    expect(found([transfer, back], [first, second])).toEqual([]);
    expect(found([transfer, back], [first])).toEqual([["MISSING", "guardian-transfer:g2"]]);
    expect(found([transfer], [first, second])).toEqual([["UNEXPECTED", "guardian-transfer:g2"]]);
    expect(found([{ ...transfer, amountCents: 601 }, { ...back, guardianMemberId: "m4" }], [first, second])).toEqual([["TRANSFER_NEGATIVE", "guardian-debt:d1"], ["MISMATCH", "guardian-transfer:g1"], ["MISMATCH", "guardian-transfer:g2"]]);
    expect(found([transfer], [{ ...first, guardianTransferId: "g9" }])).toEqual([["MISMATCH", "guardian-transfer:g1"]]);
  });

  it("RF-GAS-19 CA4: señala a quien tiene tutores y debe más de lo declarado, y una deuda devuelta de más", () => {
    const pending: LedgerSettlement = { ...voided, id: "s2", amountCents: 599, status: "PENDING", origin: "DECLARED" };
    const guarded = (settlements: LedgerSettlement[], guardedMemberIds = ["m2"]) => compareLedger({ expenses: [lunch], settlements, transactions: [lunchTx], guardedMemberIds });
    expect(guarded([pending])).toEqual([{ code: "GUARDED_DEBT", key: "member:m2", detail: "saldo -600 con 599 declarado" }]);
    expect(guarded([{ ...pending, amountCents: 600 }])).toEqual([]);
    // Lo que propuso fogarr no lo ha declarado nadie; quien no tiene tutores puede deber, y a quien le deben no se le señala.
    expect(guarded([{ ...pending, amountCents: 600, origin: "CLOSING" }]).map((difference) => difference.code)).toEqual(["GUARDED_DEBT"]);
    expect(guarded([], ["m1"])).toEqual([]);

    const row = { dependentMemberId: "m2", guardianMemberId: "m3", date: "2026-03-05" };
    const negative = (transfers: Array<{ id: string; debtId: string; amountCents: number; guardianMemberId?: string }>) =>
      compareLedger({ expenses: [], settlements: [], transfers: transfers.map((transfer) => ({ ...row, ...transfer })), transactions: [] }).filter((difference) => difference.code === "TRANSFER_NEGATIVE");
    expect(negative([{ id: "g1", debtId: "d1", amountCents: 600 }, { id: "g2", debtId: "d1", amountCents: -600 }])).toEqual([]);
    // Ni otra deuda ni otro tutor lo tapan.
    expect(negative([{ id: "g1", debtId: "d1", amountCents: 600 }, { id: "g2", debtId: "d2", amountCents: -1 }, { id: "g3", debtId: "d1", guardianMemberId: "m4", amountCents: -2 }])).toEqual([
      { code: "TRANSFER_NEGATIVE", key: "guardian-debt:d1", detail: "m4: neto -2" },
      { code: "TRANSFER_NEGATIVE", key: "guardian-debt:d2", detail: "m3: neto -1" },
    ]);
  });

  it("RF-GAS-34 CA7: las opciones de la orden: --household repetible, --help y error de uso", () => {
    expect(parseVerifyLedgerArgs([])).toEqual({ households: [] });
    expect(parseVerifyLedgerArgs(["--household", "h1", "--household", "h2"])).toEqual({ households: ["h1", "h2"] });
    expect(parseVerifyLedgerArgs(["--help"])).toEqual({ help: true });
    expect(parseVerifyLedgerArgs(["--household"])).toMatchObject({ error: expect.stringContaining("--household") });
    expect(parseVerifyLedgerArgs(["--write"])).toMatchObject({ error: expect.stringContaining("--write") });
  });
});
