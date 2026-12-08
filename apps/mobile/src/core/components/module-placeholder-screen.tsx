import { View } from "react-native";
import { useTranslations } from "use-intl";
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import { Card, Icon, Screen, Text, useTheme } from "@/ui";

/** Pantalla provisional de un módulo en la aplicación: identidad, nivel sin conexión y especificación. */
export function ModulePlaceholderScreen({ descriptor, specFile }: { descriptor: ModuleDescriptor; specFile: string }) {
  const t = useTranslations();
  const { colors, spacing } = useTheme();
  return (
    <Screen>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
        <Icon name={descriptor.icon} size={28} color={colors.primary} />
        <View style={{ flex: 1 }}>
          <Text variant="heading">{t("core.module.placeholderTitle", { name: t(descriptor.nameKey) })}</Text>
          <Text variant="muted">{t(descriptor.descriptionKey)}</Text>
        </View>
      </View>
      <Card>
        <Text>{t("core.module.placeholderBody")}</Text>
        <Text variant="muted">
          {t("common.specification")}: docs/spec/{specFile}
        </Text>
        <Text variant="muted">{t(`core.module.offline.${descriptor.offline.level}`)}</Text>
      </Card>
    </Screen>
  );
}
