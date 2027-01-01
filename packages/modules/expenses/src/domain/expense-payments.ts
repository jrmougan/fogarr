// Pagos enlazados con un gasto (docs/spec/02-gastos.md, RF-GAS-79). El enlace solo informa: el saldo sigue saliendo
// del libro mayor, y lo pagado de cada parte se calcula al leer, nunca se guarda.
import type { SplitCharge } from "./guardians";

/** Lo que necesita de un gasto: quién lo pagó, las partes y quién responde de las de un menor. */
export interface PayableExpense {
  paidByMemberId: string;
  splits: ReadonlyArray<{ memberId: string; amountCents: number }>;
  charges: readonly SplitCharge[];
}

export interface ExpensePayment {
  memberId: string;
  /** Su parte, más la de los miembros de quienes responde en este gasto. */
  shareCents: number;
  /** Pagado y confirmado, con pagos enlazados. Puede pasar de su parte si el gasto bajó después. */
  paidCents: number;
  /** Declarado y por confirmar. */
  pendingCents: number;
}

/** Lo que cada uno le debe a quien pagó por este gasto. Quien pagó no sale, ni quien no responde de nada. */
export function debtorsOf(expense: PayableExpense): Array<{ memberId: string; shareCents: number }> {
  const dependents = new Set(expense.charges.map((charge) => charge.dependentMemberId));
  const shares = new Map<string, number>();
  const add = (memberId: string, cents: number) => shares.set(memberId, (shares.get(memberId) ?? 0) + cents);
  for (const split of expense.splits) if (!dependents.has(split.memberId)) add(split.memberId, split.amountCents);
  for (const charge of expense.charges) add(charge.guardianMemberId, charge.amountCents);
  shares.delete(expense.paidByMemberId);
  return [...shares].filter(([, cents]) => cents > 0).map(([memberId, shareCents]) => ({ memberId, shareCents }));
}

/** Cuánto ha pagado cada uno de su parte. Un pago a quien ya no figura como pagador del gasto no cuenta. */
export function expensePayments(
  expense: PayableExpense,
  settlements: ReadonlyArray<{ fromMemberId: string; toMemberId: string; amountCents: number; status: string }>,
): ExpensePayment[] {
  return debtorsOf(expense).map(({ memberId, shareCents }) => {
    const own = settlements.filter((item) => item.fromMemberId === memberId && item.toMemberId === expense.paidByMemberId);
    const total = (status: string) => own.reduce((sum, item) => (item.status === status ? sum + item.amountCents : sum), 0);
    return { memberId, shareCents, paidCents: total("CONFIRMED"), pendingCents: total("PENDING") };
  });
}

/**
 * Lo que debe en total cada miembro, ya compensado con lo que él pagó y descontados sus pagos por confirmar. Es el tope
 * de lo que tiene sentido pagar: una parte puede ser mayor que la deuda.
 */
export function totalDebts(members: ReadonlyArray<{ memberId: string; projectedCents: number }>): Map<string, number> {
  return new Map(members.map((member) => [member.memberId, Math.max(0, -member.projectedCents)]));
}

/** Lo que falta por pagar de su parte, contando como pagado lo que está por confirmar. Nunca negativo. */
export function remainingCents(payment: Omit<ExpensePayment, "memberId">): number {
  return Math.max(0, payment.shareCents - payment.paidCents - payment.pendingCents);
}
