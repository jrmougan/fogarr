import { View } from "react-native";
import { useTranslations } from "use-intl";
import { useServerMeta } from "@fogarr/core/client";
import { Button, Card, Text } from "@/ui";

function Row({ label, value, testID }: { label: string; value: string; testID?: string }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
      <Text variant="muted">{label}</Text>
      <Text testID={testID}>{value}</Text>
    </View>
  );
}

/**
 * Estado del servidor leído de `GET /api/v1/meta` con el hook compartido `useServerMeta`:
 * el MISMO código de datos que la tarjeta equivalente de la web (`apps/web/src/core/components`).
 */
export function ServerStatusCard() {
  const t = useTranslations();
  const { data, isPending, isError, refetch } = useServerMeta();
  return (
    <Card title={t("core.server.title")}>
      {isPending ? <Text variant="muted">{t("common.loading")}</Text> : null}
      {isError ? (
        <>
          <Text variant="danger">{t("core.server.unreachable")}</Text>
          <Button label={t("common.retry")} variant="secondary" onPress={() => void refetch()} />
        </>
      ) : null}
      {data ? (
        <>
          <Row label={t("core.server.instance")} value={data.instanceName} testID="instance-name" />
          <Row label={t("core.server.version")} value={data.serverVersion} />
          <Row label={t("core.server.apiRevision")} value={`v${data.api.version} · r${data.api.revision}`} />
        </>
      ) : null}
    </Card>
  );
}
