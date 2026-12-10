import { usePathname, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { openInBrowser, useConnection, webUrl } from "@/core/auth";
import { Button, Screen, Text } from "@/ui";

/**
 * Ruta no encontrada = «Abrir en la web» (RF-NUC-159): una pantalla que esta versión de la
 * aplicación no tiene se abre en el navegador del sistema, con la MISMA ruta del servidor
 * emparejado. Nunca lleva la credencial del dispositivo.
 */
export default function OpenInWebScreen() {
  const t = useTranslations();
  const router = useRouter();
  const pathname = usePathname();
  const { server } = useConnection();
  const target = server ? webUrl(server.url, pathname) : null;
  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.app.openInWeb")}</Text>
      <Text>{t("core.app.openInWebBody")}</Text>
      {target ? <Text variant="muted">{target}</Text> : null}
      {target ? <Button label={t("core.app.openInWeb")} onPress={() => void openInBrowser(target)} testID="open-in-web" /> : null}
      <Button label={t("common.back")} variant="secondary" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
    </Screen>
  );
}
