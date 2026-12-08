import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useConnection } from "@/core/auth";
import { Button, Screen, Text } from "@/ui";
import { ServerStatusCard } from "./server-status-card";

/**
 * Pantalla de inicio tras conectar: muestra el servidor (endpoint `meta`, cliente tipado
 * compartido) y da paso al hogar.
 * TODO(mobile): selector real de hogares (`contract.core.households.list`) tras el emparejamiento.
 */
export default function HouseholdsScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { serverUrl, disconnect } = useConnection();
  return (
    <Screen>
      <Text variant="title">{t("core.brand.name")}</Text>
      <Text variant="muted">{serverUrl}</Text>
      <ServerStatusCard />
      <Button label={t("core.app.enterPreview")} onPress={() => router.push("/h/preview")} testID="enter-preview" />
      <Button
        label={t("core.app.changeServer")}
        variant="secondary"
        onPress={() => {
          disconnect();
          router.replace("/server");
        }}
      />
    </Screen>
  );
}
