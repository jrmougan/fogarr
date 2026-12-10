import { useMemo, useState } from "react";
import { Alert, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useExpense, useRemoveExpense } from "@fogarr/module-expenses/client/use-expenses";
import { useCategories } from "@fogarr/module-expenses/client/use-categories";
import { useOnline } from "@/core/cache";
import { useHouseholdId } from "@/core/household";
import { Button, Card, Screen, Text, useTheme } from "@/ui";
import { errorInfo, errorMessage } from "../components/errors";
import { useMoney } from "../components/format";
import { OfflineNotice } from "../components/offline-notice";
import { ReceiptCard } from "../components/receipt-card";
import { editableInApp, expensePermissions, isPersonal } from "../data/view";

/**
 * Detalle de un gasto (`/h/{id}/expenses/{expenseId}`, RF-GAS-06): importe, fecha, categoría,
 * quién pagó, quién lo registró si es otra persona, la parte de cada uno, etiquetas y notas.
 * El ticket: miniatura, pantalla completa, desglose y la foto nueva por la cola (también sin
 * conexión). Editar y borrar según permisos y con conexión.
 */
export default function ExpenseDetailScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { colors, spacing } = useTheme();
  const { money, date } = useMoney();
  const householdId = useHouseholdId();
  const { expenseId } = useLocalSearchParams<{ expenseId: string }>();
  const online = useOnline();
  const household = useHousehold(householdId);
  const expense = useExpense(householdId, expenseId);
  const members = useMembers(householdId, { includeInactive: true });
  const categories = useCategories(householdId);
  const remove = useRemoveExpense();
  const [failure, setFailure] = useState<string | null>(null);
  const names = useMemo(() => new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName])), [members.data]);
  const name = (memberId: string | null) => (memberId ? (names.get(memberId) ?? t("expenses.detail.unknownMember")) : t("expenses.detail.unknownMember"));
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/h/${householdId}/expenses`));
  const title = <Stack.Screen options={{ title: t("expenses.entity.expense"), headerBackTitle: t("expenses.detail.back") }} />;

  if (!expense.data) {
    const notFound = errorInfo(expense.error).status === 404;
    return (
      <Screen>
        {title}
        {notFound ? (
          <Text variant="danger" testID="expense-not-found">
            {t("expenses.detail.notFound")}
          </Text>
        ) : expense.isError ? (
          <Text variant="danger">{errorMessage(t, expense.error)}</Text>
        ) : (
          <Text variant="muted">{online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text>
        )}
        {notFound || expense.isError ? <Button label={t("expenses.app.back")} variant="secondary" onPress={back} /> : null}
      </Screen>
    );
  }

  const item = expense.data;
  const category = categories.data?.items.find((candidate) => candidate.id === item.categoryId);
  const perms = household.data ? expensePermissions(household.data, item) : { edit: false, remove: false };
  const personal = household.data ? isPersonal(household.data) : false;

  function confirmRemove(): void {
    // Si el gasto es anterior a un pago confirmado, se avisa de que cambiará un saldo ya liquidado (RF-GAS-05 CA5).
    const body = t("expenses.detail.deleteBody", { description: item.description });
    Alert.alert(t("expenses.detail.deleteTitle"), item.affectsSettledBalance ? `${body}\n\n${t("expenses.detail.settledDeleteWarning")}` : body, [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("expenses.detail.delete"),
        style: "destructive",
        onPress: () => remove.mutate({ householdId, expenseId: item.id }, { onSuccess: back, onError: (error) => setFailure(errorMessage(t, error)) }),
      },
    ]);
  }

  return (
    <Screen>
      {title}
      <OfflineNotice online={online} updatedAt={expense.dataUpdatedAt > 0 ? expense.dataUpdatedAt : null} />
      <Card>
        <Text variant="title" testID="expense-amount">
          {money(item.amountCents, item.currency)}
        </Text>
        <Text variant="heading">{item.description}</Text>
        <Text variant="muted">
          {date(item.date)}
          {category ? ` · ${category.emoji} ${category.name}` : ""}
        </Text>
        {personal ? null : <Text>{t("expenses.app.paidBy", { name: name(item.paidByMemberId) })}</Text>}
        {item.createdByMemberId && item.createdByMemberId !== item.paidByMemberId ? (
          <Text variant="muted">{`${t("expenses.detail.createdBy")}: ${name(item.createdByMemberId)}`}</Text>
        ) : null}
      </Card>
      {personal ? null : (
        <Card title={t("expenses.detail.split")}>
          <Text variant="muted">{item.splitSummary}</Text>
          <View testID="expense-splits" style={{ gap: spacing.xs }}>
            {item.splits.map((split) => (
              <View key={split.memberId} style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.md }}>
                <Text style={{ flex: 1 }}>{name(split.memberId)}</Text>
                <Text style={{ fontVariant: ["tabular-nums"] }}>{money(split.amountCents, item.currency)}</Text>
              </View>
            ))}
          </View>
        </Card>
      )}
      <ReceiptCard householdId={householdId} expense={item} canEdit={perms.edit} editableInApp={editableInApp(item)} online={online} memberName={name} />
      {item.tags.length > 0 || item.notes ? (
        <Card>
          {item.tags.length > 0 ? <Text variant="muted">{`${t("expenses.form.tags")}: ${item.tags.map((tag) => tag.name).join(", ")}`}</Text> : null}
          {item.notes ? <Text>{item.notes}</Text> : null}
        </Card>
      ) : null}
      {failure ? (
        <Text variant="danger" accessibilityLiveRegion="polite">
          {failure}
        </Text>
      ) : null}
      {perms.edit || perms.remove ? (
        <View style={{ gap: spacing.sm }}>
          {perms.edit && editableInApp(item) ? (
            <Button label={t("expenses.detail.edit")} disabled={!online} onPress={() => router.push(`/h/${householdId}/expenses/${item.id}/edit`)} testID="expense-edit" />
          ) : null}
          {perms.edit && !editableInApp(item) ? <Text variant="muted">{t("expenses.app.editInWeb")}</Text> : null}
          {perms.remove ? <Button label={t("expenses.detail.delete")} variant="danger" disabled={!online || remove.isPending} onPress={confirmRemove} testID="expense-delete" /> : null}
          {!online ? <Text style={{ color: colors.textMuted }}>{t("expenses.app.needsConnection")}</Text> : null}
        </View>
      ) : null}
    </Screen>
  );
}
