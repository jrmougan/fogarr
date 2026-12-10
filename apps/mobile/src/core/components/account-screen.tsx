import { useState } from "react";
import { Alert, View } from "react-native";
import { useTranslations } from "use-intl";
import { API_REVISION } from "@fogarr/api/revision";
import { clientIdentity } from "@/core/api";
import { openInBrowser, useConnection, webUrl } from "@/core/auth";
import { Button, Card, Screen, Text } from "@/ui";
import { PendingBadge } from "./pending-badge";
import { ProfileImageCard } from "./profile-image-card";
import { PushCard } from "./push-card";
import { ServerStatusCard } from "./server-status-card";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
      <Text variant="muted">{label}</Text>
      <Text style={{ flexShrink: 1, textAlign: "right" }}>{value}</Text>
    </View>
  );
}

/**
 * Cuenta en la aplicación (`/account`, primer corte): quién está conectado, «Este
 * dispositivo» (servidor, versión), la imagen de perfil (por la cola de escrituras), sus avisos
 * push y «Desvincular este dispositivo» (RF-NUC-156). El resto de la cuenta se abre en la web.
 */
export default function AccountScreen() {
  const t = useTranslations();
  const connection = useConnection();
  const { server, user } = connection;
  const [busy, setBusy] = useState(false);
  const identity = clientIdentity();

  function confirmUnpair() {
    Alert.alert(t("core.app.unpairTitle"), t("core.app.unpairBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("core.app.unpair"),
        style: "destructive",
        onPress: () => {
          setBusy(true);
          void connection.unpair().then(({ serverNotified }) => {
            if (!serverNotified) Alert.alert(t("core.app.unpair"), t("core.app.unpairNotNotified"));
          });
        },
      },
    ]);
  }

  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.app.accountTitle")}</Text>
      <PendingBadge />
      {user ? (
        <Card title={user.name}>
          {user.email ? <Text variant="muted">{user.email}</Text> : null}
          {server ? (
            <Button label={t("core.app.openAccountWeb")} variant="secondary" onPress={() => void openInBrowser(webUrl(server.url, "/account"))} />
          ) : null}
        </Card>
      ) : null}
      <ProfileImageCard />
      <Card title={t("core.app.thisDevice")}>
        {server ? <Row label={t("core.app.instanceLabel")} value={server.instanceName} /> : null}
        {server ? <Row label={t("core.app.addressLabel")} value={server.url} /> : null}
        <Row label={t("core.app.appVersion")} value={`${identity.version}${identity.build ? ` (${identity.build})` : ""}`} />
        <Row label={t("core.server.apiRevision")} value={`r${API_REVISION}`} />
      </Card>
      <PushCard />
      <ServerStatusCard />
      <Button
        disabled={busy}
        label={busy ? t("core.app.unpairing") : t("core.app.unpair")}
        variant="secondary"
        onPress={confirmUnpair}
        testID="unpair"
      />
    </Screen>
  );
}
