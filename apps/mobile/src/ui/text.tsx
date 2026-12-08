import { Text as NativeText, type TextProps as NativeTextProps } from "react-native";
import { useTheme } from "./theme";

export interface TextProps extends NativeTextProps {
  variant?: "body" | "muted" | "title" | "heading" | "danger";
}

export function Text({ variant = "body", style, ...props }: TextProps) {
  const { colors, typography } = useTheme();
  const base = {
    body: { color: colors.text, fontSize: typography.size.md },
    muted: { color: colors.textMuted, fontSize: typography.size.sm },
    title: { color: colors.text, fontSize: typography.size.xxl, fontWeight: typography.weight.bold },
    heading: { color: colors.text, fontSize: typography.size.lg, fontWeight: typography.weight.bold },
    danger: { color: colors.danger, fontSize: typography.size.md },
  }[variant];
  return <NativeText accessibilityRole={variant === "title" ? "header" : undefined} style={[base, style]} {...props} />;
}
