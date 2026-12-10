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
 *
 * El campo NO es controlado: al teclear deprisa («2 leche⏎pan⏎»), el estado de React va por
 * detrás del texto nativo y el ⏎ enviaba lo de antes de la última letra («lech») o un vaciado
 * tardío se comía la siguiente palabra. Se envía el texto que trae el propio evento
 * (`nativeEvent.text`) y se vacía con `clear()` en el lado nativo.
 */
export function QuickAdd({ caps, items, onAdd }: { caps: ReturnType<typeof capabilitiesOf>; items: readonly ListItem[]; onAdd: (draft: ItemDraft) => void }) {
  const t = useTranslations();
  const { colors, radii, spacing, typography } = useTheme();
  const text = useRef("");
  const [hasText, setHasText] = useState(false);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  function add(force: boolean, raw: string = text.current): void {
    const parsed = parseQuickAddFor(caps, raw);
    if (!parsed.name) return;
    const existing = findPendingDuplicate(items, parsed.name);
    if (existing && !force) {
      text.current = raw;
      setDuplicate(existing.name);
      return;
    }
    onAdd({ name: parsed.name.slice(0, ITEM_NAME_MAX), quantity: parsed.quantity, unit: parsed.unit });
    text.current = "";
    setHasText(false);
    setDuplicate(null);
    input.current?.clear();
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
          onChangeText={(value) => {
            text.current = value;
            setHasText(value.trim().length > 0);
            setDuplicate(null);
          }}
          onSubmitEditing={(event) => add(duplicate !== null, event.nativeEvent.text)}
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
          accessibilityState={{ disabled: !hasText }}
          disabled={!hasText}
          onPress={() => add(duplicate !== null)}
          testID="quick-add-submit"
          style={({ pressed }) => ({
            width: MIN_TOUCH_TARGET,
            minHeight: MIN_TOUCH_TARGET,
            borderRadius: radii.md,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.primary,
            opacity: !hasText ? 0.5 : pressed ? 0.8 : 1,
          })}
        >
          <Icon name="Plus" color={colors.onPrimary} size={22} />
        </Pressable>
      </View>
    </View>
  );
}
