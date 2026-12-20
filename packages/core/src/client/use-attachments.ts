import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OwnerId } from "../kernel/entity-ref";
import type { AttachmentRole } from "../lib/attachments";
import { useCoreApi } from "./use-api-slice";

/** Entidad a la que se enlazan adjuntos (`refModule`, `refType`, `refId` de `attachments.list`). */
export interface AttachmentEntityRef {
  refModule: OwnerId;
  refType: string;
  refId: string;
}

/**
 * Ruta de la API (sin el prefijo `/api/v1`) que sirve el contenido de un adjunto
 * (`contract.core.attachments.content`). En la web es directamente el `src` de un `<img>`:
 * la cookie de sesión viaja sola y el servidor comprueba el acceso en cada petición.
 */
export function attachmentContentPath(householdId: string, attachmentId: string, variant: "original" | "thumb" = "original"): string {
  return `/households/${encodeURIComponent(householdId)}/attachments/${encodeURIComponent(attachmentId)}/content?variant=${variant}`;
}

/** Sube un fichero al hogar (`contract.core.attachments.upload`). Queda sin enlazar hasta que una entidad lo use. */
export function useUploadAttachment() {
  const api = useCoreApi();
  return useMutation(api.attachments.upload.mutationOptions());
}

/** Adjuntos enlazados a una entidad (`contract.core.attachments.list`); con `role`, solo los de ese papel. */
export function useAttachments(householdId: string, ref: AttachmentEntityRef, options: { role?: AttachmentRole | undefined } = {}) {
  const api = useCoreApi();
  const { refModule, refType, refId } = ref;
  return useQuery(api.attachments.list.queryOptions({ input: { householdId, refModule, refType, refId, ...(options.role ? { role: options.role } : {}) } }));
}

/** Borra un adjunto (`contract.core.attachments.remove`): deja de servirse de inmediato. */
export function useRemoveAttachment() {
  const api = useCoreApi();
  const queryClient = useQueryClient();
  return useMutation(api.attachments.remove.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: api.key() }) }));
}
