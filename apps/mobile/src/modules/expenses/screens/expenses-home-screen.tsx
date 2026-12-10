import { useMemo } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { usePendingSettlements } from "@fogarr/module-expenses/client/use-settlements";
import { useHouseholdId } from "@/core/household";
import { Button, Card, Icon, Screen, Text, useTheme } from "@/ui";
import { errorMessage } from "../components/errors";
import { ExpenseRow } from "../components/expense-row";
import { useMoney } from "../components/format";
import { OfflineNotice } from "../components/offline-notice";
import { SettlementActions } from "../components/settlement-actions";
import { SettlementRow } from "../components/settlement-row";
import { useExpenseFormData, useExpenseTimeline } from "../data/hooks";
import { canCreateExpense, isPersonal, myBalanceCents, pendingForMe } from "../data/view";

/**
 * Inicio de Gastos (`/h/{id}/expenses`, apartado 6): mi saldo, los pagos que me tocan,
 * «Nuevo gasto», la cronología (con los gastos aún en la cola arriba, «Pendiente de enviar») y
 * los enlaces al historial de pagos y a los presupuestos (solo lectura).
 * Sin conexión enseña lo último guardado. Al abrirse con conexión deja en la caché lo que
 * necesita el alta sin conexión (miembros, perfiles, categorías, etiquetas y ajustes).
 */
export default function ExpensesHomeScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { colors, radii, spacing } = useTheme();
  const { money, date } = useMoney();
  const householdId = useHouseholdId();
  const household = useHousehold(householdId);
  const timeline = useExpenseTimeline(householdId);
  // Precarga para el alta sin conexión (apartado 6.6); de paso, las categorías para los emoji.
  const formData = useExpenseFormData(householdId);
  const members = useMembers(householdId, { includeInactive: true });
  const info = household.data ?? null;
  const shared = info !== null && !isPersonal(info);
  const balances = useBalances(householdId);
  const seesSettlements = shared && (info?.permissions.includes("expenses.settlement.read") ?? false);
  const pending = usePendingSettlements(householdId, { enabled: seesSettlements });
  // Presupuestos (solo lectura en la aplicación): también en el hogar personal, como en la web.
  const seesBudgets = info?.permissions.includes("expenses.budget.read") ?? false;
  const me = info?.member.id ?? "";
  const currency = balances.data?.currency ?? info?.currency ?? "EUR";

  const names = useMemo(() => new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName])), [members.data]);
  const name = (memberId: string | null) => (memberId ? (names.get(memberId) ?? t("expenses.detail.unknownMember")) : t("expenses.detail.unknownMember"));
  const categories = formData.data?.categories ?? [];
  const emojiOf = (categoryId: string | null) => categories.find((category) => category.id === categoryId)?.emoji ?? null;
  const open = (path: string) => router.push(`/h/${householdId}/expenses${path}`);
  const balance = balances.data ? myBalanceCents(balances.data, me) : null;
  const mine = pending.data ? pendingForMe(pending.data.items, me) : [];
  const { query } = timeline;

  return (
    <Screen>
      <OfflineNotice online={timeline.online} updatedAt={timeline.updatedAt} />
      {info?.status === "SETTLING" ? (
        <Text variant="muted" testID="expenses-settling-notice">
          {t("expenses.settling.notice")}
        </Text>
      ) : null}
      {timeline.failedCount > 0 ? (
        <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.danger }} testID="expenses-failed-writes">
          <Text variant="danger">{t("expenses.app.failedWrites", { count: timeline.failedCount })}</Text>
          <Button label={t("expenses.app.openPending")} variant="secondary" onPress={() => router.push("/pending")} />
        </View>
      ) : null}

      {shared && balance !== null ? (
        <Card title={t("expenses.widget.balance")}>
          <Text variant="title" style={{ color: balance < 0 ? colors.danger : colors.text }} testID="expenses-my-balance">
            {money(balance, currency)}
          </Text>
          <Text variant="muted">{balance > 0 ? t("expenses.widgets.owedToYou") : balance < 0 ? t("expenses.widgets.youOwe") : t("expenses.widgets.allSettled")}</Text>
          <Button label={t("expenses.widgets.seeBalances")} variant="secondary" onPress={() => open("/balances")} testID="expenses-open-balances" />
        </Card>
      ) : null}

      {mine.length > 0 ? (
        <Card title={t("expenses.settlements.pendingTitle")}>
          {mine.map((settlement) => (
            <SettlementRow key={settlement.id} settlement={settlement} me={me} name={name} onPress={() => open(`/settlements/${settlement.id}`)}>
              <SettlementActions householdId={householdId} settlement={settlement} online={timeline.online} only={["confirm", "reject"]} />
            </SettlementRow>
          ))}
        </Card>
      ) : null}

      {info && canCreateExpense(info) ? <Button label={t("expenses.home.new")} onPress={() => open("/new")} testID="expenses-new" /> : null}

      <Card title={t("expenses.app.timeline")}>
        {query.isPending ? <Text variant="muted">{timeline.online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text> : null}
        {query.isError && !query.data ? (
          <View style={{ gap: spacing.sm }}>
            <Text variant="danger">{errorMessage(t, query.error)}</Text>
            <Button label={t("common.retry")} variant="secondary" onPress={() => void query.refetch()} />
          </View>
        ) : null}
        <View testID="expenses-timeline">
          {timeline.pending.map((expense) => (
            <ExpenseRow
              key={expense.id}
              description={expense.description}
              amount={money(expense.amountCents, currency)}
              detail={t(expense.waiting ? "expenses.app.pendingWaiting" : "expenses.app.pendingSend")}
              emoji={emojiOf(expense.categoryId)}
              pending
              receipt={timeline.receipts.has(expense.id) ? "pending" : null}
              receiptLabel={t("expenses.app.receiptMarkerPending")}
              testID={`expense-pending-${expense.id}`}
            />
          ))}
          {timeline.items.map((expense) => (
            <ExpenseRow
              key={expense.id}
              description={expense.description}
              amount={money(expense.amountCents, expense.currency)}
              detail={`${date(expense.date)} · ${t("expenses.app.paidBy", { name: name(expense.paidByMemberId) })}`}
              emoji={emojiOf(expense.categoryId)}
              receipt={timeline.receipts.has(expense.id) ? "pending" : expense.receiptAttachmentId ? "saved" : null}
              receiptLabel={t(timeline.receipts.has(expense.id) ? "expenses.app.receiptMarkerPending" : "expenses.app.receiptMarker")}
              onPress={() => open(`/${expense.id}`)}
              testID={`expense-${expense.id}`}
            />
          ))}
        </View>
        {query.data && timeline.items.length === 0 && timeline.pending.length === 0 ? <Text variant="muted">{t("expenses.home.empty")}</Text> : null}
        {query.hasNextPage ? (
          <Button label={t("expenses.home.more")} variant="secondary" disabled={query.isFetchingNextPage || !timeline.online} onPress={() => void query.fetchNextPage()} />
        ) : null}
      </Card>

      {seesSettlements ? (
        <Button label={t("expenses.settlements.history")} variant="secondary" onPress={() => open("/settlements")} testID="expenses-open-settlements" />
      ) : null}
      {seesBudgets ? <Button label={t("expenses.nav.budgets")} variant="secondary" onPress={() => open("/budgets")} testID="expenses-open-budgets" /> : null}
      {info && isPersonal(info) ? (
        <View style={{ flexDirection: "row", gap: spacing.sm, alignItems: "center" }}>
          <Icon name="Receipt" color={colors.textMuted} size={16} />
          <Text variant="muted">{t("expenses.app.personalHint")}</Text>
        </View>
      ) : null}
    </Screen>
  );
}
