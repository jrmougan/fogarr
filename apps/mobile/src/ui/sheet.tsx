import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { Icon } from "./icon";
import { Text } from "./text";
import { useTheme } from "./theme";

/**
 * Hoja inferior (formularios y menús): un `Modal` nativo con título y botón de cerrar. En iOS
 * se presenta como hoja (`pageSheet`) y se cierra deslizando; en Android, con el botón «Atrás».
 */
export function Sheet({ visible, title, closeLabel, onClose, children, testID }: { visible: boolean; title: string; closeLabel: string; onClose: () => void; children: ReactNode; testID?: string }) {
  const { colors, spacing } = useTheme();
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose} onDismiss={onClose}>
      <SafeAreaView edges={["bottom"]} style={{ flex: 1, backgroundColor: colors.background }} testID={testID}>
        <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
          <View style={{ flexDirection: "row", alignItems: "center", padding: spacing.lg, gap: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            <Text variant="heading" style={{ flex: 1 }} accessibilityRole="header">
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              onPress={onClose}
              style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET, alignItems: "center", justifyContent: "center" }}
            >
              <Icon name="X" color={colors.text} size={22} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
