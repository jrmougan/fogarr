import { useState } from "react";
import { View } from "react-native";
import { Stack } from "expo-router";
import { useLocale, useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useBudgets } from "@fogarr/module-expenses/client/use-budgets";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { addMonths, BUDGET_STATUSES, budgetProgress } from "@fogarr/module-expenses/domain/budgets";
import { openInBrowser, useConnection, webUrl } from "@/core/auth";
import { useOnline } from "@/core/cache";
import { useHouseholdId } from "@/core/household";
import { Button, Card, Screen, Text, useTheme } from "@/ui";
import { errorMessage } from "../components/errors";
import { useMoney } from "../components/format";
import { OfflineNotice } from "../components/offline-notice";

const KNOWN_STATUSES: readonly string[] = BUDGET_STATUSES;
// El semáforo no depende solo del color: cada estado lleva además su símbolo y su texto.
const STATUS_MARK: Record<string, string> = { OK: "✓", WARNING: "!", OVER: "✕" };

/** «diciembre de 2026» a partir de "2026-12", en el idioma de la interfaz. */
function monthName(month: string, locale: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const text = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1)));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Presupuestos (`/h/{id}/expenses/budgets`, RF-GAS-48 y RF-GAS-49) en la aplicación: SOLO
 * LECTURA en el MVP. El mes elegido con sus flechas, cada categoría con presupuesto (lo gastado,
 * el límite, el porcentaje y el semáforo, tal como los da el servidor con
 * `contract.expenses.budgets.list`) y el resto en «Sin presupuesto». Fijar, cambiar o quitar un
 * presupuesto se hace en la web («Cambiar en la web»). Sin conexión enseña lo último guardado.
 */
export default function BudgetsScreen() {
  const t = useTranslations();
  const locale = useLocale();
  const { colors, radii, spacing } = useTheme();
  const { money } = useMoney();
  const householdId = useHouseholdId();
  const online = useOnline();
  const { server } = useConnection();
  const household = useHousehold(householdId);
  const [month, setMonth] = useState<string | undefined>(undefined);
  const budgets = useBudgets(householdId, month);
  const categories = useCategories(householdId);

  const data = budgets.data;
  const currency = household.data?.currency ?? "EUR";
  const byId = new Map((categories.data?.items ?? []).map((category) => [category.id, category]));
  const manages = household.data?.status === "ACTIVE" && household.data.permissions.includes("expenses.budget.manage");
  const shown = data?.month ?? month;
  const isCurrent = data ? data.month === data.currentMonth : false;
  // Mientras llega otro mes se sigue viendo el anterior (`keepPreviousData`): las flechas parten
  // del mes que se ve, y volver al mes en curso es no pedir ninguno (lo decide el servidor).
  const go = (next: string) => setMonth(data && next === data.currentMonth ? undefined : next);
  const statusColor = (status: string | null) => (status === "OVER" ? colors.danger : status === "OK" ? colors.success : status === "WARNING" ? colors.primary : colors.textMuted);
  const webTarget = server ? webUrl(server.url, `/h/${householdId}/expenses/budgets`) : null;

  return (
    <Screen>
      <Stack.Screen options={{ title: t("expenses.nav.budgets"), headerBackTitle: t("expenses.detail.back") }} />
      <OfflineNotice online={online} updatedAt={budgets.dataUpdatedAt > 0 ? budgets.dataUpdatedAt : null} />

      {shown ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }} testID="budget-month-nav">
          <Button label="←" variant="secondary" onPress={() => go(addMonths(shown, -1))} testID="budget-previous" />
          <Text variant="heading" style={{ flex: 1, textAlign: "center" }} accessibilityLiveRegion="polite" testID="budget-month">
            {monthName(shown, locale)}
          </Text>
          <Button label="→" variant="secondary" onPress={() => go(addMonths(shown, 1))} testID="budget-next" />
        </View>
      ) : null}
      {data && !isCurrent ? <Button label={t("expenses.budgets.currentMonth")} variant="secondary" onPress={() => go(data.currentMonth)} testID="budget-current" /> : null}

      {budgets.isPending ? <Text variant="muted">{online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text> : null}
      {budgets.isError && !data ? (
        <Card>
          <Text variant="danger">{t("expenses.budgets.loadError")}</Text>
          <Text variant="muted">{errorMessage(t, budgets.error)}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void budgets.refetch()} />
        </Card>
      ) : null}

      {data ? (
        <>
          <Card>
            {data.items.length === 0 ? (
              <Text variant="muted" testID="budgets-empty">
                {t("expenses.budgets.empty")}
              </Text>
            ) : null}
            <View style={{ gap: spacing.md }} testID="budgets-list">
              {data.items.map((item) => {
                const category = byId.get(item.budget.categoryId);
                const name = category?.name ?? "—";
                const status = KNOWN_STATUSES.includes(item.status) ? item.status : null;
                const color = statusColor(status);
                // Solo el ancho de la barra (recortado a 100); porcentaje y semáforo, los del servidor.
                const { barPercent } = budgetProgress(item.spentCents, item.budget.amountCents);
                return (
                  <View key={item.budget.id} style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border }} testID={`budget-${item.budget.categoryId}`}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                      {category?.emoji ? <Text accessibilityElementsHidden importantForAccessibility="no">{category.emoji}</Text> : null}
                      <Text style={{ flex: 1, fontWeight: "600" }} numberOfLines={1}>
                        {name}
                      </Text>
                      <Text style={{ color, fontWeight: "600", fontVariant: ["tabular-nums"] }} testID={`budget-percent-${item.budget.categoryId}`}>
                        {`${status ? STATUS_MARK[status] : "?"} ${t("expenses.budgets.percent", { percent: item.percentage })}`}
                      </Text>
                    </View>
                    <View
                      accessible
                      accessibilityRole="progressbar"
                      accessibilityLabel={t("expenses.budgets.progressOf", { name })}
                      accessibilityValue={{ min: 0, max: 100, now: barPercent }}
                      style={{ height: 10, borderRadius: radii.sm, backgroundColor: colors.border, overflow: "hidden" }}
                    >
                      <View style={{ width: `${barPercent}%`, height: "100%", backgroundColor: color }} />
                    </View>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.sm }}>
                      <Text variant="muted" style={{ fontVariant: ["tabular-nums"] }} testID={`budget-spent-${item.budget.categoryId}`}>
                        {t("expenses.budgets.spentOf", { spent: money(item.spentCents, currency), limit: money(item.budget.amountCents, currency) })}
                      </Text>
                      <Text variant="muted" style={{ color }} testID={`budget-status-${item.budget.categoryId}`}>
                        {status ? t(`expenses.budgets.status.${status}`) : t("expenses.budgets.unknownStatus")}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          </Card>

          {data.unbudgeted.length > 0 ? (
            <Card title={t("expenses.budgets.unbudgeted")}>
              <View style={{ gap: spacing.sm }} testID="unbudgeted-list">
                {data.unbudgeted.map((row) => {
                  const category = byId.get(row.categoryId);
                  return (
                    <View key={row.categoryId} style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }} testID={`unbudgeted-${row.categoryId}`}>
                      {category?.emoji ? <Text accessibilityElementsHidden importantForAccessibility="no">{category.emoji}</Text> : null}
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text numberOfLines={1}>{category?.name ?? "—"}</Text>
                        <Text variant="muted" style={{ fontVariant: ["tabular-nums"] }}>
                          {t("expenses.budgets.unbudgetedSpent", { spent: money(row.spentCents, currency) })}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </View>
            </Card>
          ) : null}

          {manages ? (
            <View style={{ gap: spacing.sm }}>
              <Text variant="muted">{t("expenses.app.budgetsInWeb")}</Text>
              {webTarget ? <Button label={t("expenses.app.budgetsOpenWeb")} variant="secondary" onPress={() => void openInBrowser(webTarget)} testID="budgets-open-web" /> : null}
            </View>
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
