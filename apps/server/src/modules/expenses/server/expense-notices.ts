import { DEFAULT_LOCALE, isLocale } from "@fogarr/core/i18n";
import type { EntityRef } from "@fogarr/core/kernel";
import { zonedInstant, type PlainDate } from "@fogarr/core/lib/dates";
import { formatMoney } from "@fogarr/core/lib/money";
import type { TenantDb } from "@/core/db";
import type { HouseholdJobScope } from "@/core/jobs";
import type { HouseholdContext } from "@/core/kernel";
import { notify, notifyFrom } from "@/core/notifications";
import type { ExpenseShares } from "./expenses.repo";
import { noticeDescription } from "./notice-description";

// Avisos de que hay un gasto nuevo (docs/spec/02-gastos.md, RF-GAS-60 CA5 y CA6): el que apunta una
// persona y el que crea una serie. Comparten tipo, y con él la fila «Gastos nuevos» de las preferencias
// y la cancelación al borrar el gasto.

export const CREATED_NOTICE = "expenses.expense.created";

/** Hora del hogar desde la que sale el aviso de un gasto recurrente: el trabajo lo crea de madrugada. */
const RECURRED_NOTICE_TIME = "09:00";

interface NoticedExpense {
  id: string;
  description: string;
  amountCents: number;
  paidByMemberId: string;
  shares: ExpenseShares;
}

const refOf = (expenseId: string): EntityRef => ({ moduleId: "expenses", entityType: "expense", entityId: expenseId });
const dedupeKeyOf = (expenseId: string) => `expenses.expense:${expenseId}:created`;

/** Quien paga o tiene parte en el gasto, propia o como tutor. */
function affectedBy({ paidByMemberId, shares: { parts, charges } }: NoticedExpense): Set<string> {
  return new Set([paidByMemberId, ...parts.filter((part) => part.amountCents !== 0).map((part) => part.memberId), ...charges.filter((charge) => charge.amountCents !== 0).map((charge) => charge.guardianMemberId)]);
}

/** «{nombre} ha apuntado…» a quien le afecta, salvo a quien lo apunta (CA5). */
export async function notifyCreated(ctx: HouseholdContext, tx: TenantDb, expense: NoticedExpense): Promise<void> {
  const affected = affectedBy(expense);
  affected.delete(ctx.member.id);
  await notify(
    ctx,
    {
      type: CREATED_NOTICE,
      recipients: [...affected],
      titleKey: "expenses.notifications.expenseCreated.title",
      bodyKey: "expenses.notifications.expenseCreated.body",
      params: { name: { member: ctx.member.id }, amount: formatMoney(expense.amountCents, ctx.household.currency, ctx.household.locale), description: noticeDescription(expense.description) },
      ref: refOf(expense.id),
      dedupeKey: dedupeKeyOf(expense.id),
    },
    { tx },
  );
}

/** Lo que le toca a alguien del gasto: su parte y lo que se le carga como tutor. */
function shareOf(memberId: string, { parts, charges }: ExpenseShares): number {
  const own = parts.filter((part) => part.memberId === memberId).reduce((sum, part) => sum + part.amountCents, 0);
  return charges.filter((charge) => charge.guardianMemberId === memberId).reduce((sum, charge) => sum + charge.amountCents, own);
}

/** El gasto que ha creado una serie, a todos los que les afecta y con la parte de cada uno: hoy no lo ha apuntado nadie (CA6). */
export async function notifyRecurred(scope: HouseholdJobScope, tx: TenantDb, expense: NoticedExpense, today: PlainDate): Promise<void> {
  const { currency, timezone } = scope.household;
  const stored = await tx.selectFrom("core_household").select("locale").executeTakeFirstOrThrow();
  const locale = isLocale(stored.locale) ? stored.locale : DEFAULT_LOCALE;
  for (const memberId of affectedBy(expense)) {
    const shareCents = shareOf(memberId, expense.shares);
    // Si es todo suyo, su parte sobra.
    const body = shareCents === expense.amountCents ? "body" : "bodyWithShare";
    await notifyFrom(
      { householdId: scope.householdId, db: tx, actorMemberId: null, now: scope.now },
      {
        type: CREATED_NOTICE,
        recipients: [memberId],
        titleKey: "expenses.notifications.expenseRecurred.title",
        bodyKey: `expenses.notifications.expenseRecurred.${body}`,
        params: { amount: formatMoney(expense.amountCents, currency, locale), share: formatMoney(shareCents, currency, locale), description: noticeDescription(expense.description) },
        ref: refOf(expense.id),
        dedupeKey: dedupeKeyOf(expense.id),
        deliverAfter: zonedInstant(today, RECURRED_NOTICE_TIME, timezone),
      },
    );
  }
}
