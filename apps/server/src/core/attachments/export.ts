import { downloadFileName, sanitizeFileName } from "@fogarr/core/lib/attachments";
import type { TenantDb } from "@/core/db";
import { storedTypeOf } from "./attachments.service";
import { attachmentsConfig } from "./config";

// Adjuntos de la exportación de un hogar (RF-NUC-134). Solo salen los enlazados a alguna entidad
// que la exportación ya lleva: uno sin enlaces, borrado o que cuelgue de algo que quien exporta
// no puede ver no aparece, ni su fichero ni su ficha.

export interface AttachmentReference {
  moduleId: string;
  entityType: string;
  entityId: string;
  role: string;
  position: number;
}

/** Ficha de un adjunto en `core.json`. */
export interface ExportedAttachment {
  id: string;
  /** Ruta dentro del ZIP: la compone el servidor con el identificador. */
  path: string;
  /** Nombre que le puso quien lo subió, saneado. Es un DATO: ningún fichero del ZIP se llama así. */
  originalName: string;
  title: string | null;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  uploadedByMemberId: string | null;
  createdAt: Date;
  references: AttachmentReference[];
}

export interface AttachmentForExport {
  record: ExportedAttachment;
  storageKey: string;
}

const PAGE = 500;
/** Como los identificadores de una clave del almacén (`./storage.ts`). */
const SAFE_ID = /^[a-z0-9_]{8,64}$/;

/**
 * Recorre los adjuntos vivos del hogar, por páginas. `visible` traduce cada enlace a la
 * referencia que se publica, o `null` si cuelga de algo que no se exporta.
 */
export async function* attachmentsForExport(
  source: { householdId: string; db: TenantDb },
  visible: (link: AttachmentReference) => AttachmentReference | null,
): AsyncGenerator<AttachmentForExport> {
  let last: string | undefined;
  for (;;) {
    let query = source.db
      .selectFrom("core_attachment")
      .select(["id", "uploadedByMemberId", "storageKey", "originalName", "mimeType", "sizeBytes", "width", "height", "title", "createdAt"])
      .where("deletedAt", "is", null);
    if (last !== undefined) query = query.where("id", ">", last);
    const rows = await query.orderBy("id").limit(PAGE).execute();
    if (rows.length === 0) return;
    const links = await source.db
      .selectFrom("core_attachment_link")
      .select(["attachmentId", "refModule", "refType", "refId", "role", "position"])
      .where("attachmentId", "in", rows.map((row) => row.id))
      .orderBy("position")
      .orderBy("id")
      .execute();
    const references = new Map<string, AttachmentReference[]>();
    for (const link of links) {
      const reference = visible({ moduleId: link.refModule, entityType: link.refType, entityId: link.refId, role: link.role, position: link.position });
      if (!reference) continue;
      const list = references.get(link.attachmentId);
      if (list) list.push(reference);
      else references.set(link.attachmentId, [reference]);
    }
    for (const { storageKey, ...row } of rows) {
      const refs = references.get(row.id);
      if (!refs) continue;
      // La clave y el identificador los puso el servidor, pero de ellos salen rutas: se comprueban.
      if (!storageKey.startsWith(`${source.householdId}/`) || !SAFE_ID.test(row.id)) throw new Error("Adjunto con una clave que no es de su hogar");
      const mimeType = storedTypeOf(row);
      yield {
        storageKey,
        record: { ...row, originalName: sanitizeFileName(downloadFileName(row.originalName, mimeType)), path: `attachments/${row.id}.${mimeType === "application/pdf" ? "pdf" : "webp"}`, references: refs },
      };
    }
    if (rows.length < PAGE) return;
    last = rows.at(-1)?.id;
  }
}

/** El fichero de un adjunto ya recorrido con `attachmentsForExport`, o `null` si no está en el almacén. */
export function openAttachmentForExport(attachment: Pick<AttachmentForExport, "storageKey"> & { mimeType: string }): Promise<Blob | null> {
  return attachmentsConfig().storage.get(attachment.storageKey, attachment.mimeType);
}
