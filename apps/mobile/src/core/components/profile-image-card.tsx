import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "use-intl";
import { useCoreApi, useHouseholds } from "@fogarr/core/client";
import { Button, Card, Text } from "@/ui";
import { AttachmentUploader } from "./attachment-uploader";

/**
 * Imagen de perfil desde la aplicación (RF-NUC-12 con RF-NUC-73): la foto se sube al hogar
 * PERSONAL por la cola de escrituras y, cuando el servidor confirma el adjunto, pasa a ser el
 * avatar (`me.update { imageAttachmentId }`, destino `core.profileImage`). Es la forma de
 * ejercitar la subida de adjuntos hasta que llegue el ticket de Gastos (fase 4).
 */
export function ProfileImageCard() {
  const t = useTranslations();
  const api = useCoreApi();
  const queryClient = useQueryClient();
  const { data: me } = useQuery(api.me.get.queryOptions({ input: {} }));
  const { data: households } = useHouseholds();
  const personal = households?.items.find((household) => household.type === "PERSONAL" && household.status === "ACTIVE") ?? null;
  const remove = useMutation(api.me.update.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.me.key() }) }));
  const hasImage = Boolean(me?.imageAttachment);

  return (
    <Card title={t("core.app.profileImageTitle")}>
      {/* Sin respuesta de `me` (p. ej. sin conexión al abrir) no se sabe: mejor no decir nada. */}
      {me ? (
        <Text variant="muted" testID="profile-image-state">
          {hasImage ? t("core.app.profileImageSet") : t("core.app.profileImageNone")}
        </Text>
      ) : null}
      {personal ? (
        <>
          <Text variant="muted">{t("core.app.profileImageHint")}</Text>
          <AttachmentUploader householdId={personal.id} purpose="core.profileImage" />
          {hasImage ? (
            <Button
              label={t("core.app.profileImageRemove")}
              variant="secondary"
              disabled={remove.isPending}
              onPress={() => remove.mutate({ imageAttachmentId: null })}
              testID="profile-image-remove"
            />
          ) : null}
        </>
      ) : households ? (
        <Text variant="muted">{t("core.app.profileImageNoPersonal")}</Text>
      ) : null}
    </Card>
  );
}
