import { attachmentUrl } from "@/core/attachments";
import { cn } from "@/ui";

export interface AttachmentImageProps {
  householdId: string;
  attachmentId: string;
  alt: string;
  /** `thumb` (400 px) para listas y avatares; `original` para verla entera. */
  variant?: "original" | "thumb";
  className?: string;
}

/** Imagen de un adjunto (RF-NUC-71): la sirve la API, con la sesión del navegador. */
export function AttachmentImage({ householdId, attachmentId, alt, variant = "thumb", className }: AttachmentImageProps) {
  return (
    <img
      src={attachmentUrl(householdId, attachmentId, variant)}
      alt={alt}
      loading="lazy"
      decoding="async"
      className={cn("rounded-card border border-border bg-surface object-cover", className)}
      data-testid="attachment-image"
    />
  );
}
