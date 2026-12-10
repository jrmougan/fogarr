import { useState } from "react";
import { useTranslations } from "use-intl";
import { useDevices, useTestPush } from "@fogarr/core/client";
import { usePush, type PushState } from "@/core/push";
import { Button, Card, Text } from "@/ui";

const STATE_KEY: Record<PushState, string> = {
  on: "core.app.pushOn",
  off: "core.app.pushOff",
  denied: "core.app.pushDenied",
  undetermined: "core.app.pushUndetermined",
  unavailable: "core.app.pushUnavailable",
  error: "core.app.pushError",
};

/**
 * «Avisos en este dispositivo» (RF-NUC-91): estado, activar o desactivar (borra el *token* en
 * el servidor) y «Enviar aviso de prueba» (RF-NUC-91 e).
 */
export function PushCard() {
  const t = useTranslations();
  const push = usePush();
  const test = useTestPush();
  // Este dispositivo, según el servidor (`current`), para el aviso de prueba.
  const { data: devices } = useDevices();
  const deviceId = devices?.items.find((device) => device.current)?.id ?? null;
  const [testResult, setTestResult] = useState<"queued" | "failed" | null>(null);
  const canEnable = push.state === "off" || push.state === "undetermined" || push.state === "denied" || push.state === "error";

  return (
    <Card title={t("core.app.pushTitle")}>
      <Text variant={push.state === "error" ? "danger" : "muted"} testID="push-state">
        {t(STATE_KEY[push.state])}
      </Text>
      {canEnable ? <Button label={t("core.app.pushEnable")} disabled={push.busy} onPress={() => void push.enable()} testID="push-enable" /> : null}
      {push.state === "on" ? (
        <>
          <Button
            label={t("core.app.pushTest")}
            variant="secondary"
            disabled={test.isPending || !deviceId}
            onPress={() => {
              if (!deviceId) return;
              setTestResult(null);
              test.mutate({ deviceId }, { onSuccess: () => setTestResult("queued"), onError: () => setTestResult("failed") });
            }}
            testID="push-test"
          />
          <Button label={t("core.app.pushDisable")} variant="secondary" disabled={push.busy} onPress={() => void push.disable()} testID="push-disable" />
        </>
      ) : null}
      {testResult === "queued" ? <Text variant="muted">{t("core.app.pushTestQueued")}</Text> : null}
      {testResult === "failed" ? <Text variant="danger">{t("core.app.pushTestFailed")}</Text> : null}
    </Card>
  );
}
