import { Pressable, View } from "react-native";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { Icon, Text, useTheme } from "@/ui";

export interface ExpenseRowProps {
  description: string;
  /** Importe ya formateado. */
  amount: string;
  /** Segunda línea: fecha y quién pagó, o «Pendiente de enviar». */
  detail: string;
  emoji: string | null;
  /** Aún en la cola de escrituras: se marca y no se abre. */
  pending?: boolean;
  onPress?: () => void;
  testID?: string;
}

/** Fila de la cronología: emoji de la categoría, descripción, detalle e importe. */
export function ExpenseRow({ description, amount, detail, emoji, pending = false, onPress, testID }: ExpenseRowProps) {
  const { colors, spacing, radii } = useTheme();
  const content = (
    <>
      <View style={{ width: 36, height: 36, borderRadius: radii.full, backgroundColor: colors.background, alignItems: "center", justifyContent: "center" }}>
        {emoji ? <Text accessibilityElementsHidden importantForAccessibility="no">{emoji}</Text> : <Icon name="Receipt" color={colors.textMuted} size={18} />}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1}>{description}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.xs }}>
          {pending ? <Icon name="CloudUpload" color={colors.textMuted} size={14} /> : null}
          <Text variant="muted" numberOfLines={1} style={{ flex: 1 }}>
            {detail}
          </Text>
        </View>
      </View>
      <Text style={{ fontWeight: "600", fontVariant: ["tabular-nums"], opacity: pending ? 0.7 : 1 }}>{amount}</Text>
    </>
  );
  const style = { flexDirection: "row" as const, alignItems: "center" as const, gap: spacing.md, minHeight: MIN_TOUCH_TARGET, paddingVertical: spacing.sm };
  if (!onPress) {
    return (
      <View style={style} testID={testID} accessible accessibilityLabel={`${description}. ${amount}. ${detail}`}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${description}. ${amount}. ${detail}`}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => ({ ...style, opacity: pressed ? 0.7 : 1 })}
    >
      {content}
    </Pressable>
  );
}
