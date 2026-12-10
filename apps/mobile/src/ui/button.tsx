import { Pressable, StyleSheet, Text } from "react-native";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { useTheme } from "./theme";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  testID?: string;
}

export function Button({ label, onPress, variant = "primary", disabled = false, testID }: ButtonProps) {
  const { colors, radii, spacing, typography } = useTheme();
  const primary = variant === "primary";
  const danger = variant === "danger";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: primary ? colors.primary : colors.surface,
          borderColor: primary ? colors.primary : danger ? colors.danger : colors.border,
          borderRadius: radii.md,
          paddingHorizontal: spacing.lg,
          opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
        },
      ]}
    >
      <Text
        style={{
          color: primary ? colors.onPrimary : danger ? colors.danger : colors.text,
          fontSize: typography.size.md,
          fontWeight: typography.weight.medium,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: { minHeight: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center", borderWidth: 1 },
});
