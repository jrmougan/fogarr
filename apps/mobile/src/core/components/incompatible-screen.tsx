import { useState } from "react";
import { Redirect, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { useConnection } from "@/core/auth";
import { Button, Screen, Text } from "@/ui";

/**
 * Bloqueo por incompatibilidad de versiones (RF-NUC-158). No borra nada local.
 * PENDIENTE: el enlace a la tienda («Actualiza la aplicación») y a la guía de actualización
 * del servidor, cuando existan la ficha de las tiendas y la guía publicada.
 */
export default function IncompatibleScreen() {
  const t = useTranslations();
  const router = useRouter();
  const connection = useConnection();
  const [checking, setChecking] = useState(false);
  const { blocked } = connection;
  if (!blocked) return <Redirect href="/" />;

  const paired = connection.status === "paired";
  const clientTooOld = blocked.reason === "client-too-old";

  async function recheck() {
    if (!paired) {
      connection.block(null);
      router.replace("/server");
      return;
    }
    setChecking(true);
    await connection.recheck();
    setChecking(false);
  }

  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{clientTooOld ? t("core.app.incompatibleClientTitle") : t("core.app.incompatibleServerTitle")}</Text>
      <Text>
        {clientTooOld
          ? t("core.app.incompatibleClientBody")
          : t("core.app.incompatibleServerBody", { version: blocked.serverVersion ?? "?" })}
      </Text>
      <Button
        disabled={checking}
        label={paired ? t("core.app.recheck") : t("core.app.changeServer")}
        onPress={() => void recheck()}
        testID="incompatible-recheck"
      />
    </Screen>
  );
}
