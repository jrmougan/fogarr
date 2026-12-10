import { useState } from "react";
import { View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useHousehold } from "@fogarr/core/client";
import { useBalances } from "@fogarr/module-expenses/client/use-balances";
import { usePendingSettlements } from "@fogarr/module-expenses/client/use-settlements";
import type { MemberBalance } from "@fogarr/module-expenses/domain/types";
import { useOnline } from "@/core/cache";
import { useHouseholdId } from "@/core/household";
import { Button, Card, Screen, Text, useTheme } from "@/ui";
import { errorMessage } from "../components/errors";
import { useMoney } from "../components/format";
import { OfflineNotice } from "../components/offline-notice";
import { SettlementActions } from "../components/settlement-actions";
import { SettlementRow } from "../components/settlement-row";
import { SettlementSheet, type SettlementDraft } from "../components/settlement-sheet";
import { canDeclareSettlement, planAction } from "../data/view";

/**
 * Saldos (RF-GAS-35), plan «quién paga a quién» (RF-GAS-36) y saldar (apartado 6.4): en mis
 * filas del plan, «Pagar»; «Me han pagado» registra un pago recibido ya confirmado; los pagos
 * pendientes se confirman o se rechazan aquí mismo. Sin conexión enseña el último saldo y el
 * último plan y desactiva todo lo que escribe. Los permisos solo ocultan botones.
 */
export default function BalancesScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { colors, radii, spacing } = useTheme();
  const { money } = useMoney();
  const householdId = useHouseholdId();
  const online = useOnline();
  const household = useHousehold(householdId);
  const balances = useBalances(householdId);
  const seesSettlements = household.data?.permissions.includes("expenses.settlement.read") ?? false;
  const pending = usePendingSettlements(householdId, { enabled: seesSettlements });
  const [draft, setDraft] = useState<SettlementDraft | null>(null);
  const me = household.data?.member.id ?? "";
  const manages = household.data?.permissions.includes("expenses.settlement.manage") ?? false;
  const declares = household.data ? canDeclareSettlement(household.data) : false;
  const data = balances.data;
  const name = (memberId: string) => data?.members.find((member) => member.memberId === memberId)?.displayName ?? t("expenses.detail.unknownMember");

  const stateOf = (member: MemberBalance, currency: string) => {
    const parts = [
      member.balanceCents > 0
        ? t("expenses.balances.isOwedAmount", { amount: money(member.balanceCents, currency) })
        : member.balanceCents < 0
          ? t("expenses.balances.owesAmount", { amount: money(-member.balanceCents, currency) })
          : t("expenses.balances.settled"),
    ];
    // Lo pendiente de confirmar va junto al saldo: evita pagar dos veces (RF-GAS-35 CA4).
    if (member.pendingOutCents > 0) parts.push(t("expenses.balances.pendingOut", { amount: money(member.pendingOutCents, currency) }));
    if (member.pendingInCents > 0) parts.push(t("expenses.balances.pendingIn", { amount: money(member.pendingInCents, currency) }));
    if (member.status === "FORMER") parts.push(t("expenses.balances.former"));
    if (!member.hasAccount) parts.push(t("core.member.noAccount"));
    return parts.join(" · ");
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: t("expenses.nav.balances"), headerBackTitle: t("expenses.detail.back") }} />
      <OfflineNotice online={online} updatedAt={balances.dataUpdatedAt > 0 ? balances.dataUpdatedAt : null} />
      {balances.isPending ? <Text variant="muted">{online ? t("common.loading") : t("expenses.app.offlineNoData")}</Text> : null}
      {balances.isError && !data ? (
        <Card>
          <Text variant="danger">{t("expenses.balances.loadError")}</Text>
          <Text variant="muted">{errorMessage(t, balances.error)}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void balances.refetch()} />
        </Card>
      ) : null}
      {data ? (
        <>
          <Card title={t("expenses.balances.members")}>
            <View style={{ gap: spacing.sm }} testID="balance-list">
              {data.members.map((member) => (
                <View key={member.memberId} style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }} testID={`balance-${member.memberId}`}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text>{member.memberId === me ? `${member.displayName} · ${t("core.member.you")}` : member.displayName}</Text>
                    <Text variant="muted">{stateOf(member, data.currency)}</Text>
                  </View>
                  <Text style={{ fontWeight: "600", fontVariant: ["tabular-nums"], color: member.balanceCents < 0 ? colors.danger : colors.text }}>{money(member.balanceCents, data.currency)}</Text>
                </View>
              ))}
            </View>
          </Card>

          <Card title={t("expenses.balances.plan")}>
            {data.plan.length === 0 ? <Text variant="muted" testID="plan-empty">{t("expenses.balances.planEmpty")}</Text> : null}
            <View style={{ gap: spacing.sm }} testID="payment-plan">
              {data.plan.map((payment) => {
                const action = declares ? planAction(payment, me, manages) : null;
                return (
                  <View
                    key={`${payment.fromMemberId}:${payment.toMemberId}`}
                    style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: payment.fromMemberId === me ? colors.primary : colors.border }}
                  >
                    <View style={{ flexDirection: "row", gap: spacing.md }}>
                      <Text style={{ flex: 1 }}>{t("expenses.balances.pays", { from: name(payment.fromMemberId), to: name(payment.toMemberId) })}</Text>
                      <Text style={{ fontWeight: "600", fontVariant: ["tabular-nums"] }}>{money(payment.amountCents, data.currency)}</Text>
                    </View>
                    {action ? (
                      <Button
                        label={t(action === "pay" ? "expenses.settlements.pay" : action === "received" ? "expenses.settlements.received" : "expenses.settlements.register")}
                        variant={action === "pay" ? "primary" : "secondary"}
                        disabled={!online}
                        onPress={() => setDraft({ mode: action, fromMemberId: payment.fromMemberId, toMemberId: payment.toMemberId, amountCents: payment.amountCents })}
                        testID={`plan-${action}-${payment.fromMemberId}-${payment.toMemberId}`}
                      />
                    ) : null}
                  </View>
                );
              })}
            </View>
            <Text variant="muted">{t("expenses.balances.planHint")}</Text>
            {declares && data.members.length > 1 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
                <Button label={t("expenses.settlements.pay")} variant="secondary" disabled={!online} onPress={() => setDraft({ mode: "pay" })} testID="settle-pay" />
                <Button label={t("expenses.settlements.received")} variant="secondary" disabled={!online} onPress={() => setDraft({ mode: "received" })} testID="settle-received" />
              </View>
            ) : null}
            {declares && !online ? <Text variant="muted">{t("expenses.app.needsConnection")}</Text> : null}
          </Card>

          {seesSettlements ? (
            <Card title={t("expenses.settlements.pendingTitle")}>
              {pending.data && pending.data.items.length === 0 ? <Text variant="muted">{t("expenses.settlements.pendingEmpty")}</Text> : null}
              {pending.data?.items.map((settlement) => (
                <SettlementRow key={settlement.id} settlement={settlement} me={me} name={name} onPress={() => router.push(`/h/${householdId}/expenses/settlements/${settlement.id}`)}>
                  <SettlementActions householdId={householdId} settlement={settlement} online={online} />
                </SettlementRow>
              ))}
              <Button label={t("expenses.settlements.history")} variant="secondary" onPress={() => router.push(`/h/${householdId}/expenses/settlements`)} />
            </Card>
          ) : null}

          {draft && household.data ? (
            <SettlementSheet
              householdId={householdId}
              timezone={household.data.timezone}
              me={me}
              manages={manages}
              people={data.members}
              currency={data.currency}
              draft={draft}
              online={online}
              onClose={() => setDraft(null)}
            />
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
