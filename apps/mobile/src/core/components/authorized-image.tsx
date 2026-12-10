import { useEffect, useState } from "react";
import { ActivityIndicator, Image, View, type ImageStyle, type StyleProp } from "react-native";
import { useTranslations } from "use-intl";
import { networkFetch } from "@/core/api";
import { attachmentImageStore, loadAttachmentImage, type AttachmentVariant } from "@/core/attachments";
import { useConnection } from "@/core/auth";
import { Text, useTheme } from "@/ui";

type State = { status: "loading" } | { status: "ready"; uri: string } | { status: "error"; notFound: boolean };
type Loaded = { key: string; state: State };

const send = networkFetch((request, init) => fetch(request, init));

/**
 * Imagen de un adjunto del hogar (RF-NUC-71): miniatura u original, pedida con la credencial
 * del dispositivo en la cabecera y guardada en el dispositivo (se ve sin conexión una vez
 * abierta, apartado 6.6 de Gastos). El servidor decide quién la ve: de otro hogar, 404.
 */
export function AuthorizedImage({
  householdId,
  attachmentId,
  variant,
  style,
  accessibilityLabel,
  testID,
}: {
  householdId: string;
  attachmentId: string;
  variant: AttachmentVariant;
  style: StyleProp<ImageStyle>;
  accessibilityLabel: string;
  testID?: string;
}) {
  const t = useTranslations();
  const { colors } = useTheme();
  const { server, authorized, requestHeaders } = useConnection();
  const serverUrl = server?.url ?? null;
  const serverId = server?.serverId ?? null;
  // El resultado va con la imagen que lo pidió: al cambiar de imagen se ve «cargando» sin
  // tener que reiniciar el estado dentro del efecto.
  const key = `${serverId}|${householdId}|${attachmentId}|${variant}`;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const state: State = loaded?.key === key ? loaded.state : { status: "loading" };

  useEffect(() => {
    if (!serverUrl || !serverId || !authorized) return;
    let live = true;
    loadAttachmentImage({ serverUrl, householdId, attachmentId, variant, authorized, fetch: (request) => send(request), files: attachmentImageStore(serverId), headers: requestHeaders })
      .then((uri) => live && setLoaded({ key, state: { status: "ready", uri } }))
      .catch((error: unknown) => {
        const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : 0;
        if (live) setLoaded({ key, state: { status: "error", notFound: status === 404 } });
      });
    return () => {
      live = false;
    };
  }, [attachmentId, authorized, householdId, key, requestHeaders, serverId, serverUrl, variant]);

  if (state.status === "ready") return <Image source={{ uri: state.uri }} style={style} accessibilityLabel={accessibilityLabel} resizeMode="contain" testID={testID} />;
  return (
    <View style={[style, { alignItems: "center", justifyContent: "center", backgroundColor: colors.surface }]} accessibilityLabel={accessibilityLabel} testID={testID}>
      {state.status === "loading" ? (
        <ActivityIndicator />
      ) : (
        <Text variant="muted" style={{ textAlign: "center" }}>
          {t(state.notFound ? "core.app.imageNotFound" : "core.app.imageUnavailable")}
        </Text>
      )}
    </View>
  );
}
