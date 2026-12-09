import { getRootDb } from "@/core/db/root";
import { defineJob } from "@/core/jobs";
import { logger } from "@/core/kernel";
import { attachmentsConfig } from "./config";
import { thumbKeyOf } from "./storage";

/** Un adjunto con borrado lógico se elimina del disco y de la base de datos a los 30 días. */
export const DELETED_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Un adjunto sin ningún enlace se elimina pasadas 24 horas (una subida abandonada). */
export const ORPHAN_RETENTION_MS = 24 * 60 * 60_000;
/**
 * Un fichero del área temporal de subidas (`attachments/.tmp`) vive segundos: lo que lleve
 * más de una hora es el resto de un proceso que murió a media subida.
 */
export const TEMPORARY_RETENTION_MS = 60 * 60_000;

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
 * acotar. Cada adjunto se borra en una transacción (fila y, antes de confirmarla, ficheros): si
 * se interrumpe, la siguiente pasada lo retoma (borrar un fichero que ya no está no es un error).
 *
 * Las 24 horas de un huérfano cuentan desde la SUBIDA: no se guarda cuándo perdió su último
 * enlace.
 *
 * La llama el trabajo diario `core.attachments.purge` (abajo), por lotes.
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
        // Fila y ficheros en UNA transacción: la fila se borra primero, repitiendo la condición
        // (un huérfano enlazado mientras tanto, o que ya no cumple, se queda con sus ficheros), y
        // los ficheros después. Si borrar un fichero falla, la transacción se deshace y la
        // siguiente pasada lo retoma; un `link` simultáneo espera a la transacción y falla con la
        // fila ya borrada, en vez de enlazar un adjunto sin fichero.
        const removed = await root.transaction().execute(async (trx) => {
          const gone =
            kind === "deleted"
              ? await trx.deleteFrom("core_attachment").where("id", "=", row.id).where("deletedAt", "<", deletedBefore).returning("id").execute()
              : await trx
                  .deleteFrom("core_attachment as a")
                  .where("a.id", "=", row.id)
                  .where("a.deletedAt", "is", null)
                  .where((eb) => eb.not(eb.exists(eb.selectFrom("core_attachment_link as l").select("l.id").whereRef("l.attachmentId", "=", "a.id"))))
                  .returning("a.id")
                  .execute();
          if (gone.length === 0) return 0;
          await storage.delete(row.storageKey);
          if (row.mimeType === "image/webp") await storage.delete(thumbKeyOf(row.storageKey));
          return gone.length;
        });
        result[kind] += removed;
      } catch (error) {
        logger.error({ err: error instanceof Error ? error.message : String(error), attachmentId: row.id }, "no se ha podido purgar un adjunto");
      }
    }
  }
  return result;
}

/** Tope de lotes por ejecución: con 500 por lote, 20 000 adjuntos de cada clase por noche. */
const MAX_BATCHES = 40;

/**
 * Trabajo `core.attachments.purge` (docs/spec/01-nucleo.md, RF-NUC-74 y apartado 9.3): cada
 * noche purga los adjuntos por lotes y limpia el área temporal de subidas. Es idempotente:
 * repetirlo no borra nada más, y si se interrumpe la siguiente ejecución lo retoma.
 */
export const attachmentsPurgeJob = defineJob({
  name: "core.attachments.purge",
  cron: "30 4 * * *",
  catchUp: true,
  handler: async () => async (_payload, run) => {
    const total: PurgeResult = { deleted: 0, orphans: 0 };
    for (let batch = 0; batch < MAX_BATCHES && !run.signal.aborted; batch += 1) {
      const result = await purgeAttachments(run.now);
      total.deleted += result.deleted;
      total.orphans += result.orphans;
      // Sin avance no se insiste: lo que queda ha fallado (ya registrado) y se reintenta mañana.
      if (result.deleted + result.orphans === 0) break;
    }
    const temporary = (await attachmentsConfig().storage.sweepTemporary?.(run.now, TEMPORARY_RETENTION_MS)) ?? 0;
    logger.info({ job: "core.attachments.purge", ...total, temporary }, "purga de adjuntos");
  },
});
