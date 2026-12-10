import { useRef, useState, type ComponentRef } from "react";
import { Pressable, TextInput, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import type { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { findPendingDuplicate } from "@fogarr/module-lists/domain/normalize";
import { parseQuickAddFor } from "@fogarr/module-lists/domain/quick-add";
import { ITEM_NAME_MAX, type ListItem } from "@fogarr/module-lists/domain/types";
import { Icon, Text, useTheme } from "@/ui";
import type { ItemDraft } from "../data/hooks";

/**
 * Captura rápida fija abajo, sobre el teclado (RF-LIS-07): «Intro» añade, el campo se vacía y
 * conserva el foco. Reconoce cantidad y unidad según el tipo de lista (CA2) y avisa, sin
 * bloquear, si ya hay un pendiente con el mismo nombre (CA4). Funciona igual sin conexión.
 */
export function QuickAdd({ caps, items, onAdd }: { caps: ReturnType<typeof capabilitiesOf>; items: readonly ListItem[]; onAdd: (draft: ItemDraft) => void }) {
  const t = useTranslations();
  const { colors, radii, spacing, typography } = useTheme();
  const [text, setText] = useState("");
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  function add(force: boolean): void {
    const parsed = parseQuickAddFor(caps, text);
    if (!parsed.name) return;
    const existing = findPendingDuplicate(items, parsed.name);
    if (existing && !force) {
      setDuplicate(existing.name);
      return;
    }
    onAdd({ name: parsed.name.slice(0, ITEM_NAME_MAX), quantity: parsed.quantity, unit: parsed.unit });
    setText("");
    setDuplicate(null);
    input.current?.focus();
  }

  return (
    <View style={{ padding: spacing.md, gap: spacing.xs, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.background }} testID="quick-add">
      {duplicate ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.sm }}>
          <Text variant="muted">{t("lists.detail.duplicate", { name: duplicate })}</Text>
          <Pressable accessibilityRole="button" onPress={() => add(true)} style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }} testID="quick-add-anyway">
            <Text style={{ color: colors.primary, fontWeight: typography.weight.bold }}>{t("lists.detail.addAnyway")}</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: spacing.sm }}>
        <TextInput
          ref={input}
          value={text}
          onChangeText={(value) => {
            setText(value);
            setDuplicate(null);
          }}
          onSubmitEditing={() => add(duplicate !== null)}
          submitBehavior="submit"
          returnKeyType="done"
          autoCapitalize="sentences"
          maxLength={ITEM_NAME_MAX + 20}
          accessibilityLabel={t("lists.detail.quickAdd")}
          accessibilityHint={t("lists.detail.quickAddHint")}
          placeholder={t("lists.detail.quickAddPlaceholder")}
          placeholderTextColor={colors.textMuted}
          testID="quick-add-input"
          style={{
            flex: 1,
            minHeight: MIN_TOUCH_TARGET,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: radii.md,
            paddingHorizontal: spacing.md,
            color: colors.text,
            backgroundColor: colors.surface,
            fontSize: typography.size.md,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("lists.detail.add")}
          accessibilityState={{ disabled: text.trim().length === 0 }}
          disabled={text.trim().length === 0}
          onPress={() => add(duplicate !== null)}
          testID="quick-add-submit"
          style={({ pressed }) => ({
            width: MIN_TOUCH_TARGET,
            minHeight: MIN_TOUCH_TARGET,
            borderRadius: radii.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.primary,
            opacity: text.trim().length === 0 ? 0.5 : pressed ? 0.8 : 1,
          })}
        >
          <Icon name="Plus" color={colors.onPrimary} size={22} />
        </Pressable>
      </View>
    </View>
  );
}
