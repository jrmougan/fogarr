import { useEffect, useState, useSyncExternalStore } from "react";
import { Redirect, useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import type { ServerMeta } from "@fogarr/core/contract";
import { deviceInfo, pairLinkInbox, useConnection, type PairFailure } from "@/core/auth";
import { Button, Card, Screen, Text } from "@/ui";
import { pairFailureKey } from "./pair-failure";

type Check = { state: "checking" } | { state: "ok"; meta: ServerMeta } | { state: "failed"; problem: "unreachable" | "notFogarr" };
const CHECKING: Check = { state: "checking" };

/**
 * Destino de `fogarr://pair` con `server` y `code` (QR escaneado o abierto por el sistema):
 * enseña el servidor y pide confirmación ANTES de conectar con él (RF-NUC-154). La vuelta del
 * flujo A no llega aquí: la recoge el emparejamiento en curso (`@/core/auth`).
 */
export default function PairScreen() {
  const t = useTranslations();
  const router = useRouter();
  const connection = useConnection();
  const qr = useSyncExternalStore(pairLinkInbox.subscribe, pairLinkInbox.peekQr);
  /** Resultado de comprobar un servidor; si el QR cambia, vuelve a «comprobando». */
  const [checked, setChecked] = useState<{ server: string; check: Check } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PairFailure | null>(null);

  const server = qr?.server;
  const { probe, block } = connection;
  useEffect(() => {
    if (!server) return;
    let cancelled = false;
    void probe(server).then((result) => {
      if (cancelled) return;
      if (result.status === "ok") setChecked({ server, check: { state: "ok", meta: result.meta } });
      else if (result.status === "incompatible") {
        block({ reason: result.verdict, serverVersion: result.meta.serverVersion });
        router.replace("/incompatible");
      } else setChecked({ server, check: { state: "failed", problem: result.status === "not-fogarr" ? "notFogarr" : "unreachable" } });
    });
    return () => {
      cancelled = true;
    };
  }, [block, probe, router, server]);

  if (!qr) return <Redirect href="/" />;
  const check = checked?.server === qr.server ? checked.check : CHECKING;

  async function confirm() {
    if (!qr) return;
    setBusy(true);
    setFailure(null);
    const outcome = await connection.pairing.redeemCode(qr.server, qr.code, deviceInfo());
    setBusy(false);
    if (outcome.ok) {
      pairLinkInbox.clearQr();
      router.replace("/households");
    } else if (outcome.reason === "client-too-old") {
      pairLinkInbox.clearQr();
      block({ reason: "client-too-old" });
      router.replace("/incompatible");
    } else {
      setFailure(outcome.reason);
    }
  }

  function cancel() {
    pairLinkInbox.clearQr();
    router.replace("/server");
  }

  let host = qr.server;
  try {
    host = new URL(qr.server).host;
  } catch {
    // Se enseña la dirección entera.
  }

  return (
    <Screen edges={["top", "bottom"]}>
      {check.state === "checking" ? <Text variant="muted">{t("core.app.qrChecking")}</Text> : null}
      {check.state === "failed" ? (
        <Text variant="danger">{check.problem === "notFogarr" ? t("core.server.notFogarr") : t("core.server.unreachable")}</Text>
      ) : null}
      {check.state === "ok" ? (
        <>
          <Text variant="title">{t("core.app.qrConfirmTitle", { instance: check.meta.instanceName })}</Text>
          <Card>
            <Text testID="qr-server">{t("core.app.qrConfirmBody", { host })}</Text>
            <Text variant="muted">{qr.server}</Text>
          </Card>
          {qr.insecureLocal ? <Text variant="danger">{t("core.app.connectLocalWarning")}</Text> : null}
          {check.meta.features.devicePairing === false ? (
            <Text variant="danger">{t("core.devices.disabled")}</Text>
          ) : (
            <Button
              disabled={busy}
              label={busy ? t("core.app.pairing") : t("core.app.pairAction")}
              onPress={() => void confirm()}
              testID="qr-confirm"
            />
          )}
        </>
      ) : null}
      {failure ? <Text variant="danger">{t(pairFailureKey(failure))}</Text> : null}
      <Button label={t("common.cancel")} variant="secondary" disabled={busy} onPress={cancel} />
    </Screen>
  );
}
