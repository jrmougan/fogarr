import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";
import { attachmentsConfig } from "./config";
import { thumbKeyOf } from "./storage";

/** Un adjunto con borrado lógico se elimina del disco y de la base de datos a los 30 días. */
export const DELETED_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Un adjunto sin ningún enlace se elimina pasadas 24 horas (una subida abandonada). */
export const ORPHAN_RETENTION_MS = 24 * 60 * 60_000;

export interface PurgeResult {
  /** Adjuntos eliminados por llevar más de 30 días borrados. */
  deleted: number;
  /** Adjuntos eliminados por llevar más de 24 horas sin ningún enlace. */
  orphans: number;
}

/**
 * Purga de adjuntos de TODA la instancia (RF-NUC-74): elimina definitivamente, del disco y de
 * la base de datos, los borrados hace más de 30 días y los que llevan más de 24 horas sin
 * ningún enlace. Es mantenimiento de la instancia, sin contexto de hogar: usa el Kysely sin
 * acotar. Primero borra los ficheros y después la fila: si se interrumpe, la siguiente
 * pasada lo retoma (borrar un fichero que ya no está no es un error).
 *
 * Las 24 horas de un huérfano cuentan desde la SUBIDA: no se guarda cuándo perdió su último
 * enlace.
 *
 * TODO(core/jobs): NADIE la llama todavía. Será el trabajo diario `core.attachments.purge`
 * (docs/spec/01-nucleo.md, apartado 9) cuando exista el ejecutor de trabajos (pg-boss).
 */
export async function purgeAttachments(now: Date, options: { batchSize?: number } = {}): Promise<PurgeResult> {
  const root = getRootDb();
  const { storage } = attachmentsConfig();
  const batchSize = options.batchSize ?? 500;
  const deletedBefore = new Date(now.getTime() - DELETED_RETENTION_MS);
  const orphanBefore = new Date(now.getTime() - ORPHAN_RETENTION_MS);

  const expired = await root
    .selectFrom("core_attachment")
    .select(["id", "storageKey", "mimeType"])
    .where("deletedAt", "<", deletedBefore)
    .orderBy("id")
    .limit(batchSize)
    .execute();
  const orphans = await root
    .selectFrom("core_attachment as a")
    .select(["a.id", "a.storageKey", "a.mimeType"])
    .where("a.deletedAt", "is", null)
    .where("a.createdAt", "<", orphanBefore)
    .where((eb) => eb.not(eb.exists(eb.selectFrom("core_attachment_link as l").select("l.id").whereRef("l.attachmentId", "=", "a.id"))))
    .orderBy("a.id")
    .limit(batchSize)
    .execute();

  const result: PurgeResult = { deleted: 0, orphans: 0 };
  for (const [kind, rows] of [["deleted", expired], ["orphans", orphans]] as const) {
    for (const row of rows) {
      try {
        await storage.delete(row.storageKey);
        if (row.mimeType === "image/webp") await storage.delete(thumbKeyOf(row.storageKey));
        // La condición se repite en el borrado: un huérfano enlazado mientras tanto se queda.
        const removed =
          kind === "deleted"
            ? await root.deleteFrom("core_attachment").where("id", "=", row.id).where("deletedAt", "<", deletedBefore).returning("id").execute()
            : await root.deleteFrom("core_attachment").where("id", "=", row.id).returning("id").execute();
        result[kind] += removed.length;
      } catch (error) {
        logger.error({ err: error, attachmentId: row.id }, "no se ha podido purgar un adjunto");
      }
    }
  }
  return result;
}
