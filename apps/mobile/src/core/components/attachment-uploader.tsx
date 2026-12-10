import { useState } from "react";
import { View } from "react-native";
import { useTranslations } from "use-intl";
import { deleteQuietly, pickPhoto, type PhotoSource } from "@/core/attachments";
import type { OutboxEntry } from "@/core/db";
import { failureReason, useOutbox, UPLOAD_PROCEDURE } from "@/core/outbox";
import { Button, Text } from "@/ui";

export interface AttachmentUploaderProps {
  householdId: string;
  /** Qué hacer con el adjunto cuando el servidor lo confirme (`core.profileImage`…). */
  purpose?: string;
  title?: string;
  disabled?: boolean;
  /** La foto ya está en la cola (se enviará sola). */
  onQueued?: (entry: OutboxEntry) => void;
}

/**
 * Cargador de fotos de la aplicación (RF-NUC-73, primer corte): «Hacer una foto» (cámara del
 * sistema) o «Elegir de la galería», preparación (2560 px, JPEG 0,85) y subida SIEMPRE por la
 * cola de escrituras, con su `Idempotency-Key`: sin conexión la foto espera y se envía sola.
 * Enseña el estado de lo que tiene en cola para ese hogar y destino (progreso, error,
 * reintentar). Lo reutilizará el ticket de Gastos (fase 4).
 * PENDIENTE: la pantalla de cámara propia (`expo-camera`), PDF (`expo-document-picker`) y la
 * galería `<AttachmentGallery>`.
 */
export function AttachmentUploader({ householdId, purpose, title, disabled = false, onQueued }: AttachmentUploaderProps) {
  const t = useTranslations();
  const outbox = useOutbox();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"denied" | "failed" | null>(null);
  const mine = outbox.entries.filter(
    (entry) => entry.procedure === UPLOAD_PROCEDURE && entry.householdId === householdId && entry.purpose === (purpose ?? null),
  );

  async function choose(source: PhotoSource) {
    setBusy(true);
    setProblem(null);
    try {
      const picked = await pickPhoto(source);
      if (picked.status === "denied") setProblem("denied");
      if (picked.status !== "picked") return;
      try {
        const entry = await outbox.enqueueUpload({ householdId, file: picked.file, ...(title ? { title } : {}), ...(purpose ? { purpose } : {}) });
        onQueued?.(entry);
      } finally {
        // La cola ya tiene su copia: la de la caché sobra.
        deleteQuietly(picked.file.uri);
      }
    } catch {
      setProblem("failed");
    } finally {
      setBusy(false);
    }
  }

  const off = disabled || busy || !outbox.active;
  return (
    <View style={{ gap: 8 }}>
      <Button label={t("core.outbox.takePhoto")} disabled={off} onPress={() => void choose("camera")} testID="uploader-camera" />
      <Button label={t("core.outbox.choosePhoto")} variant="secondary" disabled={off} onPress={() => void choose("library")} testID="uploader-library" />
      {problem === "denied" ? <Text variant="danger">{t("core.outbox.photoDenied")}</Text> : null}
      {problem === "failed" ? <Text variant="danger">{t("core.outbox.photoFailed")}</Text> : null}
      {mine.map((entry) => {
        const progress = outbox.progress[entry.id];
        const reason = failureReason(entry, (key) => t.has(key));
        return (
          <View key={entry.id} style={{ gap: 4 }} testID={`uploader-entry-${entry.id}`}>
            <Text variant={entry.status === "FAILED" ? "danger" : "muted"}>
              {entry.status === "SENDING"
                ? progress !== undefined
                  ? t("core.outbox.progress", { percent: Math.round(progress * 100) })
                  : t("core.outbox.statusSending")
                : entry.status === "FAILED"
                  ? t("core.outbox.statusFailed")
                  : t("core.outbox.queued")}
            </Text>
            {reason && entry.status === "FAILED" ? <Text variant="danger">{t(reason.key, reason.values)}</Text> : null}
            {entry.status === "FAILED" ? <Button label={t("core.outbox.retry")} variant="secondary" onPress={() => outbox.retry(entry.id)} /> : null}
          </View>
        );
      })}
    </View>
  );
}
