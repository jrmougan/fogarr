import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useTranslations } from "use-intl";
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import { openInBrowser, useConnection, webUrl } from "@/core/auth";
import { Button, Card, Icon, Screen, Text, useTheme } from "@/ui";

/**
 * Pantalla de un módulo que aún no tiene pantallas nativas (fase 4 en adelante): identidad,
 * nivel sin conexión y «Abrir en la web» con la misma ruta (RF-NUC-159).
 */
export function ModulePlaceholderScreen({ descriptor, specFile }: { descriptor: ModuleDescriptor; specFile: string }) {
  const t = useTranslations();
  const { colors, spacing } = useTheme();
  const { householdId } = useLocalSearchParams<{ householdId: string }>();
  const { server } = useConnection();
  const path = `/h/${householdId}${descriptor.routes.basePath}`;
  return (
    <Screen>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Icon name={descriptor.icon} size={28} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text variant="heading">{t(descriptor.nameKey)}</Text>
          <Text variant="muted">{t(descriptor.descriptionKey)}</Text>
        </View>
      </View>
      <Card>
        <Text>{t("core.app.moduleWebOnly")}</Text>
        {server ? <Button label={t("core.app.openInWeb")} onPress={() => void openInBrowser(webUrl(server.url, path))} /> : null}
        <Text variant="muted">
          {t("common.specification")}: docs/spec/{specFile}
        </Text>
        <Text variant="muted">{t(`core.module.offline.${descriptor.offline.level}`)}</Text>
      </Card>
    </Screen>
  );
}
