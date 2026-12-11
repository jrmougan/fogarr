import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import type { EntityRef } from "@fogarr/core/kernel";
import { sanitizeFileName, type AttachmentRole } from "@fogarr/core/lib/attachments";
import type { Kysely } from "kysely";
import type { DB } from "@/core/db";
import { detectAcceptedType } from "./detect";
import { ImageRejectedError, normalizeImage } from "./normalize";
import { storageKeyFor, thumbKeyOf, type StorageDriver } from "./storage";

// Adjuntos que llegan por una IMPORTACIÓN (`fogarr import-killbill`, docs/spec/07-migracion-
// desde-killbill.md, apartado 6), no por la API. No hay `HouseholdContext` (la herramienta
// escribe con el Kysely sin acotar, permitido en `scripts/**`), pero la imagen pasa por LA
// MISMA canalización que `upload`: tipo por el contenido, `normalizeImage` (orientación, sin
// metadatos, 2560 px, WebP 82 y miniatura de 400 px) y colocación atómica en el almacén.
//
// El identificador lo da quien importa (determinista, para que relanzar no duplique) y
// solo se aceptan imágenes: un PDF no tiene origen en killbill.

const IMAGE_TYPE = "image/webp";

/** La imagen de origen no se puede importar: no es JPEG, PNG ni WebP, está dañada o es enorme. */
export class ImportedImageRejectedError extends Error {
  constructor(readonly reason: "type" | "pixels" | "corrupt") {
    super(reason === "type" ? "El fichero no es una imagen admitida" : reason === "pixels" ? "La imagen tiene demasiados píxeles" : "La imagen no se puede leer");
    this.name = "ImportedImageRejectedError";
  }
}

export interface StoredImportedImage {
  storageKey: string;
  mimeType: typeof IMAGE_TYPE;
  /** Tamaño del WebP almacenado. */
  sizeBytes: number;
  width: number;
  height: number;
  /** sha256 del fichero ORIGINAL, como en `upload`. */
  sha256: string;
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(
    createReadStream(path),
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        done();
      },
    }),
  );
  return hash.digest("hex");
}

/**
 * Normaliza una imagen de un fichero local y la coloca, con su miniatura, en
 * `<householdId>/<aaaa>/<mm>/<attachmentId>.webp` (el mes es el de `at`). Si las dos piezas
 * ya estaban, las sustituye. No escribe en la base de datos: después se llama a
 * `recordImportedAttachment`. Si algo falla, no deja nada en el almacén.
 */
export async function storeImportedImage(
  storage: StorageDriver,
  input: { householdId: string; attachmentId: string; sourcePath: string; at: Date },
): Promise<StoredImportedImage> {
  const storageKey = storageKeyFor(input.householdId, input.attachmentId, "webp", input.at);
  const detected = await detectAcceptedType(input.sourcePath);
  if (detected === null || detected === "application/pdf") throw new ImportedImageRejectedError("type");
  const sha256 = await sha256Of(input.sourcePath);
  const [normalized, thumb] = [await storage.temporaryPath(), await storage.temporaryPath()];
  const stored: string[] = [];
  try {
    let image;
    try {
      image = await normalizeImage(input.sourcePath, normalized, thumb);
    } catch (error) {
      if (error instanceof ImageRejectedError) throw new ImportedImageRejectedError(error.reason);
      throw error;
    }
    await storage.put(storageKey, normalized);
    stored.push(storageKey);
    await storage.put(thumbKeyOf(storageKey), thumb);
    stored.push(thumbKeyOf(storageKey));
    return { storageKey, mimeType: IMAGE_TYPE, sizeBytes: image.sizeBytes, width: image.width, height: image.height, sha256 };
  } catch (error) {
    for (const key of stored) await storage.delete(key).catch(() => undefined);
    throw error;
  } finally {
    await storage.discard(normalized).catch(() => undefined);
    await storage.discard(thumb).catch(() => undefined);
  }
}

/** ¿Están en el almacén el fichero y la miniatura de un adjunto, y el fichero con este tamaño? */
export async function importedImageIntact(storage: StorageDriver, storageKey: string, sizeBytes: number): Promise<boolean> {
  const [original, thumb] = await Promise.all([storage.stat(storageKey), storage.stat(thumbKeyOf(storageKey))]);
  return original !== null && original.sizeBytes === sizeBytes && thumb !== null;
}

export interface ImportedAttachmentRow {
  id: string;
  householdId: string;
  uploadedByMemberId: string | null;
  originalName: string;
  createdAt: Date;
}

/**
 * Escribe (o rehace) la fila de un adjunto importado y sus enlaces, dentro de la transacción
 * `db` de quien importa: adjunto y enlace van juntos para que la purga de adjuntos sin
 * enlace no lo recoja (07, apartado 6, paso 5). Enlazar dos veces lo mismo no hace nada.
 * Devuelve cuántos enlaces son nuevos.
 */
export async function recordImportedAttachment(
  db: Kysely<DB>,
  row: ImportedAttachmentRow,
  image: StoredImportedImage,
  links: ReadonlyArray<{ ref: EntityRef; role: AttachmentRole }>,
): Promise<{ linksCreated: number }> {
  const values = {
    id: row.id,
    householdId: row.householdId,
    uploadedByMemberId: row.uploadedByMemberId,
    storageKey: image.storageKey,
    originalName: sanitizeFileName(row.originalName),
    mimeType: image.mimeType,
    sizeBytes: image.sizeBytes,
    sha256: image.sha256,
    width: image.width,
    height: image.height,
    title: null,
    createdAt: row.createdAt,
    deletedAt: null,
  };
  const { id: _id, ...update } = values;
  await db
    .insertInto("core_attachment")
    .values(values)
    .onConflict((conflict) => conflict.column("id").doUpdateSet(update))
    .execute();
  let linksCreated = 0;
  for (const link of links) {
    const inserted = await db
      .insertInto("core_attachment_link")
      // Identificador determinista: relanzar no crea otro enlace aunque el índice único lo impidiera igual.
      .values({ id: `al_${row.id}_${link.ref.entityId}`, householdId: row.householdId, attachmentId: row.id, refModule: link.ref.moduleId, refType: link.ref.entityType, refId: link.ref.entityId, role: link.role, position: 0 })
      .onConflict((conflict) => conflict.doNothing())
      .returning("id")
      .execute();
    linksCreated += inserted.length;
  }
  return { linksCreated };
}
