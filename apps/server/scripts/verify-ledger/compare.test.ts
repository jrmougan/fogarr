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
  entries: [{ memberId: "m1", amountCents: 600 }, { memberId: "m2", amountCents: -600 }],
};
const voided: LedgerSettlement = { id: "s1", fromMemberId: "m2", toMemberId: "m1", amountCents: 600, date: "2026-03-02", status: "VOIDED" };
const voidedTxs: LedgerTransaction[] = [
  { id: "t2", kind: "SETTLEMENT", dedupeKey: "settlement:s1:confirm", amountCents: 600, postedDate: "2026-03-02", expenseId: null, settlementId: "s1", entries: [{ memberId: "m2", amountCents: 600 }, { memberId: "m1", amountCents: -600 }] },
  { id: "t3", kind: "SETTLEMENT_VOID", dedupeKey: "settlement:s1:void", amountCents: 600, postedDate: "2026-03-02", expenseId: null, settlementId: "s1", entries: [{ memberId: "m2", amountCents: -600 }, { memberId: "m1", amountCents: 600 }] },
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

  it("RF-GAS-34 CA7: las opciones de la orden: --household repetible, --help y error de uso", () => {
    expect(parseVerifyLedgerArgs([])).toEqual({ households: [] });
    expect(parseVerifyLedgerArgs(["--household", "h1", "--household", "h2"])).toEqual({ households: ["h1", "h2"] });
    expect(parseVerifyLedgerArgs(["--help"])).toEqual({ help: true });
    expect(parseVerifyLedgerArgs(["--household"])).toMatchObject({ error: expect.stringContaining("--household") });
    expect(parseVerifyLedgerArgs(["--write"])).toMatchObject({ error: expect.stringContaining("--write") });
  });
});
