import { View } from "react-native";
import { useFormatter, useNow, useTranslations } from "use-intl";
import { Icon, Text, useTheme } from "@/ui";

/**
 * «Sin conexión · actualizado hace N min» (apartado 6.6): solo sin conexión, con la hora de lo
 * último que llegó del servidor (lo que se ve sale de la caché guardada).
 */
export function OfflineNotice({ online, updatedAt }: { online: boolean; updatedAt: number | null }) {
  const t = useTranslations();
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const { colors, radii, spacing } = useTheme();
  if (online) return null;
  return (
    <View
      accessibilityRole="summary"
      testID="expenses-offline"
      style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm, padding: spacing.md, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}
    >
      <Icon name="CloudOff" color={colors.textMuted} size={18} />
      <Text variant="muted" style={{ flex: 1 }}>
        {updatedAt ? t("expenses.app.offline", { when: format.relativeTime(new Date(updatedAt), now) }) : t("expenses.app.offlineNever")}
      </Text>
    </View>
  );
}
