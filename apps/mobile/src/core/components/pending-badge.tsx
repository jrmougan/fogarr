import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useOutbox } from "@/core/outbox";
import { Icon, Text, useTheme } from "@/ui";

/**
 * Contador global «N cambios pendientes» de la carcasa (RF-NUC-162): solo se ve si la cola
 * tiene algo y abre «Pendientes». Con algún cambio fallido se pinta en el color de peligro.
 */
export function PendingBadge({ compact = false }: { compact?: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  const { colors, radii, spacing } = useTheme();
  const { counts } = useOutbox();
  if (counts.total === 0) return null;
  const tone = counts.failed > 0 ? colors.danger : colors.primary;
  const label = t("core.outbox.pendingCount", { count: counts.total });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${t("core.outbox.openPending")}`}
      onPress={() => router.push("/pending")}
      testID="pending-badge"
      style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.xs,
          paddingHorizontal: spacing.sm,
          paddingVertical: 2,
          borderRadius: radii.md,
          borderWidth: 1,
          borderColor: tone,
        }}
      >
        <Icon name={counts.failed > 0 ? "CircleAlert" : "CloudUpload"} color={tone} size={16} />
        <Text style={{ color: tone, fontSize: 13 }}>{compact ? String(counts.total) : label}</Text>
      </View>
    </Pressable>
  );
}
