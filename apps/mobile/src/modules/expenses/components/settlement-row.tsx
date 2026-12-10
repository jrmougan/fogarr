import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import type { Settlement } from "@fogarr/module-expenses/domain/types";
import { Text, useTheme } from "@/ui";
import { settlementMethodKey, settlementSentenceKey, settlementStatusKey } from "../data/view";
import { useMoney } from "./format";

/**
 * Fila de un pago: la frase desde el punto de vista de quien mira («Ana dice que te ha
 * pagado»), fecha, método, estado e importe; tocarla abre el detalle. Debajo, lo que se le
 * pase (acciones).
 */
export function SettlementRow({ settlement, me, name, onPress, children }: { settlement: Settlement; me: string; name: (memberId: string) => string; onPress?: () => void; children?: ReactNode }) {
  const t = useTranslations();
  const { money, date } = useMoney();
  const { colors, radii, spacing } = useTheme();
  const sentence = t(settlementSentenceKey(settlement, me), { from: name(settlement.fromMemberId), to: name(settlement.toMemberId) });
  const dimmed = settlement.status === "REJECTED" || settlement.status === "CANCELLED" || settlement.status === "VOIDED";
  const detail = `${date(settlement.date)} · ${t(settlementMethodKey(settlement.method))} · ${t(settlementStatusKey(settlement.status))}`;
  return (
    <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }} testID={`settlement-${settlement.id}`}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${sentence}. ${money(settlement.amountCents, settlement.currency)}. ${detail}`}
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: MIN_TOUCH_TARGET, opacity: pressed ? 0.7 : 1 })}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text>{sentence}</Text>
          <Text variant="muted">{detail}</Text>
        </View>
        <Text style={{ fontWeight: "600", fontVariant: ["tabular-nums"], textDecorationLine: dimmed ? "line-through" : "none", color: dimmed ? colors.textMuted : colors.text }}>
          {money(settlement.amountCents, settlement.currency)}
        </Text>
      </Pressable>
      {children}
    </View>
  );
}
