import { useState } from "react";
import { Alert, TextInput, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { isSettlementConflict, useSettlementActions } from "@fogarr/module-expenses/client/use-settlements";
import type { Settlement } from "@fogarr/module-expenses/domain/types";
import { Button, Sheet, Text, useTheme } from "@/ui";
import { errorMessage } from "./errors";

type Action = "confirm" | "reject" | "cancel";

/**
 * Confirmar, rechazar (con motivo opcional) o cancelar un pago pendiente (RF-GAS-38,
 * RF-GAS-39), según lo que la API dice que puedo hacer (`can`). Exigen conexión: ninguna se
 * encola (apartado 6.4: sus efectos deben verse al momento en los dos lados). Confirmar y
 * rechazar envían la versión que se está viendo (RF-GAS-38 CA5): si el pago cambió, el
 * servidor responde 409 `SETTLEMENT_CONFLICT`, el hook lo vuelve a leer y el aviso pide
 * revisarlo antes de repetir.
 */
export function SettlementActions({ householdId, settlement, online, only }: { householdId: string; settlement: Settlement; online: boolean; only?: readonly Action[] }) {
  const t = useTranslations();
  const { colors, radii, spacing, typography } = useTheme();
  const actions = useSettlementActions();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [rejectVersion, setRejectVersion] = useState(settlement.updatedAt);
  const [failure, setFailure] = useState<string | null>(null);
  const shows = (action: Action) => settlement.can[action] && (only === undefined || only.includes(action));
  const input = { householdId, settlementId: settlement.id };
  const busy = actions.confirm.isPending || actions.reject.isPending || actions.cancel.isPending;
  const fail = (error: unknown) => setFailure(errorMessage(t, error));

  if (!(["confirm", "reject", "cancel"] as const).some(shows)) return null;

  function askCancel(): void {
    Alert.alert(t("expenses.settlements.ask.cancel.title"), t("expenses.settlements.ask.cancel.body"), [
      { text: t("common.cancel"), style: "cancel" },
      { text: t("expenses.settlements.cancel"), style: "destructive", onPress: () => actions.cancel.mutate(input, { onError: fail }) },
    ]);
  }

  return (
    <View style={{ gap: spacing.sm }} testID={`settlement-actions-${settlement.id}`}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, justifyContent: "flex-end" }}>
        {shows("cancel") ? <Button label={t("expenses.settlements.cancel")} variant="secondary" disabled={busy || !online} onPress={askCancel} /> : null}
        {shows("reject") ? (
          <Button
            label={t("expenses.settlements.reject")}
            variant="secondary"
            disabled={busy || !online}
            onPress={() => {
              actions.reject.reset();
              setFailure(null);
              setRejectVersion(settlement.updatedAt);
              setRejecting(true);
            }}
            testID={`settlement-reject-${settlement.id}`}
          />
        ) : null}
        {shows("confirm") ? (
          <Button
            label={t("expenses.settlements.confirm")}
            disabled={busy || !online}
            onPress={() => {
              setFailure(null);
              actions.confirm.mutate({ ...input, expectedUpdatedAt: settlement.updatedAt }, { onError: fail });
            }}
            testID={`settlement-confirm-${settlement.id}`}
          />
        ) : null}
      </View>
      {!online ? <Text variant="muted">{t("expenses.app.needsConnection")}</Text> : null}
      {failure ? (
        <Text variant="danger" accessibilityLiveRegion="polite">
          {failure}
        </Text>
      ) : null}
      <Sheet visible={rejecting} title={t("expenses.settlements.ask.reject.title")} closeLabel={t("expenses.app.close")} onClose={() => setRejecting(false)}>
        <Text>{t("expenses.settlements.ask.reject.body")}</Text>
        <Text variant="muted">{t("expenses.settlements.reason")}</Text>
        <TextInput
          accessibilityLabel={t("expenses.settlements.reason")}
          value={reason}
          onChangeText={setReason}
          maxLength={500}
          multiline
          style={{ minHeight: MIN_TOUCH_TARGET * 2, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: spacing.md, color: colors.text, backgroundColor: colors.surface, fontSize: typography.size.md, textAlignVertical: "top" }}
        />
        {actions.reject.isError ? <Text variant="danger">{errorMessage(t, actions.reject.error)}</Text> : null}
        <Button
          label={t("expenses.settlements.reject")}
          variant="danger"
          disabled={actions.reject.isPending || !online}
          onPress={() =>
            actions.reject.mutate(
              { ...input, reason: reason.trim() || null, expectedUpdatedAt: rejectVersion },
              {
                onSuccess: () => {
                  setRejecting(false);
                  setReason("");
                },
                // El pago cambió: se cierra la hoja para que se vea al día, con el aviso.
                onError: (error) => {
                  if (!isSettlementConflict(error)) return;
                  setRejecting(false);
                  fail(error);
                },
              },
            )
          }
        />
      </Sheet>
    </View>
  );
}
