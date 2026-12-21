import { useId, useRef, type ChangeEvent } from "react";
import { useTranslations } from "use-intl";
import { useUploadAttachment } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import { ATTACHMENT_ACCEPTED_TYPES } from "@fogarr/core/lib/attachments";
import { errorText } from "@/core/api";
import { prepareImage } from "@/core/attachments";
import { Button } from "@/ui";

const IMAGE_TYPES = ATTACHMENT_ACCEPTED_TYPES.filter((type) => type.startsWith("image/"));

export interface AttachmentUploaderProps {
  householdId: string;
  /**
   * Solo imágenes (un avatar, una foto) o también PDF. `document` es lo mismo que `any` con el
   * texto «Elegir un fichero» (RF-NUC-73): el nombre que comparten la web y la aplicación.
   */
  accept?: "image" | "any" | "document";
  /** Texto del botón; por defecto, «Subir un fichero» o «Subir una imagen». */
  label?: string;
  disabled?: boolean;
  /** En un móvil abre directamente la cámara trasera; en un ordenador, el selector de ficheros. */
  capture?: boolean;
  /** El adjunto ya está en el servidor, SIN enlazar: quien usa el componente decide a qué se enlaza. */
  onUploaded: (attachment: Attachment) => void | Promise<void>;
}

/**
 * Botón que sube un fichero al hogar (RF-NUC-70). El `accept` del selector es una ayuda: el
 * tipo lo decide el servidor mirando el contenido, y su rechazo se muestra aquí.
 */
export function AttachmentUploader({ householdId, accept = "any", label, disabled = false, capture = false, onUploaded }: AttachmentUploaderProps) {
  const t = useTranslations();
  const upload = useUploadAttachment();
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const chosen = event.target.files?.[0];
    // Se vacía para que elegir otra vez el MISMO fichero vuelva a dispararlo.
    event.target.value = "";
    if (!chosen || upload.isPending) return;
    try {
      const attachment = await upload.mutateAsync({ householdId, file: await prepareImage(chosen) });
      await onUploaded(attachment);
    } catch {
      // el error queda en `upload.error`
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        accept={(accept === "image" ? IMAGE_TYPES : ATTACHMENT_ACCEPTED_TYPES).join(",")}
        {...(capture ? { capture: "environment" as const } : {})}
        onChange={(event) => void choose(event)}
        data-testid="attachment-input"
      />
      <Button
        variant="secondary"
        className="self-start"
        disabled={disabled || upload.isPending}
        aria-describedby={upload.isError ? errorId : undefined}
        onClick={() => input.current?.click()}
        data-testid="attachment-upload"
      >
        {upload.isPending
          ? t("core.attachments.uploading")
          : (label ?? t(accept === "image" ? "core.attachments.chooseImage" : accept === "document" ? "core.attachments.chooseDocument" : "core.attachments.choose"))}
      </Button>
      {upload.isError ? (
        <p id={errorId} role="alert" className="text-sm text-danger" data-testid="attachment-error">
          {errorText(upload.error) ?? t("core.attachments.failed")}
        </p>
      ) : null}
    </div>
  );
}
