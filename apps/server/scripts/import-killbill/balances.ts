// Saldos de referencia del ORIGEN (apartado 8.6, V-1): la fórmula de killbill y su libro
// mayor, por espacio y usuario. Funciones puras sobre la instantánea.
import type { SourceMembership, SourceSnapshot } from "./types";

/** Orden de killbill: `joinedAt` ascendente y, a igualdad, `userId` (`src/lib/membership.ts`). */
export function killbillOrder<T extends Pick<SourceMembership, "joinedAt" | "userId">>(memberships: readonly T[]): T[] {
  return [...memberships].sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime() || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

/** Miembros ACTIVOS de cada espacio en el orden de killbill (reparto de los gastos sin partes). */
export function activeMembersByCouple(snapshot: SourceSnapshot): Map<string, string[]> {
  const grouped = new Map<string, SourceMembership[]>();
  for (const membership of snapshot.memberships) {
    if (membership.status !== "ACTIVE") continue;
    const list = grouped.get(membership.groupId) ?? [];
    list.push(membership);
    grouped.set(membership.groupId, list);
  }
  return new Map([...grouped.entries()].map(([coupleId, list]) => [coupleId, killbillOrder(list).map((item) => item.userId)]));
}

/**
 * Reparto a partes iguales de killbill (`calculateBalances` y `computeExpenseEntries`):
 * `floor(importe / n)` para todos y un céntimo más para los `importe mod n` primeros.
 * Reimplementado aquí a propósito: es el ORÁCULO del origen, independiente del `allocate`
 * de fogarr con el que se materializan las partes (V-1 compara los dos).
 */
export function killbillEqualShares(amount: number, userIds: readonly string[]): Map<string, number> {
  const shares = new Map<string, number>();
  if (userIds.length === 0) return shares;
  const base = Math.floor(amount / userIds.length);
  const remainder = amount - base * userIds.length;
  userIds.forEach((userId, index) => shares.set(userId, base + (index < remainder ? 1 : 0)));
  return shares;
}

type Balances = Map<string, Map<string, number>>;

function add(balances: Balances, coupleId: string, userId: string, cents: number): void {
  const inner = balances.get(coupleId) ?? new Map<string, number>();
  inner.set(userId, (inner.get(userId) ?? 0) + cents);
  balances.set(coupleId, inner);
}

/**
 * `S_origen_fórmula` de cada usuario en cada espacio: Σ gastos del espacio que pagó − Σ sus
 * partes (sin partes: a partes iguales entre los activos actuales) + Σ liquidaciones
 * `CONFIRMED` que pagó − Σ las que recibió. Todos los usuarios con pertenencia al espacio
 * aparecen, aunque su saldo sea 0.
 */
export function sourceFormulaBalances(snapshot: SourceSnapshot): Balances {
  const balances: Balances = new Map();
  for (const membership of snapshot.memberships) add(balances, membership.groupId, membership.userId, 0);
  const active = activeMembersByCouple(snapshot);
  const splitsByExpense = new Map<string, Array<{ userId: string; amount: number }>>();
  for (const split of snapshot.splits) {
    const list = splitsByExpense.get(split.expenseId) ?? [];
    list.push(split);
    splitsByExpense.set(split.expenseId, list);
  }
  for (const expense of snapshot.expenses) {
    if (!expense.coupleId) continue;
    add(balances, expense.coupleId, expense.paidById, expense.amount);
    const splits = splitsByExpense.get(expense.id) ?? [];
    if (splits.length > 0) {
      for (const split of splits) add(balances, expense.coupleId, split.userId, -split.amount);
    } else {
      for (const [userId, share] of killbillEqualShares(expense.amount, active.get(expense.coupleId) ?? [])) add(balances, expense.coupleId, userId, -share);
    }
  }
  for (const settlement of snapshot.settlements) {
    if (settlement.status !== "CONFIRMED") continue;
    add(balances, settlement.coupleId, settlement.fromUserId, settlement.amount);
    add(balances, settlement.coupleId, settlement.toUserId, -settlement.amount);
  }
  return balances;
}

/** `S_origen_libro`: Σ `LedgerEntry.amount` de la cuenta de cada usuario en cada espacio. */
export function sourceLedgerBalances(snapshot: SourceSnapshot): Balances {
  const balances: Balances = new Map();
  for (const row of snapshot.ledgerBalances) add(balances, row.groupId, row.userId, row.amount);
  return balances;
}

/** Diferencias fórmula ≠ libro en el origen (control P-07, `B-LEDGER-DRIFT`). */
export function ledgerDrift(snapshot: SourceSnapshot): Array<{ coupleId: string; userId: string; formula: number; ledger: number }> {
  const formula = sourceFormulaBalances(snapshot);
  const ledger = sourceLedgerBalances(snapshot);
  const drift: Array<{ coupleId: string; userId: string; formula: number; ledger: number }> = [];
  const couples = new Set([...formula.keys(), ...ledger.keys()]);
  for (const coupleId of couples) {
    const users = new Set([...(formula.get(coupleId)?.keys() ?? []), ...(ledger.get(coupleId)?.keys() ?? [])]);
    for (const userId of users) {
      const f = formula.get(coupleId)?.get(userId) ?? 0;
      const l = ledger.get(coupleId)?.get(userId) ?? 0;
      if (f !== l) drift.push({ coupleId, userId, formula: f, ledger: l });
    }
  }
  return drift.sort((a, b) => a.coupleId.localeCompare(b.coupleId) || a.userId.localeCompare(b.userId));
}
