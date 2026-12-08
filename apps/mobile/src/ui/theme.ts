import { useColorScheme } from "react-native";
import { colors, radii, spacing, typography, type ColorScheme } from "@fogarr/core/tokens";

/** Tema nativo: los mismos tokens que la web, en claro u oscuro según el sistema. */
export function useTheme() {
  const scheme: ColorScheme = useColorScheme() === "dark" ? "dark" : "light";
  return { scheme, colors: colors[scheme], spacing, radii, typography };
}

export type Theme = ReturnType<typeof useTheme>;
