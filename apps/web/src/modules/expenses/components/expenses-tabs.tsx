import { Link } from "@tanstack/react-router";
import { useTranslations } from "use-intl";
import { can, type HouseholdView } from "@/core/household";
import { keepActiveInView } from "@/ui";
import { SettlingNotice } from "./settling-notice";

const tabClass =
  "flex min-h-11 items-center rounded-card px-3 text-sm whitespace-nowrap text-muted hover:bg-surface hover:text-text data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-primary";

/**
 * Cabecera común de las pantallas de Gastos: las pestañas y, debajo, el aviso de hogar
 * «saldando cuentas» (RF-GAS-09), que así sale en todas ellas.
 */
export function ExpensesTabs({ household }: { household: HouseholdView }) {
  return (
    <>
      <TabsNav household={household} />
      <SettlingNotice household={household} />
    </>
  );
}

/**
 * Navegación entre las pantallas de Gastos, según los permisos del miembro (solo oculta
 * enlaces). En el hogar personal no hay saldos ni pagos (RF-GAS-03).
 */
function TabsNav({ household }: { household: HouseholdView }) {
  const t = useTranslations();
  const params = { householdId: household.id };
  const shared = household.type !== "PERSONAL";
  return (
    <nav ref={keepActiveInView} aria-label={t("expenses.module.name")} className="flex gap-1 overflow-x-auto" data-testid="expenses-tabs">
      <Link to="/h/$householdId/expenses" params={params} activeOptions={{ exact: true, includeSearch: false }} className={tabClass}>
        {t("expenses.nav.home")}
      </Link>
      {shared && can(household, "expenses.balance.read") ? (
        <Link to="/h/$householdId/expenses/balances" params={params} className={tabClass}>
          {t("expenses.nav.balances")}
        </Link>
      ) : null}
      {shared && can(household, "expenses.settlement.read") ? (
        <Link to="/h/$householdId/expenses/settlements" params={params} className={tabClass}>
          {t("expenses.nav.settlements")}
        </Link>
      ) : null}
      {can(household, "expenses.budget.read") ? (
        <Link to="/h/$householdId/expenses/budgets" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("expenses.nav.budgets")}
        </Link>
      ) : null}
      {household.type !== "EPHEMERAL" && can(household, "expenses.recurring.read") ? (
        <Link to="/h/$householdId/expenses/recurring" params={params} className={tabClass}>
          {t("expenses.nav.recurring")}
        </Link>
      ) : null}
      {can(household, "expenses.analytics.read") ? (
        <Link to="/h/$householdId/expenses/analytics" params={params} activeOptions={{ includeSearch: false }} className={tabClass}>
          {t("expenses.nav.analytics")}
        </Link>
      ) : null}
      {can(household, "expenses.category.read") ? (
        <Link to="/h/$householdId/expenses/categories" params={params} className={tabClass}>
          {t("expenses.nav.categories")}
        </Link>
      ) : null}
      {can(household, "expenses.tag.read") ? (
        <Link to="/h/$householdId/expenses/tags" params={params} className={tabClass}>
          {t("expenses.nav.tags")}
        </Link>
      ) : null}
      {household.status === "ACTIVE" && can(household, "expenses.import.run") ? (
        <Link to="/h/$householdId/expenses/import" params={params} className={tabClass}>
          {t("expenses.nav.import")}
        </Link>
      ) : null}
      {can(household, "expenses.export.run") ? (
        <Link to="/h/$householdId/expenses/export" params={params} className={tabClass}>
          {t("expenses.nav.export")}
        </Link>
      ) : null}
      {can(household, "expenses.settings.manage") ? (
        <Link to="/h/$householdId/expenses/settings" params={params} className={tabClass}>
          {t("expenses.settings.tab")}
        </Link>
      ) : null}
    </nav>
  );
}
