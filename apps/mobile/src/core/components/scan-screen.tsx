import { useRef, useState } from "react";
import { View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { pairLinkInbox, parsePairLink } from "@/core/auth";
import { Button, Screen, Text, useTheme } from "@/ui";

/**
 * Escaneo del QR de `/account/devices` (RF-NUC-154). El contenido se valida (zod) y el
 * servidor que trae NO se usa todavía: `/pair` lo enseña y pide confirmación. El QR no
 * pasa por los parámetros de navegación.
 */
export default function ScanScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { colors, radii } = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const [invalid, setInvalid] = useState(false);
  const handled = useRef(false);

  function onScanned(data: string) {
    if (handled.current) return;
    const link = parsePairLink(data);
    if (link?.kind === "qr" && pairLinkInbox.offerQr(link)) {
      handled.current = true;
      router.replace("/pair");
      return;
    }
    setInvalid(true);
  }

  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.app.scanTitle")}</Text>
      <Text variant="muted">{t("core.app.scanHint")}</Text>
      {!permission ? null : permission.granted ? (
        <View style={{ aspectRatio: 1, borderRadius: radii.lg, overflow: "hidden", borderWidth: 1, borderColor: colors.border }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={({ data }) => onScanned(data)}
          />
        </View>
      ) : (
        <>
          <Text>{permission.canAskAgain ? t("core.app.scanPermission") : t("core.app.scanDenied")}</Text>
          {permission.canAskAgain ? <Button label={t("core.app.scanGrant")} onPress={() => void requestPermission()} /> : null}
        </>
      )}
      {invalid ? <Text variant="danger">{t("core.app.scanNotFogarr")}</Text> : null}
      <Button label={t("common.back")} variant="secondary" onPress={() => router.replace("/server")} />
    </Screen>
  );
}
