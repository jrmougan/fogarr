import { Pressable } from "react-native";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { Text } from "./text";
import { useTheme } from "./theme";

/** Ficha seleccionable (filtros, tipo de lista, pasillo): estado «pulsada» para lectores de pantalla. */
export function Chip({ label, selected = false, onPress, disabled = false, testID }: { label: string; selected?: boolean; onPress: () => void; disabled?: boolean; testID?: string }) {
  const { colors, radii, spacing } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => ({
        minHeight: MIN_TOUCH_TARGET,
        justifyContent: "center",
        paddingHorizontal: spacing.lg,
        borderRadius: radii.full,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.border,
        backgroundColor: selected ? colors.primary : colors.surface,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ color: selected ? colors.onPrimary : colors.text }}>{label}</Text>
    </Pressable>
  );
}
