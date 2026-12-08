import { useState } from "react";
import { TextInput } from "react-native";
import { useRouter } from "expo-router";
import { useTranslations } from "use-intl";
import { MIN_TOUCH_TARGET } from "@fogarr/core/tokens";
import { normalizeServerUrl, useConnection } from "@/core/auth";
import { probeServer } from "@/core/compat";
import { Button, Screen, Text, useTheme } from "@/ui";

type Problem = "connectInvalidUrl" | "connectInsecure" | "unreachable" | "notFogarr" | "incompatible";

/**
 * Pantalla de conexión: el usuario escribe la dirección de su servidor, se valida, se
 * comprueba con `GET /api/v1/meta` y se guarda.
 * TODO(mobile/auth): escaneo del QR, «Probar con el servidor de demostración» y, tras
 * conectar, el emparejamiento del dispositivo.
 */
export default function ConnectScreen() {
  const t = useTranslations();
  const router = useRouter();
  const { colors, radii, spacing, typography } = useTheme();
  const { serverUrl, connect } = useConnection();
  const [value, setValue] = useState(serverUrl ?? "");
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const normalized = normalizeServerUrl(value);

  async function submit() {
    if (!normalized.ok) {
      setProblem(normalized.reason === "insecure" ? "connectInsecure" : "connectInvalidUrl");
      return;
    }
    setChecking(true);
    setProblem(null);
    const result = await probeServer(normalized.apiUrl);
    setChecking(false);
    if (result.status === "ok") {
      connect(normalized.url);
      router.replace("/households");
    } else {
      setProblem(result.status === "not-fogarr" ? "notFogarr" : result.status);
    }
  }

  const problemText: Record<Problem, string> = {
    connectInvalidUrl: t("core.app.connectInvalidUrl"),
    connectInsecure: t("core.app.connectInsecure"),
    unreachable: t("core.server.unreachable"),
    notFogarr: t("core.server.notFogarr"),
    incompatible: t("errors.CLIENT_TOO_OLD"),
  };

  return (
    <Screen edges={["top", "bottom"]}>
      <Text variant="title">{t("core.app.connectTitle")}</Text>
      <Text variant="muted">{t("core.app.connectHint")}</Text>
      <TextInput
        accessibilityLabel={t("core.app.connectTitle")}
        autoCapitalize="none"
        autoCorrect={false}
        inputMode="url"
        keyboardType="url"
        onChangeText={(text) => {
          setValue(text);
          setProblem(null);
        }}
        onSubmitEditing={() => void submit()}
        placeholder={t("core.app.connectPlaceholder")}
        placeholderTextColor={colors.textMuted}
        returnKeyType="go"
        testID="server-url"
        value={value}
        style={{
          minHeight: MIN_TOUCH_TARGET,
          borderWidth: 1,
          borderColor: problem ? colors.danger : colors.border,
          borderRadius: radii.md,
          paddingHorizontal: spacing.md,
          color: colors.text,
          backgroundColor: colors.surface,
          fontSize: typography.size.md,
        }}
      />
      {normalized.ok && normalized.insecureLocal ? <Text variant="muted">{t("core.app.connectLocalWarning")}</Text> : null}
      {problem ? <Text variant="danger">{problemText[problem]}</Text> : null}
      <Button
        disabled={checking || value.trim().length === 0}
        label={checking ? t("core.app.connectChecking") : t("core.app.connectAction")}
        onPress={() => void submit()}
        testID="connect"
      />
    </Screen>
  );
}
