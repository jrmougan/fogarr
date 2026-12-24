import { DEFAULT_LOCALE, isLocale } from "@fogarr/core/i18n";
import { roleAtLeast } from "@fogarr/core/kernel";
import { formatPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { formatMoney } from "@fogarr/core/lib/money";
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import { monthOf, monthStart, reachedAlerts } from "@fogarr/module-expenses/domain/budgets";
import type { TenantDb } from "@/core/db";
import { forEachHousehold } from "@/core/jobs";
import { logger, type EventDelivery, type EventHandler, type JobHandler } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { loadBudgetMonth } from "./budgets.service";

// Avisos de presupuesto (docs/spec/02-gastos.md, RF-GAS-50 CA2 y apartado 8.4). No mira qué cambió:
// repasa todos los presupuestos del mes en curso, así que vale para cualquier evento y se puede repetir.

interface AlertSource {
  householdId: string;
  db: TenantDb;
  now: Date;
}

const READ_ROLE = expensesDescriptor.permissions.find((permission) => permission.key === "expenses.budget.read")?.minRole ?? "OWNER";

/**
 * Avisa de los porcentajes recién alcanzados y devuelve cuántos avisos distintos salen.
 *
 * `expenses_budget_alert` decide quién avisa: solo quien inserta la fila de un porcentaje. Una entrega
 * simultánea espera en su clave única y no inserta nada; si ésta se deshace, la otra avisa. Un salto que
 * pasa del 80 % y del 100 % a la vez reclama los dos y avisa solo del mayor.
 */
export async function alertBudgets(source: AlertSource): Promise<number> {
  return source.db.transaction(async (tx) => {
    const household = await tx.selectFrom("core_household").select(["status", "timezone", "currency", "locale"]).executeTakeFirst();
    if (household?.status !== "ACTIVE") return 0;
    const month = monthOf(todayIn(household.timezone, source.now));
    const reached = (await loadBudgetMonth(tx, month)).flatMap(({ category, rule, spentCents }) => {
      const percents = rule ? reachedAlerts(spentCents, rule.amountCents) : [];
      return rule && percents.length > 0 ? [{ category, rule, spentCents, percents }] : [];
    });
    if (reached.length === 0) return 0;

    const claimed = await tx
      .insertInto("expenses_budget_alert")
      .values(
        reached
          // Siempre en el mismo orden: dos entregas a la vez se esperan, no se interbloquean.
          .sort((a, b) => (a.category.id < b.category.id ? -1 : 1))
          .flatMap(({ category, percents }) => percents.map((percent) => ({ id: createId(), categoryId: category.id, month: monthStart(month), percent, createdAt: source.now }))),
      )
      .onConflict((conflict) => conflict.columns(["householdId", "categoryId", "month", "percent"]).doNothing())
      .returning(["categoryId", "percent"])
      .execute();
    if (claimed.length === 0) return 0;

    const members = await tx.selectFrom("core_member").select(["id", "role"]).where("status", "=", "ACTIVE").execute();
    const recipients = members.filter((member) => roleAtLeast(member.role, READ_ROLE)).map((member) => member.id);
    const locale = isLocale(household.locale) ? household.locale : DEFAULT_LOCALE;
    let sent = 0;
    for (const { category, rule, spentCents, percents } of reached) {
      const percent = Math.max(...percents);
      if (!claimed.some((alert) => alert.categoryId === category.id && alert.percent === percent)) continue;
      await notifyFrom(
        { householdId: source.householdId, db: tx, actorMemberId: null, now: source.now },
        {
          type: "expenses.budget.thresholdReached",
          // También quien apuntó el gasto: el presupuesto es de todos. Quien no tiene cuenta o acceso al módulo lo descarta `notifyFrom`.
          recipients,
          titleKey: "expenses.notifications.budgetThresholdReached.title",
          bodyKey: "expenses.notifications.budgetThresholdReached.body",
          params: {
            percent,
            category: category.isSystem ? { i18n: `expenses.systemCategory.${category.key}` } : (category.name ?? category.key),
            spent: formatMoney(spentCents, household.currency, locale),
            limit: formatMoney(rule.amountCents, household.currency, locale),
            month: formatPlainDate(monthStart(month), locale, { month: "long" }),
          },
          ref: { moduleId: "expenses", entityType: "budget", entityId: rule.id },
          dedupeKey: `expenses.budget:${category.id}:${month}:${percent}`,
        },
      );
      sent += 1;
    }
    return sent;
  });
}

/** Suscriptor de todo lo que puede cambiar lo gastado o el límite (`manifest.consumes`, modo `job`). */
export const onBudgetAffected: EventHandler = async (delivery: EventDelivery) => {
  await alertBudgets(delivery);
};

/** Trabajo diario `expenses.budgets.sweep`: lo que se alcanzó sin que ningún evento lo dijera. */
export const sweepBudgetAlerts: JobHandler = async (_payload, run) => {
  let sent = 0;
  await forEachHousehold("expenses", { now: run.now, signal: run.signal }, async (scope) => {
    sent += await alertBudgets(scope);
  });
  if (sent > 0) logger.info({ job: "expenses.budgets.sweep", sent }, "avisos de presupuesto enviados");
};
