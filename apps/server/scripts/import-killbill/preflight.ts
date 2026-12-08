// Fase 1: control previo sobre el origen (apartado 8.5). Funciones puras.
import { sumCents } from "@fogarr/core/lib/money";
import type { Anomaly, SourceSnapshot } from "./types";

function anomaly(code: string, ids: string[]): Anomaly[] {
  if (ids.length === 0) return [];
  return [{ code, severity: code.startsWith("B-") ? "blocker" : "warning", count: ids.length, ids }];
}

/**
 * Controles implementados: B-SPLIT-SUM, B-SPLIT-NEGATIVE, B-CURRENCY y B-FK (parcial).
 *
 * TODO(import): B-EMAIL-DUP, B-TARGET-USER, B-SYSCAT-MISSING, B-HASH-FORMAT, B-NO-ADMIN,
 * B-SPACE-INDIVIDUAL, B-LEDGER-DRIFT (con `--accept-source-drift`) y todos los avisos `A-…`.
 */
export function runPreflight(snapshot: SourceSnapshot): Anomaly[] {
  const users = new Set(snapshot.userIds);
  const expenses = new Map(snapshot.expenses.map((expense) => [expense.id, expense]));
  const splitsByExpense = new Map<string, number[]>();
  for (const split of snapshot.splits) {
    const amounts = splitsByExpense.get(split.expenseId) ?? [];
    amounts.push(split.amount);
    splitsByExpense.set(split.expenseId, amounts);
  }

  const splitSum = snapshot.expenses
    .filter((expense) => {
      const amounts = splitsByExpense.get(expense.id);
      return amounts !== undefined && sumCents(amounts) !== expense.amount;
    })
    .map((expense) => expense.id);
  const negative = snapshot.splits.filter((split) => split.amount < 0).map((split) => split.id);
  const currency = snapshot.expenses
    .filter((expense) => expense.currency !== "EUR" || expense.minorUnit !== 2)
    .map((expense) => expense.id);
  const brokenKeys = [
    ...snapshot.expenses.filter((expense) => !users.has(expense.paidById)).map((expense) => expense.id),
    ...snapshot.splits
      .filter((split) => !users.has(split.userId) || !expenses.has(split.expenseId))
      .map((split) => split.id),
  ];

  return [
    ...anomaly("B-SPLIT-SUM", splitSum),
    ...anomaly("B-SPLIT-NEGATIVE", negative),
    ...anomaly("B-CURRENCY", currency),
    ...anomaly("B-FK", brokenKeys),
  ];
}

export function hasBlockers(anomalies: readonly Anomaly[]): boolean {
  return anomalies.some((item) => item.severity === "blocker");
}
