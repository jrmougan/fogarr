// Fase 1: control previo BLOQUEANTE sobre el origen (apartado 8.5). Funciones puras: con un
// solo bloqueante la importación se detiene con código 1 sin escribir nada. Los avisos
// (`A-…`) los produce el plan (`plan.ts`), que es quien toma cada decisión.
import { sumCents } from "@fogarr/core/lib/money";
import { AnomalyLog } from "./anomalies";
import { activeMembersByCouple, ledgerDrift } from "./balances";
import { keepsEmail } from "./fogarr-changes";
import type { Anomaly, SourceSnapshot, TargetFacts } from "./types";

/** Valores de enumerado que la herramienta sabe traducir (los del esquema de killbill). */
const ENUMS = {
  coupleType: ["COUPLE", "GROUP", "EPHEMERAL"],
  coupleStatus: ["ACTIVE", "SETTLING", "ARCHIVED"],
  role: ["OWNER", "ADMIN", "MEMBER", "GUEST"],
  memberStatus: ["ACTIVE", "LEFT", "REMOVED"],
  settlementStatus: ["PENDING", "CONFIRMED", "REJECTED"],
  method: ["CASH", "BIZUM", "TRANSFER"],
  interval: ["weekly", "monthly", "yearly"],
} as const;

const BCRYPT = /^\$2[aby]\$/;

/** Correo tal como se compara y se guarda: sin espacios y en minúsculas (apartado 4.2). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface PreflightOptions {
  acceptSourceDrift: boolean;
  /** Cuentas borradas en fogarr: su correo puede ser ya el de una cuenta nueva, y no se importan. */
  deletedUsers?: ReadonlySet<string>;
}

export function runPreflight(snapshot: SourceSnapshot, facts: TargetFacts, options: PreflightOptions = { acceptSourceDrift: false }): Anomaly[] {
  const log = new AnomalyLog();
  const users = new Map(snapshot.users.map((user) => [user.id, user]));
  const couples = new Set(snapshot.couples.map((couple) => couple.id));
  const expenses = new Map(snapshot.expenses.map((expense) => [expense.id, expense]));
  const isGuest = (userId: string | null) => (userId ? users.get(userId)?.isGuest === true : false);

  // --- Formato de los importes (B-AMOUNT-FORMAT): un importe que no es un entero de céntimos.
  const amounts: Array<[string, number]> = [
    ...snapshot.expenses.map((row) => [row.id, row.amount] as [string, number]),
    ...snapshot.splits.map((row) => [row.id, row.amount] as [string, number]),
    ...snapshot.settlements.map((row) => [row.id, row.amount] as [string, number]),
    ...snapshot.budgets.map((row) => [row.id, row.amount] as [string, number]),
    ...snapshot.series.map((row) => [row.id, row.amount] as [string, number]),
    ...snapshot.lineItems.flatMap((row) => [[row.id, row.unitPrice] as [string, number], [row.id, row.lineTotal] as [string, number]]),
  ];
  for (const [id, amount] of amounts) if (!Number.isSafeInteger(amount)) log.add("B-AMOUNT-FORMAT", id);

  // --- Enumerados (B-ENUM) y espacios INDIVIDUAL (B-SPACE-INDIVIDUAL).
  for (const couple of snapshot.couples) {
    if (couple.type === "INDIVIDUAL") log.add("B-SPACE-INDIVIDUAL", couple.id);
    else if (!(ENUMS.coupleType as readonly string[]).includes(couple.type)) log.add("B-ENUM", couple.id, { table: "Couple", column: "type", value: couple.type });
    if (!(ENUMS.coupleStatus as readonly string[]).includes(couple.status)) log.add("B-ENUM", couple.id, { table: "Couple", column: "status", value: couple.status });
  }
  for (const membership of snapshot.memberships) {
    if (!(ENUMS.role as readonly string[]).includes(membership.role)) log.add("B-ENUM", membership.id, { table: "Membership", column: "role", value: membership.role });
    if (!(ENUMS.memberStatus as readonly string[]).includes(membership.status)) log.add("B-ENUM", membership.id, { table: "Membership", column: "status", value: membership.status });
    if (!users.has(membership.userId) || !couples.has(membership.groupId)) log.add("B-FK", membership.id, { table: "Membership" });
  }
  for (const settlement of snapshot.settlements) {
    if (!(ENUMS.settlementStatus as readonly string[]).includes(settlement.status)) log.add("B-ENUM", settlement.id, { table: "Settlement", column: "status", value: settlement.status });
    if (!(ENUMS.method as readonly string[]).includes(settlement.method)) log.add("B-ENUM", settlement.id, { table: "Settlement", column: "method", value: settlement.method });
  }
  for (const series of snapshot.series) {
    if (!(ENUMS.interval as readonly string[]).includes(series.interval)) log.add("B-ENUM", series.id, { table: "RecurringSeries", column: "interval", value: series.interval });
  }

  // --- Usuarios: correos, hashes y administrador.
  const byEmail = new Map<string, string>();
  for (const user of snapshot.users) {
    if (user.password !== null && !BCRYPT.test(user.password)) log.add("B-HASH-FORMAT", user.id);
    if (!user.email) continue;
    const email = normalizeEmail(user.email);
    const previous = byEmail.get(email);
    if (previous !== undefined) {
      log.add("B-EMAIL-DUP", previous);
      log.add("B-EMAIL-DUP", user.id);
    } else {
      byEmail.set(email, user.id);
    }
    // El de killbill es de otra cuenta de fogarr. Si esta persona conserva allí el suyo, no se escribe y no choca.
    const existing = facts.existingEmails.get(email);
    if (existing === undefined || existing === user.id || options.deletedUsers?.has(user.id)) continue;
    const account = facts.existingAccounts.get(user.id);
    if (!account || !keepsEmail({ email, emailVerified: true }, account, facts.previousState)) log.add("B-TARGET-USER", user.id);
  }
  if (!snapshot.users.some((user) => user.isAdmin && !user.isGuest)) log.add("B-NO-ADMIN", "instancia");

  // --- Moneda (B-CURRENCY).
  const money = [...snapshot.expenses, ...snapshot.settlements, ...snapshot.budgets, ...snapshot.series];
  for (const row of money) if (row.currency !== "EUR" || row.minorUnit !== 2) log.add("B-CURRENCY", row.id);

  // --- Gastos y partes.
  const splitsByExpense = new Map<string, Array<{ id: string; userId: string; amount: number }>>();
  for (const split of snapshot.splits) {
    if (split.amount < 0) log.add("B-SPLIT-NEGATIVE", split.id, { expense: split.expenseId });
    if (!users.has(split.userId) || !expenses.has(split.expenseId)) log.add("B-FK", split.id, { table: "Split" });
    const list = splitsByExpense.get(split.expenseId) ?? [];
    if (list.some((other) => other.userId === split.userId)) log.add("B-SPLIT-DUP", split.expenseId);
    list.push(split);
    splitsByExpense.set(split.expenseId, list);
  }
  const active = activeMembersByCouple(snapshot);
  for (const expense of snapshot.expenses) {
    if (expense.amount <= 0) log.add("B-EXPENSE-AMOUNT", expense.id);
    if (!users.has(expense.paidById) || !users.has(expense.ownerId) || (expense.coupleId !== null && !couples.has(expense.coupleId))) {
      log.add("B-FK", expense.id, { table: "Expense" });
    }
    if (expense.coupleId === null) {
      if (isGuest(expense.ownerId)) log.add("B-GUEST-PERSONAL", expense.id, { table: "Expense" });
      continue;
    }
    const splits = splitsByExpense.get(expense.id);
    if (splits && splits.length > 0) {
      if (Number.isSafeInteger(expense.amount) && splits.every((split) => Number.isSafeInteger(split.amount)) && sumCents(splits.map((split) => split.amount)) !== expense.amount) {
        log.add("B-SPLIT-SUM", expense.id);
      }
    } else if ((active.get(expense.coupleId) ?? []).length === 0) {
      // Sin partes y sin miembros activos entre los que repartir: killbill tampoco puede asentarlo.
      log.add("B-SPLIT-SUM", expense.id, { reason: "sin partes ni miembros activos" });
    }
  }
  for (const line of snapshot.lineItems) if (!expenses.has(line.expenseId)) log.add("B-FK", line.id, { table: "ReceiptLineItem" });

  // --- Liquidaciones.
  for (const settlement of snapshot.settlements) {
    if (settlement.amount < 0) log.add("B-SETTLEMENT-AMOUNT", settlement.id);
    if (settlement.amount !== 0 && settlement.fromUserId === settlement.toUserId) log.add("B-SETTLEMENT-SELF", settlement.id);
    if (!users.has(settlement.fromUserId) || !users.has(settlement.toUserId) || !couples.has(settlement.coupleId)) log.add("B-FK", settlement.id, { table: "Settlement" });
  }

  // --- Datos personales de invitados (B-GUEST-PERSONAL): `ownerId` sin columna de grupo.
  const personal: Array<[string, string, string | null, string | null]> = [
    ...snapshot.categories.map((row) => ["Category", row.id, row.groupId, row.ownerId] as [string, string, string | null, string | null]),
    ...snapshot.tags.map((row) => ["Tag", row.id, row.coupleId, row.ownerId] as [string, string, string | null, string | null]),
    ...snapshot.budgets.map((row) => ["Budget", row.id, row.coupleId, row.ownerId] as [string, string, string | null, string | null]),
    ...snapshot.series.map((row) => ["RecurringSeries", row.id, row.coupleId, row.ownerId] as [string, string, string | null, string | null]),
    ...snapshot.lists.map((row) => ["ShoppingList", row.id, row.groupId, row.ownerId] as [string, string, string | null, string | null]),
  ];
  for (const [table, id, groupId, ownerId] of personal) {
    if (groupId === null && isGuest(ownerId)) log.add("B-GUEST-PERSONAL", id, { table });
  }

  // --- Categorías de sistema que se usan y no existen en fogarr (B-SYSCAT-MISSING).
  const categories = new Map(snapshot.categories.map((category) => [category.id, category]));
  const usedSystemKeys = new Set<string>(["other"]);
  for (const categoryId of [...snapshot.expenses.map((row) => row.categoryId), ...snapshot.budgets.map((row) => row.categoryId), ...snapshot.series.map((row) => row.categoryId)]) {
    const category = categoryId ? categories.get(categoryId) : undefined;
    if (category && isSystemCategory(category)) usedSystemKeys.add(category.key);
  }
  for (const key of usedSystemKeys) if (!facts.systemCategories.has(key)) log.add("B-SYSCAT-MISSING", key);

  // --- P-07: el libro de killbill cuadra con su fórmula (B-LEDGER-DRIFT).
  for (const drift of ledgerDrift(snapshot)) {
    log.add("B-LEDGER-DRIFT", `${drift.coupleId}/${drift.userId}`, { household: drift.coupleId, user: drift.userId, formula: drift.formula, ledger: drift.ledger }, options.acceptSourceDrift ? "warning" : "blocker");
  }

  return log.list();
}

/** Categoría de sistema de killbill: `isSystem` y sin grupo ni dueño (apartado 4.4). */
export function isSystemCategory(category: { isSystem: boolean; groupId: string | null; ownerId: string | null }): boolean {
  return category.isSystem && category.groupId === null && category.ownerId === null;
}
