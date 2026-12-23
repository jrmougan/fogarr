// Libro mayor de partida doble y plan de pagos (docs/spec/02-gastos.md, RF-GAS-34 a
// RF-GAS-36 y anexos A.5 y A.6). Funciones puras: el servidor las usa al publicar asientos
// y al calcular saldos; la migración desde killbill, para regenerar y verificar el libro.
import { sumCents } from "@fogarr/core/lib/money";
import type { SplitCharge } from "./guardians";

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
 * Con tutores (RF-GAS-19), `charges` dice a quién se cargó la parte de cada miembro que los tenía: esa
 * parte sale de las entradas de los tutores y no de la suya.
 *
 * Lanza si las partes no suman el importe, o los cargos de un miembro no suman su parte: un asiento
 * descuadrado revierte la escritura.
 */
export function expenseLedgerEntries(expense: {
  amountCents: number;
  paidByMemberId: string;
  splits: ReadonlyArray<{ memberId: string; amountCents: number }>;
  charges?: readonly SplitCharge[] | undefined;
}): LedgerEntry[] {
  const shares = new Map<string, number>();
  for (const split of expense.splits) {
    if (shares.has(split.memberId)) throw new LedgerError("Hay partes repetidas para un mismo miembro");
    if (!Number.isSafeInteger(split.amountCents) || split.amountCents < 0) throw new LedgerError("Una parte no es un entero de céntimos >= 0");
    shares.set(split.memberId, split.amountCents);
  }
  if (sumCents([...shares.values()]) !== expense.amountCents) throw new LedgerError("Las partes no suman el importe del gasto");

  applyCharges(shares, expense.charges ?? []);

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

/** Pasa la parte de cada miembro con cargos a sus tutores, comprobando que la suman exactamente. */
function applyCharges(shares: Map<string, number>, charges: readonly SplitCharge[]): void {
  const byDependent = new Map<string, Map<string, number>>();
  for (const charge of charges) {
    if (!shares.has(charge.dependentMemberId)) throw new LedgerError("Hay un cargo por alguien que no participa");
    if (!Number.isSafeInteger(charge.amountCents) || charge.amountCents < 0) throw new LedgerError("Un cargo no es un entero de céntimos >= 0");
    const own = byDependent.get(charge.dependentMemberId) ?? new Map<string, number>();
    if (own.has(charge.guardianMemberId)) throw new LedgerError("Hay cargos repetidos para un mismo tutor");
    own.set(charge.guardianMemberId, charge.amountCents);
    byDependent.set(charge.dependentMemberId, own);
  }
  for (const [dependent, own] of byDependent) {
    if (own.has(dependent)) throw new LedgerError("Nadie es tutor de sí mismo");
    if (sumCents([...own.values()]) !== shares.get(dependent)) throw new LedgerError("Los cargos a los tutores no suman la parte");
  }
  // Primero se vacían todas y después se cargan: quien tuvo tutores al registrarse el gasto puede ser hoy tutor de otro.
  for (const dependent of byDependent.keys()) shares.set(dependent, 0);
  for (const own of byDependent.values()) {
    for (const [guardian, cents] of own) shares.set(guardian, sumCents([shares.get(guardian) ?? 0, cents]));
  }
}

/** Lo que un gasto aporta al saldo de cada miembro: sus entradas del asiento, por `memberId`. */
type ExpenseForLedger = Parameters<typeof expenseLedgerEntries>[0];

/**
 * Rastro del cambio de saldo al editar o borrar un gasto (RF-GAS-34 CA6): para cada miembro
 * cuya aportación al saldo CAMBIA, la de antes (`from`) y la de después (`to`), en céntimos;
 * el delta de su saldo es `to − from`. Quien no aparecía, o deja de aparecer, cuenta como 0.
 * `after` nulo es un borrado (todo pasa a 0). Sin cambios, `null`. Claves en orden
 * alfabético, para que el rastro sea determinista. Solo identificadores y céntimos: nunca
 * nombres (va a la actividad del hogar). `transfers`: entradas de los traspasos a tutores que el cambio
 * obligó a escribir (RF-GAS-19 CA4); se suman a la aportación de después.
 */
export function ledgerContributionChange(before: ExpenseForLedger, after: ExpenseForLedger | null, transfers: readonly LedgerEntry[] = []): { from: Record<string, number>; to: Record<string, number> } | null {
  const previous = new Map(expenseLedgerEntries(before).map((entry) => [entry.memberId, entry.amountCents]));
  const next = balancesFromEntries([...(after === null ? [] : expenseLedgerEntries(after)), ...transfers]);
  const members = [...new Set([...previous.keys(), ...next.keys()])].filter((memberId) => (previous.get(memberId) ?? 0) !== (next.get(memberId) ?? 0)).sort();
  if (members.length === 0) return null;
  return {
    from: Object.fromEntries(members.map((memberId) => [memberId, previous.get(memberId) ?? 0])),
    to: Object.fromEntries(members.map((memberId) => [memberId, next.get(memberId) ?? 0])),
  };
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
  expenses: ReadonlyArray<{ amountCents: number; paidByMemberId: string; splits: ReadonlyArray<{ memberId: string; amountCents: number }>; charges?: readonly SplitCharge[] | undefined }>,
  confirmedSettlements: ReadonlyArray<{ fromMemberId: string; toMemberId: string; amountCents: number }> = [],
): Map<string, number> {
  const balances = new Map<string, number>();
  const add = (memberId: string, cents: number) => balances.set(memberId, (balances.get(memberId) ?? 0) + cents);
  for (const expense of expenses) {
    add(expense.paidByMemberId, expense.amountCents);
    for (const split of expense.splits) if (!expense.charges?.some((charge) => charge.dependentMemberId === split.memberId)) add(split.memberId, -split.amountCents);
    for (const charge of expense.charges ?? []) add(charge.guardianMemberId, -charge.amountCents);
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
