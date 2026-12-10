import { useMemo } from "react";
import { View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useFormatter, useTranslations } from "use-intl";
import { useHousehold, useMembers } from "@fogarr/core/client";
import { useSettlement, useSettlements } from "@fogarr/module-expenses/client/use-settlements";
import { useOnline } from "@/core/cache";
import { useHouseholdId } from "@/core/household";
import { Button, Card, Screen, Text, useTheme } from "@/ui";
import { errorInfo, errorMessage } from "../components/errors";
import { useMoney } from "../components/format";
import { OfflineNotice } from "../components/offline-notice";
import { SettlementActions } from "../components/settlement-actions";
import { SettlementRow } from "../components/settlement-row";
import { settlementMethodKey, settlementSentenceKey, settlementStatusKey } from "../data/view";

function useNames(householdId: string) {
  const t = useTranslations();
  const members = useMembers(householdId, { includeInactive: true });
  const names = useMemo(() => new Map((members.data?.items ?? []).map((member) => [member.id, member.displayName])), [members.data]);
  return (memberId: string | null) => (memberId ? (names.get(memberId) ?? t("expenses.detail.unknownMember")) : t("expenses.detail.unknownMember"));
}

/** Historial de pagos (`/h/{id}/expenses/settlements`, RF-GAS-43): por fecha descendente, paginado. */
export function SettlementsScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { spacing } = useTheme();
  const householdId = useHouseholdId();
  const online = useOnline();
  const household = useHousehold(householdId);
  const list = useSettlements(householdId, { limit: 30 });
  const name = useNames(householdId);
  const me = household.data?.member.id ?? "";
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Screen>
      <Stack.Screen options={{ title: t("expenses.settlements.history"), headerBackTitle: t("expenses.detail.back") }} />
      <OfflineNotice online={online} updatedAt={list.dataUpdatedAt > 0 ? list.dataUpdatedAt : null} />
      {list.isPending ? <Text variant="muted">{online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text> : null}
      {list.isError && !list.data ? <Text variant="danger">{t("expenses.settlements.loadError")}</Text> : null}
      {list.data && items.length === 0 ? <Text variant="muted">{t("expenses.settlements.empty")}</Text> : null}
      <View style={{ gap: spacing.sm }} testID="settlement-history">
        {items.map((settlement) => (
          <SettlementRow key={settlement.id} settlement={settlement} me={me} name={name} onPress={() => router.push(`/h/${householdId}/expenses/settlements/${settlement.id}`)} />
        ))}
      </View>
      {list.hasNextPage ? <Button label={t("expenses.home.more")} variant="secondary" disabled={list.isFetchingNextPage || !online} onPress={() => void list.fetchNextPage()} /> : null}
    </Screen>
  );
}

/**
 * Detalle de un pago (`/h/{id}/expenses/settlements/{settlementId}`, RF-GAS-43): importe,
 * estado, de quién a quién, fecha, método, nota, quién lo registró y quién lo resolvió, con
 * confirmar, rechazar o cancelar si toca. Es la ruta que abre el aviso «Pago por confirmar».
 */
export function SettlementDetailScreen() {
  const t = useTranslations();
  const router = useRouter();
  const format = useFormatter();
  const { money, date } = useMoney();
  const householdId = useHouseholdId();
  const { settlementId } = useLocalSearchParams<{ settlementId: string }>();
  const online = useOnline();
  const household = useHousehold(householdId);
  const settlement = useSettlement(householdId, settlementId);
  const name = useNames(householdId);
  const me = household.data?.member.id ?? "";
  const title = <Stack.Screen options={{ title: t("expenses.entity.settlement"), headerBackTitle: t("expenses.detail.back") }} />;
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/h/${householdId}/expenses/balances`));

  if (!settlement.data) {
    const notFound = errorInfo(settlement.error).status === 404;
    return (
      <Screen>
        {title}
        {notFound ? <Text variant="danger">{t("expenses.settlements.notFound")}</Text> : settlement.isError ? <Text variant="danger">{errorMessage(t, settlement.error)}</Text> : null}
        {!settlement.isError ? <Text variant="muted">{online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text> : null}
        {settlement.isError ? <Button label={t("expenses.app.back")} variant="secondary" onPress={back} /> : null}
      </Screen>
    );
  }
  const item = settlement.data;
  const row = (label: string, value: string) => (
    <View style={{ gap: 2 }}>
      <Text variant="muted">{label}</Text>
      <Text>{value}</Text>
    </View>
  );
  return (
    <Screen>
      {title}
      <OfflineNotice online={online} updatedAt={settlement.dataUpdatedAt > 0 ? settlement.dataUpdatedAt : null} />
      <Card>
        <Text variant="title" testID="settlement-amount">
          {money(item.amountCents, item.currency)}
        </Text>
        <Text variant="heading">{t(settlementSentenceKey(item, me), { from: name(item.fromMemberId), to: name(item.toMemberId) })}</Text>
        {row(t("expenses.settlements.status"), t(settlementStatusKey(item.status)))}
        {row(t("expenses.form.date"), date(item.date))}
        {row(t("expenses.settlements.method"), t(settlementMethodKey(item.method)))}
        {item.note ? row(t("expenses.app.note"), item.note) : null}
        {row(t("expenses.settlements.registeredBy"), name(item.createdByMemberId))}
        {item.resolvedByMemberId
          ? row(t("expenses.settlements.resolvedBy"), `${name(item.resolvedByMemberId)}${item.resolvedAt ? ` · ${format.dateTime(new Date(item.resolvedAt), { dateStyle: "medium", timeStyle: "short" })}` : ""}`)
          : null}
        {item.rejectionReason ? row(t("expenses.settlements.rejectionReason"), item.rejectionReason) : null}
      </Card>
      <SettlementActions householdId={householdId} settlement={item} online={online} />
    </Screen>
  );
}
