// Libro mayor de partida doble y plan de pagos (docs/spec/02-gastos.md, RF-GAS-34 a
// RF-GAS-36 y anexos A.5 y A.6). Funciones puras: el servidor las usa al publicar asientos
// y al calcular saldos; la migración desde killbill, para regenerar y verificar el libro.
import { sumCents } from "@fogarr/core/lib/money";

/** Una entrada de un asiento: positivo = le deben; negativo = debe. */
export interface LedgerEntry {
  memberId: string;
  amountCents: number;
}

export class LedgerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerError";
  }
}

/** Clave de deduplicación del asiento de un gasto (RF-GAS-34 CA3). */
export function expenseDedupeKey(expenseId: string): string {
  return `expense:${expenseId}`;
}

/** Exige que un asiento sume cero (invariante 2 del apartado 4.4). */
export function assertBalanced(entries: readonly LedgerEntry[]): void {
  const total = sumCents(entries.map((entry) => entry.amountCents));
  if (total !== 0) throw new LedgerError("El asiento no suma cero");
}

/**
 * Entradas del asiento de un gasto (anexo A.5): para cada persona de
 * `{pagador} ∪ titulares de partes`, `(importe si es el pagador) − (su parte)`. Las
 * entradas a cero se omiten; si todas lo serían (un gasto personal, o quien paga se lo
 * queda entero), el resultado es vacío y no se publica asiento.
 *
 * Lanza si las partes no suman el importe: un asiento descuadrado revierte la escritura.
 */
export function expenseLedgerEntries(expense: {
  amountCents: number;
  paidByMemberId: string;
  splits: ReadonlyArray<{ memberId: string; amountCents: number }>;
}): LedgerEntry[] {
  const shares = new Map<string, number>();
  for (const split of expense.splits) {
    if (shares.has(split.memberId)) throw new LedgerError("Hay partes repetidas para un mismo miembro");
    if (!Number.isSafeInteger(split.amountCents) || split.amountCents < 0) throw new LedgerError("Una parte no es un entero de céntimos >= 0");
    shares.set(split.memberId, split.amountCents);
  }
  if (sumCents([...shares.values()]) !== expense.amountCents) throw new LedgerError("Las partes no suman el importe del gasto");

  const people = [expense.paidByMemberId, ...[...shares.keys()].filter((memberId) => memberId !== expense.paidByMemberId)];
  const entries = people
    .map((memberId) => ({
      memberId,
      amountCents: (memberId === expense.paidByMemberId ? expense.amountCents : 0) - (shares.get(memberId) ?? 0),
    }))
    .filter((entry) => entry.amountCents !== 0);
  assertBalanced(entries);
  return entries;
}

/** Saldo por miembro: la suma de sus entradas (RF-GAS-35). Solo aparecen quienes tienen alguna. */
export function balancesFromEntries(entries: readonly LedgerEntry[]): Map<string, number> {
  const balances = new Map<string, number>();
  for (const entry of entries) balances.set(entry.memberId, sumCents([balances.get(entry.memberId) ?? 0, entry.amountCents]));
  return balances;
}

/**
 * Fórmula directa de los saldos, sin pasar por el libro: Σ pagado − Σ partes, más los pagos
 * CONFIRMADOS (quien pagó suma el importe; quien cobró lo resta). Es el oráculo de la prueba
 * de equivalencia (RF-GAS-34 CA5). Las liquidaciones pendientes, rechazadas, canceladas o
 * anuladas no se pasan: no mueven el saldo.
 */
export function directBalances(
  expenses: ReadonlyArray<{ amountCents: number; paidByMemberId: string; splits: ReadonlyArray<{ memberId: string; amountCents: number }> }>,
  confirmedSettlements: ReadonlyArray<{ fromMemberId: string; toMemberId: string; amountCents: number }> = [],
): Map<string, number> {
  const balances = new Map<string, number>();
  const add = (memberId: string, cents: number) => balances.set(memberId, (balances.get(memberId) ?? 0) + cents);
  for (const expense of expenses) {
    add(expense.paidByMemberId, expense.amountCents);
    for (const split of expense.splits) add(split.memberId, -split.amountCents);
  }
  for (const settlement of confirmedSettlements) {
    add(settlement.fromMemberId, settlement.amountCents);
    add(settlement.toMemberId, -settlement.amountCents);
  }
  return balances;
}

export interface PlannedPayment {
  fromMemberId: string;
  toMemberId: string;
  amountCents: number;
}

/**
 * Plan de pagos del hogar (anexo A.6) sobre los saldos PROYECTADOS, que llegan en orden
 * canónico. Determinista: mismos saldos, mismo plan.
 *
 *  1. Deudores de mayor a menor deuda y acreedores de mayor a menor crédito; los empates,
 *     por orden canónico.
 *  2. Paso previo: mientras exista un deudor y un acreedor con el mismo importe exacto, se
 *     emparejan (un solo pago cancela a los dos).
 *  3. Voraz: el mayor deudor paga al mayor acreedor el mínimo de los dos; se retira a quien
 *     quede en cero.
 *
 * Como mucho N − 1 pagos para N saldos distintos de cero. No hay banda muerta: una deuda
 * de un céntimo aparece. Exige que los saldos sumen cero.
 */
export function paymentPlan(balances: ReadonlyArray<{ memberId: string; balanceCents: number }>): PlannedPayment[] {
  if (sumCents(balances.map((balance) => balance.balanceCents)) !== 0) throw new LedgerError("Los saldos no suman cero");
  interface Party {
    memberId: string;
    /** Siempre positivo: lo que debe (deudor) o lo que le deben (acreedor). */
    cents: number;
    order: number;
  }
  const largestFirst = (a: Party, b: Party) => b.cents - a.cents || a.order - b.order;
  const parties = balances.map((balance, order) => ({ memberId: balance.memberId, cents: Math.abs(balance.balanceCents), order, sign: Math.sign(balance.balanceCents) }));
  let debtors: Party[] = parties.filter((party) => party.sign < 0).sort(largestFirst);
  let creditors: Party[] = parties.filter((party) => party.sign > 0).sort(largestFirst);
  const plan: PlannedPayment[] = [];

  // Paso previo: emparejamientos exactos, recorriendo los deudores en su orden.
  for (const debtor of [...debtors]) {
    const match = creditors.find((creditor) => creditor.cents === debtor.cents);
    if (!match) continue;
    plan.push({ fromMemberId: debtor.memberId, toMemberId: match.memberId, amountCents: debtor.cents });
    debtors = debtors.filter((party) => party !== debtor);
    creditors = creditors.filter((party) => party !== match);
  }

  // Voraz: en cada paso, el mayor deudor contra el mayor acreedor de los que quedan.
  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort(largestFirst);
    creditors.sort(largestFirst);
    const debtor = debtors[0] as Party;
    const creditor = creditors[0] as Party;
    const amountCents = Math.min(debtor.cents, creditor.cents);
    plan.push({ fromMemberId: debtor.memberId, toMemberId: creditor.memberId, amountCents });
    debtor.cents -= amountCents;
    creditor.cents -= amountCents;
    debtors = debtors.filter((party) => party.cents > 0);
    creditors = creditors.filter((party) => party.cents > 0);
  }
  return plan;
}
