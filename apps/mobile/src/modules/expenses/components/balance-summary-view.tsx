import { View } from "react-native";
import { useTranslations } from "use-intl";
import { balanceSummary } from "@fogarr/module-expenses/domain/balance-summary";
import type { Balances } from "@fogarr/module-expenses/domain/types";
import { Text, useTheme } from "@/ui";
import { useBalanceText } from "./balance-text";
import { useMoney } from "./format";

/**
 * «Tu saldo» (RF-GAS-56) en el widget y en el inicio de Gastos: el saldo real de quien mira con
 * lo pendiente de confirmar al lado (RF-GAS-35 CA4) y, con más de dos miembros, el de cada uno.
 * Todo sale de `balanceSummary` del paquete, el mismo que usa la web: aquí no se calcula nada.
 */
export function BalanceSummaryView({ balances, me, testID }: { balances: Pick<Balances, "members" | "currency">; me: string; testID: string }) {
  const t = useTranslations();
  const { colors, spacing } = useTheme();
  const { money } = useMoney();
  const text = useBalanceText();
  const { currency } = balances;
  const summary = balanceSummary(balances, me);
  return (
    <>
      <Text variant="title" style={{ color: summary.balanceCents < 0 ? colors.danger : colors.text }} testID={testID}>
        {money(summary.balanceCents, currency)}
      </Text>
      <Text variant="muted" testID={`${testID}-sentence`}>
        {text(summary.sentence, currency)}
      </Text>
      {summary.members ? (
        <View style={{ gap: spacing.xs }} accessibilityLabel={t("expenses.widgets.everyone")} testID={`${testID}-members`}>
          {summary.members.map((row) => (
            <View key={row.memberId} style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: spacing.sm }} testID={`${testID}-member-${row.memberId}`}>
              <Text style={{ fontWeight: "600" }}>{row.isMe ? t("expenses.widgets.you") : row.displayName}</Text>
              <Text variant={row.balanceCents < 0 ? "danger" : "muted"}>{text(row.sentence, currency, row.former ? [t("expenses.balances.former")] : [])}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}
