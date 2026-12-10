import type { ReactNode } from "react";
import { ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "./theme";

/** Contenedor de pantalla: fondo del tema, zonas seguras y desplazamiento. */
export function Screen({ children, edges = ["bottom"] }: { children: ReactNode; edges?: Array<"top" | "bottom"> }) {
  const { colors, spacing } = useTheme();
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: colors.background }}>
      <ScrollView
        // Con una cabecera nativa translúcida (iOS 26), sin esto el contenido queda debajo de ella.
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}
