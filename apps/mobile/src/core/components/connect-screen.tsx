import { useState } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import type { ServerMeta } from "@fogarr/core/contract";
import { normalizePairingCode } from "@fogarr/core/kernel";
import { deviceInfo, normalizeServerUrl, openPairSession, useConnection, type PairFailure } from "@/core/auth";
import { Button, Card, Screen, Text } from "@/ui";
import { Field } from "./field";
import { pairFailureKey } from "./pair-failure";

type Problem = "connectInvalidUrl" | "connectInsecure" | "unreachable" | "notFogarr";

interface Confirmed {
  url: string;
  meta: ServerMeta;
  insecureLocal: boolean;
}

/**
 * Conexión con el servidor (RF-NUC-152): dirección → `meta` → confirmar la instancia →
 * emparejar en el navegador (flujo A, RF-NUC-153) o con el código (flujo B, RF-NUC-154).
 * «Escanear código QR» lleva a `scan`.
 */
export default function ConnectScreen() {
  const t = useTranslations();
  const router = useRouter();
  const connection = useConnection();
  const [value, setValue] = useState("");
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirmed, setConfirmed] = useState<Confirmed | null>(null);
  const [code, setCode] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState<"browser" | "code" | null>(null);
  const [failure, setFailure] = useState<PairFailure | "not-finished" | "code-format" | null>(null);

  const normalized = normalizeServerUrl(value);

  async function check() {
    if (!normalized.ok) {
      setProblem(normalized.reason === "insecure" ? "connectInsecure" : "connectInvalidUrl");
      return;
    }
    setChecking(true);
    setProblem(null);
    const result = await connection.probe(normalized.url);
    setChecking(false);
    if (result.status === "ok") {
      connection.dismissNotice();
      setConfirmed({ url: normalized.url, meta: result.meta, insecureLocal: normalized.insecureLocal });
    } else if (result.status === "incompatible") {
      connection.block({ reason: result.verdict, serverVersion: result.meta.serverVersion });
      router.push("/incompatible");
    } else {
      setProblem(result.status === "not-fogarr" ? "notFogarr" : "unreachable");
    }
  }

  function finish(outcome: Awaited<ReturnType<typeof connection.pairing.redeemCode>>) {
    if (outcome.ok) {
      router.replace("/households");
      return;
    }
    if (outcome.reason === "client-too-old") {
      connection.block({ reason: "client-too-old" });
      router.push("/incompatible");
      return;
    }
    setFailure(outcome.reason);
  }

  async function pairInBrowser() {
    if (!confirmed) return;
    setBusy("browser");
    setFailure(null);
    try {
      const { pairUrl } = await connection.pairing.start(confirmed.url, deviceInfo());
      const returned = await openPairSession(pairUrl);
      // En Android la vuelta puede llegar también como enlace del sistema: los dos caminos
      // comparten el mismo canje (`handleReturn` devuelve el mismo resultado).
      const outcome = returned ? connection.pairing.handleReturn(returned) : null;
      if (outcome) finish(await outcome);
      else setFailure("not-finished");
    } catch {
      setFailure("not-finished");
    } finally {
      setBusy(null);
    }
  }

  async function pairWithCode() {
    if (!confirmed) return;
    const normalizedCode = normalizePairingCode(code);
    if (!normalizedCode) {
      setFailure("code-format");
      return;
    }
    setBusy("code");
    setFailure(null);
    const outcome = await connection.pairing.redeemCode(confirmed.url, normalizedCode, deviceInfo());
    setBusy(null);
    finish(outcome);
  }

  const problemText: Record<Problem, string> = {
    connectInvalidUrl: t("core.app.connectInvalidUrl"),
    connectInsecure: t("core.app.connectInsecure"),
    unreachable: t("core.server.unreachable"),
    notFogarr: t("core.server.notFogarr"),
  };
  const failureText =
    failure === "not-finished"
      ? t("core.app.pairNotFinished")
      : failure === "code-format"
        ? t("core.app.codeInvalidFormat")
        : failure
          ? t(pairFailureKey(failure))
          : null;

  if (confirmed) {
    const pairingDisabled = confirmed.meta.features.devicePairing === false;
    return (
      <Screen edges={["top", "bottom"]}>
        <Text variant="title">{t("core.app.confirmTitle")}</Text>
        <Card>
          <Text variant="muted">{t("core.app.instanceLabel")}</Text>
          <Text testID="instance-name">{confirmed.meta.instanceName}</Text>
          <Text variant="muted">{t("core.app.addressLabel")}</Text>
          <Text testID="server-address">{confirmed.url}</Text>
        </Card>
        {confirmed.insecureLocal ? <Text variant="danger">{t("core.app.connectLocalWarning")}</Text> : null}
        {pairingDisabled ? (
          <Text variant="danger">{t("core.devices.disabled")}</Text>
        ) : (
          <>
            <Text variant="muted">{t("core.app.pairBrowserHint")}</Text>
            <Button
              disabled={busy !== null}
              label={busy === "browser" ? t("core.app.pairWaiting") : t("core.app.pairBrowser")}
              onPress={() => void pairInBrowser()}
              testID="pair-browser"
            />
            {showCode ? (
              <View style={{ gap: 8 }}>
                <Field
                  label={t("core.app.codeLabel")}
                  value={code}
                  onChangeText={(text) => {
                    setCode(text);
                    setFailure(null);
                  }}
                  placeholder={t("core.app.codePlaceholder")}
                  autoCapitalize="characters"
                  onSubmitEditing={() => void pairWithCode()}
                  testID="pair-code"
                  invalid={failure === "code-format" || failure === "code-invalid"}
                />
                <Text variant="muted">{t("core.app.codeHint")}</Text>
                <Button
                  disabled={busy !== null || code.trim().length === 0}
                  label={busy === "code" ? t("core.app.pairing") : t("core.app.pairAction")}
                  onPress={() => void pairWithCode()}
                  testID="pair-code-submit"
                />
              </View>
            ) : (
              <Button label={t("core.app.haveCode")} variant="secondary" onPress={() => setShowCode(true)} testID="have-code" />
            )}
          </>
        )}
        {failureText ? <Text variant="danger">{failureText}</Text> : null}
        <Button
          label={t("core.app.otherAddress")}
          variant="secondary"
          disabled={busy !== null}
          onPress={() => {
            connection.pairing.cancel();
            setConfirmed(null);
            setFailure(null);
            setShowCode(false);
            setCode("");
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.app.connectTitle")}</Text>
      {connection.notice === "revoked" ? <Text variant="danger">{t("core.app.revokedNotice")}</Text> : null}
      <Text variant="muted">{t("core.app.connectHint")}</Text>
      <Field
        label={t("core.app.connectTitle")}
        hideLabel
        value={value}
        onChangeText={(text) => {
          setValue(text);
          setProblem(null);
        }}
        onSubmitEditing={() => void check()}
        placeholder={t("core.app.connectPlaceholder")}
        inputMode="url"
        keyboardType="url"
        returnKeyType="go"
        testID="server-url"
        invalid={problem !== null}
      />
      {normalized.ok && normalized.insecureLocal ? <Text variant="danger">{t("core.app.connectLocalWarning")}</Text> : null}
      {problem ? <Text variant="danger">{problemText[problem]}</Text> : null}
      <Button
        disabled={checking || value.trim().length === 0}
        label={checking ? t("core.app.connectChecking") : t("core.app.connectAction")}
        onPress={() => void check()}
        testID="connect"
      />
      <Button label={t("core.app.scanAction")} variant="secondary" onPress={() => router.push("/scan")} testID="scan" />
    </Screen>
  );
}
