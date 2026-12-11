import { useLocale, useTranslations } from "use-intl";
import { percentChange } from "@fogarr/module-expenses/domain/analytics";
import type { AnalyticsSummary, Category } from "@fogarr/module-expenses/domain/types";
import { Text } from "@/ui";
import { useMoney } from "./format";

/**
 * «Resumen del mes» (RF-GAS-56) en el widget y en el inicio de Gastos: total del mes en curso,
 * categoría principal y variación respecto al mes anterior. Son los datos de
 * `contract.expenses.analytics.summary`, los mismos que el widget de la web; aquí no se suma
 * nada (la variación sale de `percentChange` del paquete). La variación lleva flecha y texto:
 * no depende del color.
 */
export function MonthSummaryView({ summary, categories, testID }: { summary: Pick<AnalyticsSummary, "month" | "currency">; categories: readonly Pick<Category, "id" | "name">[]; testID: string }) {
  const t = useTranslations();
  const locale = useLocale();
  const { money } = useMoney();
  const { month, currency } = summary;
  const [year, monthNumber] = month.month.split("-").map(Number);
  const monthName = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1)));
  const topCategory = month.topCategoryId ? categories.find((category) => category.id === month.topCategoryId) : undefined;
  const change = percentChange(month.totalCents, month.previousTotalCents);
  const variation = change === null ? t("expenses.widgets.noPrevious") : change === 0 ? t("expenses.widgets.same") : change > 0 ? t("expenses.widgets.up", { percent: change }) : t("expenses.widgets.down", { percent: -change });
  return (
    <>
      <Text variant="muted">{t("expenses.widgets.monthTotal", { month: monthName })}</Text>
      <Text variant="title" testID={testID}>
        {money(month.totalCents, currency)}
      </Text>
      {month.count === 0 ? (
        <Text variant="muted" testID={`${testID}-empty`}>
          {t("expenses.widgets.noExpenses")}
        </Text>
      ) : topCategory ? (
        <Text testID={`${testID}-category`}>{t("expenses.widgets.topCategory", { name: topCategory.name })}</Text>
      ) : null}
      <Text variant="muted" testID={`${testID}-change`}>
        {variation}
      </Text>
    </>
  );
}
