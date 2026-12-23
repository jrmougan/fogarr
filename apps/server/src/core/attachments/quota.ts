import type { Insertable } from "kysely";
import { effectiveQuotaBytes, QuotaExceededError } from "@fogarr/core/kernel";
import { sumInt, type TenantDatabase, type TenantDb } from "@/core/db";
import { readInstancePolicies } from "@/core/instance";

// Cuota de adjuntos de un hogar (docs/spec/01-nucleo.md, RF-NUC-77): la suya o, si no tiene, la de
// la instancia. Cuentan los adjuntos sin borrar, por el tamaño del original (sin la miniatura).

export interface AttachmentUsage {
  usedBytes: number;
  /** `null`: sin límite. */
  quotaBytes: number | null;
}

async function quotaBytesOf(db: TenantDb): Promise<number | null> {
  const household = await db.selectFrom("core_household").select("attachmentQuotaMb").executeTakeFirstOrThrow();
  return effectiveQuotaBytes(household.attachmentQuotaMb, (await readInstancePolicies()).defaultAttachmentQuotaMb);
}

async function usedBytesOf(db: TenantDb): Promise<number> {
  const { bytes } = await db
    .selectFrom("core_attachment")
    .select((eb) => sumInt(eb, "sizeBytes").as("bytes"))
    .where("deletedAt", "is", null)
    .executeTakeFirstOrThrow();
  return bytes;
}

export async function attachmentUsageOf(db: TenantDb): Promise<AttachmentUsage> {
  return { usedBytes: await usedBytesOf(db), quotaBytes: await quotaBytesOf(db) };
}

/**
 * ÚNICA alta de un adjunto de usuario. Con cuota, la suma y el alta van en la misma transacción y
 * de una en una por hogar: dos subidas a la vez no caben las dos donde solo cabe una. Sin cuota no
 * se bloquea nada. Quien llama ya ha escrito el fichero y lo borra si esto lanza.
 */
export async function insertWithinQuota(db: TenantDb, row: Insertable<TenantDatabase["core_attachment"]> & { sizeBytes: number }): Promise<void> {
  const quotaBytes = await quotaBytesOf(db);
  if (quotaBytes === null) {
    await db.insertInto("core_attachment").values(row).execute();
    return;
  }
  await db.transaction(async (tx) => {
    await tx.lockKey("core.attachments.quota");
    const usedBytes = await usedBytesOf(tx);
    if (usedBytes + row.sizeBytes > quotaBytes) {
      throw new QuotaExceededError("No queda espacio para adjuntos en el hogar", { usedBytes, quotaBytes, fileBytes: row.sizeBytes });
    }
    await tx.insertInto("core_attachment").values(row).execute();
  });
}
