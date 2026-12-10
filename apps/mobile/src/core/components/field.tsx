import { TextInput, View, type TextInputProps } from "react-native";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { Text, useTheme } from "@/ui";

interface FieldProps extends Omit<TextInputProps, "style" | "accessibilityLabel"> {
  label: string;
  /** La etiqueta solo para lectores de pantalla (el título de la pantalla ya la dice). */
  hideLabel?: boolean;
  invalid?: boolean;
}

/** Campo de texto con etiqueta, sin autocorrección (direcciones y códigos). */
export function Field({ label, hideLabel = false, invalid = false, ...props }: FieldProps) {
  const { colors, radii, spacing, typography } = useTheme();
  return (
    <View style={{ gap: spacing.xs }}>
      {hideLabel ? null : <Text variant="muted">{label}</Text>}
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        autoCorrect={false}
        placeholderTextColor={colors.textMuted}
        {...props}
        style={{
          minHeight: MIN_TOUCH_TARGET,
          borderWidth: 1,
          borderColor: invalid ? colors.danger : colors.border,
          borderRadius: radii.md,
          paddingHorizontal: spacing.md,
          color: colors.text,
          backgroundColor: colors.surface,
          fontSize: typography.size.md,
        }}
      />
    </View>
  );
}
