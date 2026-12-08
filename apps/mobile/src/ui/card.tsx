import type { ReactNode } from "react";
import { View } from "react-native";
import { Text } from "./text";
import { useTheme } from "./theme";

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  const { colors, radii, spacing } = useTheme();
  return (
    <View
      style={{
        backgroundColor: colors.surface,
        borderColor: colors.border,
        borderWidth: 1,
        borderRadius: radii.lg,
        padding: spacing.lg,
        gap: spacing.sm,
      }}
    >
      {title ? <Text variant="heading">{title}</Text> : null}
      {children}
    </View>
  );
}
