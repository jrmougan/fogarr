import { openURL } from "expo-linking";
import { usePathname } from "expo-router";
import { useTranslations } from "use-intl";
import { useConnection } from "@/core/auth";
import { Button, Screen, Text } from "@/ui";

/**
 * Ruta no encontrada = «Abrir en la web»: una pantalla o un módulo que esta versión de la
 * aplicación no tiene se abre en la web del servidor, con la misma ruta.
 */
export default function OpenInWebScreen() {
  const t = useTranslations();
  const pathname = usePathname();
  const { serverUrl } = useConnection();
  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.app.openInWeb")}</Text>
      <Text>{t("core.app.openInWebBody")}</Text>
      <Text variant="muted">{pathname}</Text>
      {serverUrl ? <Button label={t("core.app.openInWeb")} onPress={() => void openURL(`${serverUrl}${pathname}`)} /> : null}
    </Screen>
  );
}
