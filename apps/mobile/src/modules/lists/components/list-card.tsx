import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useTranslations } from "use-intl";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import type { ListSummary } from "@fogarr/module-lists/domain/types";
import { Icon, Text, useTheme } from "@/ui";

/**
 * Tarjeta de una lista en el índice (apartado 6.1): icono, nombre, candado si es privada,
 * «x de y» con su barra y cuántos pendientes son para ti. Las privadas de otros no llegan
 * nunca: el servidor no las devuelve (RF-LIS-02 CA1).
 */
export function ListCard({ list, onPress, children }: { list: ListSummary; onPress: () => void; children?: ReactNode }) {
  const t = useTranslations();
  const { colors, radii, spacing } = useTheme();
  const caps = capabilitiesOf(list.type);
  const total = list.itemCount;
  const checked = list.checkedCount;
  const isComplete = total > 0 && checked === total;
  const progress = total === 0 ? t("lists.index.emptyList") : isComplete ? t("lists.index.done") : t("lists.index.progress", { checked, total });
  return (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: radii.lg, backgroundColor: colors.surface, overflow: "hidden" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${list.name}. ${progress}${list.visibility === "PRIVATE" ? `. ${t("lists.index.private")}` : ""}`}
        onPress={onPress}
        testID={`list-card-${list.id}`}
        style={({ pressed }) => ({ padding: spacing.lg, gap: spacing.sm, opacity: pressed ? 0.8 : 1 })}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
          <Icon name={list.icon ?? caps.icon} color={colors.primary} size={22} />
          <Text variant="heading" style={{ flex: 1 }} numberOfLines={1}>
            {list.name}
          </Text>
          {list.visibility === "PRIVATE" ? <Icon name="Lock" color={colors.textMuted} size={16} /> : null}
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: spacing.sm }}>
          <Text variant="muted">{progress}</Text>
          {list.myPendingCount > 0 ? <Text variant="muted">{t("lists.index.mine", { count: list.myPendingCount })}</Text> : null}
        </View>
        <View style={{ height: 6, borderRadius: radii.full, backgroundColor: colors.border }}>
          <View style={{ height: 6, borderRadius: radii.full, backgroundColor: colors.primary, width: `${total === 0 ? 0 : Math.round((checked / total) * 100)}%` }} />
        </View>
      </Pressable>
      {children}
    </View>
  );
}
