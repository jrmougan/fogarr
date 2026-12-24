import { useState } from "react";
import { useTranslations } from "use-intl";
import { useAttachments, useRemoveAttachment, type AttachmentEntityRef } from "@fogarr/core/client";
import type { Attachment } from "@fogarr/core/contract";
import type { AttachmentRole } from "@fogarr/core/lib/attachments";
import { errorStatus, failureText } from "@/core/api";
import { attachmentUrl } from "@/core/attachments";
import { can, type HouseholdView } from "@/core/household";
import { Button, ConfirmDialog, Icon } from "@/ui";
import { AttachmentImage } from "./attachment-image";
import { ImageViewer } from "./image-viewer";

const isImage = (attachment: Attachment) => attachment.mimeType.startsWith("image/");
const nameOf = (attachment: Attachment) => attachment.title ?? attachment.originalName;

export interface AttachmentGridProps {
  household: HouseholdView;
  attachments: readonly Attachment[];
  /** Se puede borrar desde aquí (si además se tiene permiso). Los ficheros de un documento se quitan al editarlo. */
  removable?: boolean;
}

/**
 * Miniaturas de unos adjuntos ya leídos (RF-NUC-73): las imágenes se abren enteras en un
 * diálogo; los PDF, en otra pestaña (la descarga la sirve la API con la sesión, RF-NUC-71). Un
 * adjunto que ya no se puede cargar (borrado, sin acceso: 404) desaparece sin romper el resto.
 */
export function AttachmentGrid({ household, attachments, removable = true }: AttachmentGridProps) {
  const t = useTranslations();
  const remove = useRemoveAttachment();
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const [viewing, setViewing] = useState<Attachment | null>(null);
  const [removing, setRemoving] = useState<Attachment | null>(null);
  const elevated = household.member.role === "OWNER" || household.member.role === "ADMIN";
  const canRemove = (attachment: Attachment) =>
    removable && household.status !== "ARCHIVED" && can(household, "core.attachment.delete") && (elevated || attachment.uploadedByMemberId === household.member.id);
  const visible = attachments.filter((attachment) => !broken.has(attachment.id));
  if (visible.length === 0) return null;

  return (
    <>
      <ul className="flex flex-wrap gap-3" data-testid="attachment-gallery">
        {visible.map((attachment) => (
          <li key={attachment.id} className="flex w-32 flex-col gap-1" data-testid="attachment-gallery-item" data-kind={isImage(attachment) ? "image" : "file"}>
            {isImage(attachment) ? (
              <button
                type="button"
                onClick={() => setViewing(attachment)}
                aria-label={t("core.attachments.gallery.open", { name: nameOf(attachment) })}
                className="rounded-card focus-visible:outline-2 focus-visible:outline-primary"
              >
                <AttachmentImage
                  householdId={household.id}
                  attachmentId={attachment.id}
                  alt={nameOf(attachment)}
                  variant={attachment.hasThumb ? "thumb" : "original"}
                  className="size-32"
                  onError={() => setBroken((current) => new Set([...current, attachment.id]))}
                />
              </button>
            ) : (
              <a
                href={attachmentUrl(household.id, attachment.id)}
                target="_blank"
                rel="noopener noreferrer"
                className="flex size-32 flex-col items-center justify-center gap-2 rounded-card border border-border bg-surface p-2 text-center text-xs text-text hover:bg-background"
                aria-label={t("core.attachments.gallery.download", { name: nameOf(attachment) })}
                data-testid="attachment-gallery-file"
              >
                <Icon name="FileText" size={32} />
                <span className="line-clamp-2 break-all">{nameOf(attachment)}</span>
              </a>
            )}
            {canRemove(attachment) ? (
              <Button variant="ghost" className="self-start px-2" onClick={() => setRemoving(attachment)} aria-label={t("core.attachments.gallery.remove", { name: nameOf(attachment) })}>
                <Icon name="Trash2" size={16} />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {remove.isError ? (
        <p role="alert" className="text-sm text-danger">
          {failureText(remove.error, t)}
        </p>
      ) : null}
      <ImageViewer householdId={household.id} image={viewing ? { id: viewing.id, name: nameOf(viewing) } : null} onClose={() => setViewing(null)} />
      <ConfirmDialog
        open={removing !== null}
        title={t("core.attachments.gallery.removeTitle")}
        confirmLabel={t("core.attachments.gallery.removeConfirm")}
        cancelLabel={t("common.cancel")}
        danger
        pending={remove.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate({ householdId: household.id, attachmentId: removing.id }, { onSuccess: () => setRemoving(null) });
        }}
      >
        {removing ? <p>{t("core.attachments.gallery.removeBody", { name: nameOf(removing) })}</p> : null}
      </ConfirmDialog>
    </>
  );
}

export interface AttachmentGalleryProps {
  household: HouseholdView;
  /** Entidad cuyos adjuntos se enseñan. */
  entity: AttachmentEntityRef;
  /**
   * Solo los de ese papel (`document`, `photo`…). No se llama `role` para no confundirse con
   * el atributo ARIA (las reglas de accesibilidad lo validan como tal).
   */
  attachmentRole?: AttachmentRole;
  removable?: boolean;
}

/**
 * Galería de los adjuntos de una entidad (RF-NUC-73, `<AttachmentGallery>`). Si la entidad ya
 * no existe o no se puede ver (404), no se pinta nada.
 */
export function AttachmentGallery({ household, entity, attachmentRole, removable = true }: AttachmentGalleryProps) {
  const t = useTranslations();
  const list = useAttachments(household.id, entity, { role: attachmentRole });
  if (list.data) return <AttachmentGrid household={household} attachments={list.data.items} removable={removable} />;
  if (list.isPending || errorStatus(list.error) === 404) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-danger">
        {t("core.attachments.gallery.loadError")}
      </p>
      <Button variant="secondary" onClick={() => void list.refetch()}>
        {t("common.retry")}
      </Button>
    </div>
  );
}
