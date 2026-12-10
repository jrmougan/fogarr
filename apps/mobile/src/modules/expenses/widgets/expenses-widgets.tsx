import { useMemo } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { useLocale, useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useAnalyticsSummary } from "@fogarr/module-expenses/client/use-analytics";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useExpenses } from "@fogarr/module-expenses/client/use-expenses";
import { usePendingSettlements } from "@fogarr/module-expenses/client/use-settlements";
import { percentChange } from "@fogarr/module-expenses/domain/analytics";
import { useOnline } from "@/core/cache";
import type { WidgetProps } from "@/core/household";
import { Button, Card, Text, useTheme } from "@/ui";
import { ExpenseRow } from "../components/expense-row";
import { useMoney } from "../components/format";
import { SettlementActions } from "../components/settlement-actions";
import { SettlementRow } from "../components/settlement-row";
import { isPersonal, myBalanceCents, pendingForMe } from "../data/view";

// Widgets nativos de Gastos en el panel del hogar (RF-GAS-56): los mismos cuatro que la web,
// con los mismos hooks compartidos. En el hogar personal no hay saldo ni pagos (CA2).

/** Lo que enseña un widget mientras carga o si falla, sin ocupar el panel. */
function Status({ title, pending, failed, onRetry }: { title: string; pending: boolean; failed: boolean; onRetry(): void }) {
  const t = useTranslations();
  const online = useOnline();
  return (
    <Card title={title}>
      {pending ? <Text variant="muted">{online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text> : null}
      {failed ? (
        <>
          <Text variant="danger">{t("expenses.app.widgetError")}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={onRetry} />
        </>
      ) : null}
    </Card>
  );
}

/** «Saldo»: el mío y, si debo, a quién me toca pagar según el plan. */
export function BalanceWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const router = useRouter();
  const { colors } = useTheme();
  const { money } = useMoney();
  const household = useHousehold(householdId);
  const balances = useBalances(householdId);
  if (household.data && isPersonal(household.data)) return null;
  if (!balances.data || !household.data) {
    return <Status title={title} pending={!balances.isError} failed={balances.isError} onRetry={() => void balances.refetch()} />;
  }
  const { members, myDebts, currency } = balances.data;
  const balance = myBalanceCents(balances.data, household.data.member.id);
  const name = (memberId: string) => members.find((member) => member.memberId === memberId)?.displayName ?? "—";
  return (
    <Card title={title}>
      <Text variant="title" style={{ color: balance < 0 ? colors.danger : colors.text }} testID="widget-balance">
        {money(balance, currency)}
      </Text>
      <Text variant="muted">{balance > 0 ? t("expenses.widgets.owedToYou") : balance < 0 ? t("expenses.widgets.youOwe") : t("expenses.widgets.allSettled")}</Text>
      {myDebts.map((payment) => (
        <Text key={payment.toMemberId} variant="muted">
          {t("expenses.widgets.youPay", { to: name(payment.toMemberId), amount: money(payment.amountCents, currency) })}
        </Text>
      ))}
      <Button label={t("expenses.widgets.seeBalances")} variant="secondary" onPress={() => router.push(`/h/${householdId}/expenses/balances`)} />
    </Card>
  );
}

/** «Pagos por confirmar»: los que me toca resolver (con confirmar y rechazar) y los míos que esperan. */
export function PendingSettlementsWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const router = useRouter();
  const online = useOnline();
  const household = useHousehold(householdId);
  const personal = household.data ? isPersonal(household.data) : false;
  const members = useMembers(householdId, { includeInactive: true });
  const pending = usePendingSettlements(householdId, { enabled: household.isSuccess && !personal });
  const names = useMemo(() => new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName])), [members.data]);
  if (personal) return null;
  if (!pending.data || !household.data) {
    return <Status title={title} pending={!pending.isError} failed={pending.isError} onRetry={() => void pending.refetch()} />;
  }
  const me = household.data.member.id;
  const items = pendingForMe(pending.data.items, me);
  return (
    <Card title={title}>
      {items.length === 0 ? <Text variant="muted" testID="widget-pending-empty">{t("expenses.settlements.pendingEmpty")}</Text> : null}
      {items.map((settlement) => (
        <SettlementRow key={settlement.id} settlement={settlement} me={me} name={(id) => names.get(id) ?? "—"} onPress={() => router.push(`/h/${householdId}/expenses/settlements/${settlement.id}`)}>
          <SettlementActions householdId={householdId} settlement={settlement} online={online} only={["confirm", "reject"]} />
        </SettlementRow>
      ))}
      <Button label={t("expenses.widgets.seeBalances")} variant="secondary" onPress={() => router.push(`/h/${householdId}/expenses/balances`)} />
    </Card>
  );
}

/** «Resumen del mes»: total, categoría principal y variación (de la misma ruta que la analítica). */
export function MonthSummaryWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { money } = useMoney();
  const summary = useAnalyticsSummary(householdId);
  const categories = useCategories(householdId);
  if (!summary.data) return <Status title={title} pending={!summary.isError} failed={summary.isError} onRetry={() => void summary.refetch()} />;
  const { month, currency } = summary.data;
  const [year, monthNumber] = month.month.split("-").map(Number);
  const monthName = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(year ?? 1970, (monthNumber ?? 1) - 1, 1)));
  const topCategory = month.topCategoryId ? categories.data?.items.find((category) => category.id === month.topCategoryId) : undefined;
  const change = percentChange(month.totalCents, month.previousTotalCents);
  const variation = change === null ? t("expenses.widgets.noPrevious") : change === 0 ? t("expenses.widgets.same") : change > 0 ? t("expenses.widgets.up", { percent: change }) : t("expenses.widgets.down", { percent: -change });
  return (
    <Card title={title}>
      <Text variant="muted">{t("expenses.widgets.monthTotal", { month: monthName })}</Text>
      <Text variant="title" testID="widget-month-total">
        {money(month.totalCents, currency)}
      </Text>
      {month.count === 0 ? <Text variant="muted">{t("expenses.widgets.noExpenses")}</Text> : topCategory ? <Text>{t("expenses.widgets.topCategory", { name: topCategory.name })}</Text> : null}
      <Text variant="muted">{variation}</Text>
    </Card>
  );
}

/** Gastos que enseña «Últimos gastos». */
export const RECENT_WIDGET_EXPENSES = 5;

/** «Últimos gastos»: los más recientes, con enlace a cada uno (cronología simple, CA1). */
export function RecentExpensesWidget({ householdId, title }: WidgetProps) {
  const t = useTranslations();
  const router = useRouter();
  const { money, date } = useMoney();
  const expenses = useExpenses(householdId, { limit: RECENT_WIDGET_EXPENSES });
  const categories = useCategories(householdId);
  if (!expenses.data) return <Status title={title} pending={!expenses.isError} failed={expenses.isError} onRetry={() => void expenses.refetch()} />;
  const items = expenses.data.items.slice(0, RECENT_WIDGET_EXPENSES);
  return (
    <Card title={title}>
      {items.length === 0 ? <Text variant="muted">{t("expenses.home.empty")}</Text> : null}
      <View testID="widget-recent">
        {items.map((expense) => (
          <ExpenseRow
            key={expense.id}
            description={expense.description}
            amount={money(expense.amountCents, expense.currency)}
            detail={date(expense.date)}
            emoji={categories.data?.items.find((category) => category.id === expense.categoryId)?.emoji ?? null}
            onPress={() => router.push(`/h/${householdId}/expenses/${expense.id}`)}
          />
        ))}
      </View>
      <Button label={t("expenses.widgets.seeAll")} variant="secondary" onPress={() => router.push(`/h/${householdId}/expenses`)} />
    </Card>
  );
}
