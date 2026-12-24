import { useEffect, useId, useRef } from "react";
import { useTranslations } from "use-intl";
import { attachmentUrl } from "@/core/attachments";
import { Button, Icon } from "@/ui";

export interface ImageViewerProps {
  householdId: string;
  /** La imagen que se enseña (id del adjunto y su nombre), o `null` con el visor cerrado. */
  image: { id: string; name: string } | null;
  onClose(): void;
}

/** Imagen entera en un `<dialog>` nativo (sin estilos en línea ni portales que inyecten CSS). */
export function ImageViewer({ householdId, image, onClose }: ImageViewerProps) {
  const t = useTranslations();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const open = image !== null;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || typeof dialog.showModal !== "function") return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(64rem,calc(100vw-2rem))] rounded-card border border-border bg-surface p-3 text-text backdrop:bg-black/70"
      data-testid="attachment-viewer"
    >
      {image ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <h2 id={titleId} className="truncate text-sm font-medium">
              {image.name}
            </h2>
            <Button variant="ghost" onClick={onClose} aria-label={t("core.attachments.gallery.close")}>
              <Icon name="X" />
            </Button>
          </div>
          <img src={attachmentUrl(householdId, image.id)} alt={image.name} className="max-h-[calc(100dvh-8rem)] w-full object-contain" />
        </div>
      ) : null}
    </dialog>
  );
}
