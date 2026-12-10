import { Pressable, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import type { ListItem } from "@fogarr/module-lists/domain/types";
import { Icon, Text, useTheme } from "@/ui";

export interface ItemRowProps {
  item: ListItem;
  /** Tiene cambios en la cola sin enviar (RF-LIS-18 CA4). */
  pending: boolean;
  canCheck: boolean;
  canEdit: boolean;
  memberName: (memberId: string | null) => string | null;
  onToggle: () => void;
  onEdit: () => void;
}

/**
 * Fila de un elemento (apartado 6.2): casilla circular de 44 pt (marca o desmarca: intención,
 * nunca «alternar» en el servidor), nombre, «cantidad unidad · nota», a quién está asignado y
 * el indicador «pendiente de enviar». Tocar el resto de la fila abre la edición.
 */
export function ItemRow({ item, pending, canCheck, canEdit, memberName, onToggle, onEdit }: ItemRowProps) {
  const t = useTranslations();
  const { colors, spacing } = useTheme();
  const meta = [[item.quantity, item.unit].filter(Boolean).join(" "), item.note].filter(Boolean).join(" · ");
  const assignee = memberName(item.assignedToMemberId);
  const checkedBy = item.isChecked ? memberName(item.checkedByMemberId) : null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", minHeight: 56, paddingHorizontal: spacing.sm, backgroundColor: colors.surface }} testID={`item-${item.id}`}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: item.isChecked, disabled: !canCheck }}
        accessibilityLabel={t(item.isChecked ? "lists.detail.uncheck" : "lists.detail.check", { name: item.name })}
        disabled={!canCheck}
        onPress={onToggle}
        testID={`item-check-${item.id}`}
        style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}
      >
        <Icon name={item.isChecked ? "CircleCheck" : "Circle"} color={item.isChecked ? colors.success : colors.textMuted} size={26} />
      </Pressable>
      <Pressable
        accessibilityRole={canEdit ? "button" : "text"}
        accessibilityLabel={canEdit ? t("lists.detail.edit", { name: item.name }) : item.name}
        disabled={!canEdit}
        onPress={onEdit}
        style={{ flex: 1, paddingVertical: spacing.sm, paddingRight: spacing.sm, gap: 2 }}
      >
        <Text style={item.isChecked ? { textDecorationLine: "line-through", color: colors.textMuted } : undefined}>{item.name}</Text>
        {meta ? <Text variant="muted">{meta}</Text> : null}
        {assignee ? <Text variant="muted">{t("lists.app.assignedTo", { name: assignee })}</Text> : null}
        {checkedBy ? <Text variant="muted">{t("lists.app.checkedBy", { name: checkedBy })}</Text> : null}
      </Pressable>
      {pending ? (
        <View accessible accessibilityLabel={t("lists.app.pendingItem")} testID={`item-pending-${item.id}`} style={{ paddingHorizontal: spacing.xs }}>
          <Icon name="CloudUpload" color={colors.primary} size={18} />
        </View>
      ) : null}
    </View>
  );
}
