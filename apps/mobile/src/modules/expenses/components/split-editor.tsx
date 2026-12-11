import { Pressable, TextInput, View } from "react-native";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import type { SplitDraft } from "@fogarr/module-expenses/domain/split-draft";
import type { SplitPart } from "@fogarr/module-expenses/domain/splits";
import { SUPPORTED_SPLIT_STRATEGIES, type InputSplitStrategy } from "@fogarr/module-expenses/domain/types";
import { Button, Chip, Icon, Text, useTheme } from "@/ui";

export interface SplitMember {
  id: string;
  /** Nombre como se enseña (con «ya no está en el hogar» si salió). */
  label: string;
  /** Para el lector de pantalla del campo de valor. */
  name: string;
}

/**
 * Aviso de que participa un miembro sin cuenta (RF-GAS-18 CA4): lo calcula `accountlessHint`
 * del dominio; el editor solo lo pinta. Nunca bloquea el guardado.
 */
export interface AccountlessNotice {
  message: string;
  sharesLabel: string;
  /** `null`: quitar a los miembros sin cuenta dejaría el reparto vacío. */
  excludeLabel: string | null;
  onShares(): void;
  onExclude(): void;
}

interface SplitEditorProps {
  members: readonly SplitMember[];
  draft: SplitDraft;
  /** Modos que se ofrecen («Por líneas» solo si hay desglose). */
  strategies?: readonly InputSplitStrategy[];
  /** Parte de cada uno ya calculada con el dominio (`null`: aún no se puede calcular). */
  parts: readonly SplitPart[] | null;
  /** «Faltan 2,00 €», «Sobra un 5 %» o el error del reparto; `null` si cuadra. */
  message: string | null;
  money: (cents: number) => string;
  onStrategy(strategy: InputSplitStrategy): void;
  onToggle(memberId: string, included: boolean): void;
  onValue(memberId: string, text: string): void;
  /** Aviso de miembros sin cuenta en el reparto, si lo hay. */
  accountless?: AccountlessNotice | null;
}

/**
 * Editor de reparto (apartado 6.1, punto 3): modo, quién participa y, en «Importes»,
 * «Porcentajes» y «Pesos», el valor de cada uno; siempre a la vista, la parte de cada persona
 * calculada con la misma función de dominio que usa el servidor. Sin reglas propias: lo que
 * pinta lo calculan `previewSplit` y `useSplitEditor`. «Por líneas» se ofrece cuando hay
 * desglose del ticket: la parte de cada uno sale de sus líneas (RF-GAS-26).
 */
export function SplitEditor({ members, draft, strategies = SUPPORTED_SPLIT_STRATEGIES, parts, message, money, onStrategy, onToggle, onValue, accountless = null }: SplitEditorProps) {
  const t = useTranslations();
  const { colors, radii, spacing, typography } = useTheme();
  const valued = draft.strategy === "CUSTOM" || draft.strategy === "PERCENT" || draft.strategy === "SHARES";
  const exclusive = draft.strategy === "EXCLUSIVE";
  return (
    <View style={{ gap: spacing.md }} testID="split-editor">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }} accessibilityLabel={t("expenses.form.strategy")}>
        {strategies.map((strategy) => (
          <Chip key={strategy} label={t(`expenses.strategy.${strategy}`)} selected={draft.strategy === strategy} onPress={() => onStrategy(strategy)} testID={`split-strategy-${strategy}`} />
        ))}
      </View>
      {members.map((member) => {
        const included = draft.participants.includes(member.id);
        const part = parts?.find((item) => item.memberId === member.id)?.amountCents;
        return (
          <View key={member.id} style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }} testID={`split-row-${member.id}`}>
            <Pressable
              accessibilityRole={exclusive ? "radio" : "checkbox"}
              accessibilityState={{ checked: included }}
              accessibilityLabel={member.label}
              onPress={() => onToggle(member.id, exclusive ? true : !included)}
              testID={`split-toggle-${member.id}`}
              style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: MIN_TOUCH_TARGET }}
            >
              <View
                style={{
                  width: 24,
                  height: 24,
                  borderRadius: exclusive ? radii.full : radii.sm,
                  borderWidth: 2,
                  borderColor: included ? colors.primary : colors.border,
                  backgroundColor: included ? colors.primary : "transparent",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {included ? <Icon name="Check" color={colors.onPrimary} size={16} /> : null}
              </View>
              <Text style={{ flex: 1 }} numberOfLines={1}>
                {member.label}
              </Text>
            </Pressable>
            {valued && included ? (
              <TextInput
                accessibilityLabel={t(`expenses.form.valueOf.${draft.strategy}`, { name: member.name })}
                value={draft.values[member.id] ?? ""}
                onChangeText={(text) => onValue(member.id, text)}
                keyboardType={draft.strategy === "SHARES" ? "number-pad" : "decimal-pad"}
                testID={`split-value-${member.id}`}
                style={{
                  width: 80,
                  minHeight: MIN_TOUCH_TARGET,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: radii.md,
                  paddingHorizontal: spacing.sm,
                  color: colors.text,
                  backgroundColor: colors.background,
                  fontSize: typography.size.md,
                  textAlign: "right",
                }}
              />
            ) : null}
            <Text variant="muted" style={{ width: 88, textAlign: "right", fontVariant: ["tabular-nums"] }} testID={`split-part-${member.id}`}>
              {part === undefined ? "—" : money(part)}
            </Text>
          </View>
        );
      })}
      {accountless ? (
        <View
          accessibilityRole="summary"
          style={{ gap: spacing.sm, borderWidth: 1, borderColor: colors.primary, borderRadius: radii.md, padding: spacing.md }}
          testID="split-accountless-hint"
        >
          <Text>{accountless.message}</Text>
          <Button label={accountless.sharesLabel} variant="secondary" onPress={accountless.onShares} testID="split-accountless-shares" />
          {accountless.excludeLabel ? <Button label={accountless.excludeLabel} variant="secondary" onPress={accountless.onExclude} testID="split-accountless-exclude" /> : null}
        </View>
      ) : null}
      {message ? (
        <Text variant="danger" accessibilityLiveRegion="polite" testID="split-message">
          {message}
        </Text>
      ) : null}
    </View>
  );
}
