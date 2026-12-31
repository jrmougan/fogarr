import { Link } from "@tanstack/react-router";
import { useLocale, useTranslations } from "use-intl";
import { useAnalyticsSummary } from "@fogarr/module-expenses/client/use-analytics";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { percentChange } from "@fogarr/module-expenses/domain/analytics";
import { WidgetError, WidgetLoading } from "@/core/components";
import type { WidgetProps } from "@/core/household";
import { Card } from "@/ui";
import { useMoney } from "../components/use-money";

/**
 * Widget «Resumen del mes» (RF-GAS-56): total del mes en curso, categoría principal y
 * variación respecto al mes anterior. Sale de la misma ruta que la analítica, así que
 * coincide con ella. La variación lleva flecha y texto: no depende del color.
 */
export function MonthSummaryWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { money } = useMoney();
  const summary = useAnalyticsSummary(householdId);
  const categories = useCategories(householdId);
  if (summary.isPending) return <WidgetLoading title={title} />;
  if (summary.isError) return <WidgetError title={title} onRetry={() => void summary.refetch()} />;
  const { month, currency } = summary.data;
  const [year, monthNumber] = month.month.split("-").map(Number);
  const monthName = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1)));
  const topCategory = month.topCategoryId ? categories.data?.items.find((category) => category.id === month.topCategoryId) : undefined;
  const change = percentChange(month.totalCents, month.previousTotalCents);
  const variation = change === null ? t("expenses.widgets.noPrevious") : change === 0 ? t("expenses.widgets.same") : change > 0 ? t("expenses.widgets.up", { percent: change }) : t("expenses.widgets.down", { percent: -change });

  return (
    <Card title={title}>
      <p className="text-sm text-muted">{t("expenses.widgets.monthTotal", { month: monthName })}</p>
      <p className="text-2xl font-semibold tabular-nums" data-testid="widget-month-total">
        {money(month.totalCents, currency)}
      </p>
      {month.count === 0 ? (
        <p className="text-sm text-muted">{t("expenses.widgets.noExpenses")}</p>
      ) : topCategory ? (
        <p className="text-sm" data-testid="widget-month-category">
          {t("expenses.widgets.topCategory", { name: topCategory.name })}
        </p>
      ) : null}
      <p className="text-sm text-muted" data-testid="widget-month-change">
        {variation}
      </p>
      <Link to="/h/$householdId/expenses/analytics" params={{ householdId }} className="flex min-h-11 items-center self-start text-sm text-primary hover:underline">
        {t("expenses.widgets.seeAnalytics")}
      </Link>
    </Card>
  );
}
