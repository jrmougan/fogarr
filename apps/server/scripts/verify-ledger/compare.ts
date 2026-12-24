// Comparación pura de `fogarr verify-ledger` (docs/spec/02-gastos.md, §4.4 y RF-GAS-34): a
// partir de los gastos con sus partes y sus cargos a tutores, de las liquidaciones y de los traspasos a tutores de UN hogar, regenera el libro
// mayor que debería existir con las mismas funciones del dominio que usa el servidor al
// publicar, y lo compara con el libro guardado. Sin acceso a datos: lo prueba
// `compare.test.ts`; quien lee la base de datos es `index.ts`.
import { guardianTransferDedupeKey, guardianTransferEntries, type GuardianTransfer, type SplitCharge } from "@fogarr/module-expenses/domain/guardians";
import { expenseDedupeKey, expenseLedgerEntries, LedgerError, type LedgerEntry } from "@fogarr/module-expenses/domain/ledger";
import { settlementDedupeKey, settlementLedgerEntries, type SettlementStatus } from "@fogarr/module-expenses/domain/settlements";

export interface LedgerExpense {
  id: string;
  amountCents: number;
  date: string;
  paidByMemberId: string;
  splits: ReadonlyArray<{ memberId: string; amountCents: number }>;
  /** A qué tutores se cargó la parte de cada miembro que los tenía (RF-GAS-19). */
  charges?: readonly SplitCharge[];
}

export interface LedgerSettlement {
  id: string;
  fromMemberId: string;
  toMemberId: string;
  amountCents: number;
  date: string;
  status: SettlementStatus;
  /** `CLOSING`: lo propuso fogarr al saldar cuentas; nadie ha declarado haberlo pagado. */
  origin?: string;
}

/** Deuda que un tutor asumió, o que se le devolvió (RF-GAS-19 CA4). */
export interface LedgerGuardianTransfer extends GuardianTransfer {
  id: string;
  date: string;
  /** Deuda de la que forma parte. */
  debtId: string;
}

export type LedgerKind = "EXPENSE" | "SETTLEMENT" | "SETTLEMENT_VOID" | "GUARDIAN_TRANSFER";

export interface LedgerTransaction {
  id: string;
  kind: LedgerKind;
  dedupeKey: string;
  amountCents: number;
  postedDate: string;
  expenseId: string | null;
  settlementId: string | null;
  guardianTransferId: string | null;
  entries: readonly LedgerEntry[];
}

/** Asiento esperado: lo que publicaría hoy el servidor. */
interface ExpectedTransaction extends Omit<LedgerTransaction, "id"> {
  /** Miembros cuya entrada no se puede saber porque un cargo está mal; las de los demás se comparan. */
  unknown?: ReadonlySet<string>;
}

export type LedgerDifferenceCode =
  /** Σ partes ≠ importe (invariante 1): no se puede regenerar su asiento. */
  | "SPLIT_SUM"
  /** Los cargos a los tutores de un miembro no valen: no suman su parte, no participa… (RF-GAS-19). */
  | "CHARGE_INVALID"
  /** Σ entradas de un asiento guardado ≠ 0, o asiento sin entradas (invariante 2). */
  | "UNBALANCED"
  /** Falta un asiento que debería existir (invariante 3). */
  | "MISSING"
  /** Sobra un asiento: su origen no lo justifica (gasto de un solo implicado, liquidación no confirmada…). */
  | "UNEXPECTED"
  /** El asiento existe, pero su tipo, importe, fecha, origen o entradas no son los esperados. */
  | "MISMATCH"
  /** Un miembro con tutores debe más de lo que tiene declarado por confirmar: no se asumió su deuda (RF-GAS-19 CA4). */
  | "GUARDED_DEBT"
  /** De una deuda asumida se ha devuelto a un tutor más de lo que asumió (RF-GAS-19 CA4). */
  | "TRANSFER_NEGATIVE";

/** Una diferencia. Solo identificadores, claves y céntimos: nunca nombres ni descripciones. */
export interface LedgerDifference {
  code: LedgerDifferenceCode;
  /** `expense:<id>`, `settlement:<id>:confirm`…; si no es de un asiento, `member:<id>` o `guardian-debt:<id>`. */
  key: string;
  detail: string;
}

const describeEntries = (entries: readonly LedgerEntry[]) =>
  [...entries]
    .sort((a, b) => (a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0))
    .map((entry) => `${entry.memberId}:${entry.amountCents}`)
    .join(",");

/** Qué falla en los cargos de un gasto, por el miembro cuya parte cargan. Vacío: están bien. */
function chargeProblems(expense: LedgerExpense): Map<string, string> {
  const problems = new Map<string, string>();
  const charges = expense.charges ?? [];
  for (const dependent of new Set(charges.map((charge) => charge.dependentMemberId))) {
    const own = charges.filter((charge) => charge.dependentMemberId === dependent);
    const part = expense.splits.find((split) => split.memberId === dependent);
    const total = own.reduce((sum, charge) => sum + charge.amountCents, 0);
    if (!part) problems.set(dependent, "no participa en el gasto");
    else if (own.some((charge) => charge.amountCents < 0)) problems.set(dependent, "hay un cargo negativo");
    else if (own.some((charge) => charge.guardianMemberId === dependent)) problems.set(dependent, "se carga a sí mismo");
    else if (new Set(own.map((charge) => charge.guardianMemberId)).size !== own.length) problems.set(dependent, "hay cargos repetidos a un tutor");
    else if (total !== part.amountCents) problems.set(dependent, `cargos ${total} ≠ parte ${part.amountCents}`);
  }
  return problems;
}

/** Asientos esperados por clave; `null` = gasto con partes que no suman (no se puede regenerar). */
function expectedLedger(expenses: readonly LedgerExpense[], settlements: readonly LedgerSettlement[], transfers: readonly LedgerGuardianTransfer[], differences: LedgerDifference[]): Map<string, ExpectedTransaction | null> {
  const expected = new Map<string, ExpectedTransaction | null>();
  for (const expense of expenses) {
    const problems = chargeProblems(expense);
    for (const [memberId, problem] of problems) differences.push({ code: "CHARGE_INVALID", key: expenseDedupeKey(expense.id), detail: `${memberId}: ${problem}` });
    const charges = expense.charges ?? [];
    let entries: LedgerEntry[];
    try {
      // Los cargos que no valen se apartan: no impiden regenerar el resto del asiento.
      entries = expenseLedgerEntries({ ...expense, charges: charges.filter((charge) => !problems.has(charge.dependentMemberId)) });
    } catch (error) {
      if (!(error instanceof LedgerError)) throw error;
      const total = expense.splits.reduce((sum, split) => sum + split.amountCents, 0);
      differences.push({ code: "SPLIT_SUM", key: expenseDedupeKey(expense.id), detail: `partes ${total} ≠ importe ${expense.amountCents} (${error.message})` });
      // Sin un asiento esperado fiable, el guardado (si existe) no se compara.
      expected.set(expenseDedupeKey(expense.id), null);
      continue;
    }
    if (entries.length === 0 && problems.size === 0) continue;
    const dedupeKey = expenseDedupeKey(expense.id);
    const unknown = new Set(charges.filter((charge) => problems.has(charge.dependentMemberId)).flatMap((charge) => [charge.dependentMemberId, charge.guardianMemberId]));
    expected.set(dedupeKey, { kind: "EXPENSE", dedupeKey, amountCents: expense.amountCents, postedDate: expense.date, expenseId: expense.id, settlementId: null, guardianTransferId: null, entries, unknown });
  }
  for (const settlement of settlements) {
    // Toda CONFIRMED tiene su confirmación; toda VOIDED, además, su anulación (§4.4, invariante 3).
    const kinds: Array<"confirm" | "void"> = settlement.status === "CONFIRMED" ? ["confirm"] : settlement.status === "VOIDED" ? ["confirm", "void"] : [];
    for (const kind of kinds) {
      const dedupeKey = settlementDedupeKey(settlement.id, kind);
      expected.set(dedupeKey, {
        kind: kind === "confirm" ? "SETTLEMENT" : "SETTLEMENT_VOID",
        dedupeKey,
        amountCents: settlement.amountCents,
        postedDate: settlement.date,
        expenseId: null,
        settlementId: settlement.id,
        guardianTransferId: null,
        entries: settlementLedgerEntries(settlement, kind),
      });
    }
  }
  for (const transfer of transfers) {
    const dedupeKey = guardianTransferDedupeKey(transfer.id);
    expected.set(dedupeKey, {
      kind: "GUARDIAN_TRANSFER",
      dedupeKey,
      amountCents: Math.abs(transfer.amountCents),
      postedDate: transfer.date,
      expenseId: null,
      settlementId: null,
      guardianTransferId: transfer.id,
      entries: guardianTransferEntries(transfer),
    });
  }
  return expected;
}

/** Lo que los tutores deberían haber asumido y no han asumido, y lo devuelto de más. */
function guardianProblems(input: Parameters<typeof compareLedger>[0]): LedgerDifference[] {
  const problems: LedgerDifference[] = [];
  const add = (totals: Map<string, number>, key: string, cents: number) => totals.set(key, (totals.get(key) ?? 0) + cents);

  const balances = new Map<string, number>();
  for (const entry of input.transactions.flatMap((transaction) => transaction.entries)) add(balances, entry.memberId, entry.amountCents);
  const declared = new Map<string, number>();
  for (const settlement of input.settlements) if (settlement.status === "PENDING" && settlement.origin !== "CLOSING") add(declared, settlement.fromMemberId, settlement.amountCents);
  for (const memberId of input.guardedMemberIds ?? []) {
    const [balance, pending] = [balances.get(memberId) ?? 0, declared.get(memberId) ?? 0];
    if (balance + pending < 0) problems.push({ code: "GUARDED_DEBT", key: `member:${memberId}`, detail: `saldo ${balance} con ${pending} declarado` });
  }

  const debts = new Map<string, Map<string, number>>();
  for (const transfer of input.transfers ?? []) {
    const own = debts.get(transfer.debtId) ?? new Map<string, number>();
    add(own, transfer.guardianMemberId, transfer.amountCents);
    debts.set(transfer.debtId, own);
  }
  for (const [debtId, own] of debts) for (const [memberId, cents] of own) if (cents < 0) problems.push({ code: "TRANSFER_NEGATIVE", key: `guardian-debt:${debtId}`, detail: `${memberId}: neto ${cents}` });
  return problems;
}

/** Las entradas que se pueden comparar: todas, salvo las de quien esté en un cargo que no vale. */
const knownEntries = (entries: readonly LedgerEntry[], wanted: ExpectedTransaction) => entries.filter((entry) => !wanted.unknown?.has(entry.memberId));

/**
 * Diferencias entre el libro guardado de un hogar y el regenerado desde sus gastos,
 * liquidaciones y traspasos a tutores, ordenadas por clave. Vacío = el libro cuadra y es el que debe ser.
 */
export function compareLedger(input: {
  expenses: readonly LedgerExpense[];
  settlements: readonly LedgerSettlement[];
  transfers?: readonly LedgerGuardianTransfer[];
  /** Miembros con tutores que cuentan hoy. */
  guardedMemberIds?: readonly string[];
  transactions: readonly LedgerTransaction[];
}): LedgerDifference[] {
  const differences: LedgerDifference[] = guardianProblems(input);
  const expected = expectedLedger(input.expenses, input.settlements, input.transfers ?? [], differences);

  const seen = new Set<string>();
  for (const actual of input.transactions) {
    seen.add(actual.dedupeKey);
    const total = actual.entries.reduce((sum, entry) => sum + entry.amountCents, 0);
    if (actual.entries.length === 0) differences.push({ code: "UNBALANCED", key: actual.dedupeKey, detail: "asiento sin entradas" });
    else if (total !== 0) differences.push({ code: "UNBALANCED", key: actual.dedupeKey, detail: `las entradas suman ${total}` });

    if (!expected.has(actual.dedupeKey)) {
      differences.push({ code: "UNEXPECTED", key: actual.dedupeKey, detail: `asiento ${actual.kind} que su origen no justifica` });
      continue;
    }
    const wanted = expected.get(actual.dedupeKey);
    if (!wanted) continue; // Gasto con partes que no suman: ya está en SPLIT_SUM.
    const mismatches: string[] = [];
    if (actual.kind !== wanted.kind) mismatches.push(`tipo ${actual.kind} ≠ ${wanted.kind}`);
    if (actual.amountCents !== wanted.amountCents) mismatches.push(`importe ${actual.amountCents} ≠ ${wanted.amountCents}`);
    if (actual.postedDate !== wanted.postedDate) mismatches.push(`fecha ${actual.postedDate} ≠ ${wanted.postedDate}`);
    if (actual.expenseId !== wanted.expenseId || actual.settlementId !== wanted.settlementId || actual.guardianTransferId !== wanted.guardianTransferId) mismatches.push("origen distinto");
    const actualEntries = describeEntries(knownEntries(actual.entries, wanted));
    const wantedEntries = describeEntries(knownEntries(wanted.entries, wanted));
    if (actualEntries !== wantedEntries) mismatches.push(`entradas [${actualEntries}] ≠ [${wantedEntries}]`);
    if (mismatches.length > 0) differences.push({ code: "MISMATCH", key: actual.dedupeKey, detail: mismatches.join("; ") });
  }
  for (const [dedupeKey, wanted] of expected) {
    if (wanted && !seen.has(dedupeKey) && knownEntries(wanted.entries, wanted).length > 0) differences.push({ code: "MISSING", key: dedupeKey, detail: `falta el asiento ${wanted.kind}` });
  }
  return differences.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}
