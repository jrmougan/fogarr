// Fase 6: copia de las imágenes de tickets al servicio de adjuntos (apartado 6, pasos 4 a 6)
// y verificación V-6 (8.6). Va DESPUÉS del `COMMIT` de la base de datos, fichero a fichero:
// es reanudable e idempotente porque el identificador del adjunto es determinista (3.1) y un
// adjunto cuya fila existe y cuyos ficheros están en el almacén se salta.
//
// La imagen pasa por la canalización del núcleo (`storeImportedImage`: tipo por el contenido,
// `sharp`, WebP y miniatura); la fila del adjunto, sus enlaces `receipt` y el puntero
// `receiptAttachmentId` de cada gasto se escriben en UNA transacción por fichero.
import { statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { importedImageIntact, ImportedImageRejectedError, LocalStorage, recordImportedAttachment, storeImportedImage, thumbKeyOf, type StorageDriver, type StoredImportedImage } from "@/core/attachments";
import { getRootDb } from "@/core/db/root";
import type { Kysely } from "kysely";
import type { DB } from "@/core/db";
import { receiptFileName, type FileAnalysis } from "./files";
import type { PlanInfo } from "./plan";
import type { Anomaly } from "./types";

export type PlannedReceipt = PlanInfo["receipts"][number];

/** Un fichero que copiar a un hogar: un adjunto y un enlace por gasto que lo usa (paso 6). */
export interface ReceiptJob {
  attachmentId: string;
  householdId: string;
  fileName: string;
  expenseIds: string[];
  /** `Expense.createdAt` del primer gasto que lo usa (paso 5). */
  createdAt: Date;
  /** Creador del primer gasto o, en su defecto, su pagador (paso 5). */
  uploadedByMemberId: string | null;
}

export interface ReceiptCopyResult {
  /** Adjuntos que había que tener al final. */
  attachments: number;
  /** Copiados en esta ejecución (nuevos o rehechos porque faltaban sus ficheros). */
  copied: number;
  /** Ya estaban (fila y ficheros): no se han vuelto a procesar. */
  skipped: number;
  linksCreated: number;
  pointersSet: number;
  /** Bytes de los WebP almacenados de todos los adjuntos de la fase. */
  bytesStored: number;
  /** Rechazados por la canalización (no son una imagen que se pueda leer): A-RECEIPT-TYPE. */
  rejected: Array<{ fileName: string; householdId: string; reason: string }>;
  /** Errores de E/S o de la base de datos: la fase queda incompleta (código 4) y se relanza. */
  failed: Array<{ fileName: string; householdId: string; error: string }>;
}

export interface ReceiptVerification {
  code: "V-6";
  ok: boolean;
  detail: string;
}

export interface ReceiptTarget {
  /** Bytes libres donde se guardan los adjuntos, o `null` si no se pueden medir. */
  freeBytes(): Promise<number | null>;
  copy(jobs: readonly ReceiptJob[], uploadsDir: string): Promise<ReceiptCopyResult>;
  /** V-6: cada gasto con `receiptUrl` válido tiene su enlace o está entre los ausentes informados. */
  verify(receipts: readonly PlannedReceipt[], reported: ReadonlySet<string>): Promise<ReceiptVerification>;
}

/** Margen de espacio libre que exige la fase 6 sobre los bytes referenciados (apartado 6, «Volumen»). */
export const FREE_SPACE_FACTOR = 1.5;

/**
 * Los ficheros que hay que copiar: uno por `(hogar, fichero)` que exista y sea de un tipo
 * admitido según el análisis, con los gastos que lo usan en orden de creación.
 */
export function receiptJobs(receipts: readonly PlannedReceipt[], analysis: Pick<FileAnalysis, "files">): ReceiptJob[] {
  const found = new Set(analysis.files.map((file) => file.name));
  const byId = new Map<string, ReceiptJob>();
  const ordered = [...receipts].sort((a, b) => (a.createdAt === b.createdAt ? (a.expenseId < b.expenseId ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
  for (const receipt of ordered) {
    const fileName = receiptFileName(receipt.receiptUrl);
    if (receipt.attachmentId === null || fileName === null || !found.has(fileName)) continue;
    const current = byId.get(receipt.attachmentId);
    if (current) {
      current.expenseIds.push(receipt.expenseId);
      continue;
    }
    byId.set(receipt.attachmentId, { attachmentId: receipt.attachmentId, householdId: receipt.householdId, fileName, expenseIds: [receipt.expenseId], createdAt: new Date(receipt.createdAt), uploadedByMemberId: receipt.uploadedByMemberId });
  }
  return [...byId.values()].sort((a, b) => (a.attachmentId < b.attachmentId ? -1 : 1));
}

/**
 * Gastos cuyo ticket falta por un motivo informado: fichero ausente (A-RECEIPT-MISSING,
 * por gasto) o que no es una imagen admitida (A-RECEIPT-TYPE, por nombre de fichero).
 */
export function reportedReceiptExpenses(receipts: readonly PlannedReceipt[], anomalies: readonly Anomaly[]): Set<string> {
  const missing = new Set(anomalies.find((item) => item.code === "A-RECEIPT-MISSING")?.ids ?? []);
  const badType = new Set(anomalies.find((item) => item.code === "A-RECEIPT-TYPE")?.ids ?? []);
  const result = new Set<string>();
  for (const receipt of receipts) {
    const fileName = receiptFileName(receipt.receiptUrl);
    if (missing.has(receipt.expenseId) || (fileName !== null && badType.has(fileName))) result.add(receipt.expenseId);
  }
  return result;
}

const EXPENSE_REF = (expenseId: string) => ({ moduleId: "expenses" as const, entityType: "expense", entityId: expenseId });

/** Nombre del error sin mensaje: el de `pg` o el de `sharp` podría citar rutas o valores. */
function errorName(error: unknown): string {
  if (error instanceof Error) return "code" in error && typeof error.code === "string" ? `${error.name} (${error.code})` : error.name;
  return "Error";
}

/** Quien relance la importación ya no tendrá ese hogar o ese gasto en el plan. */
class ReceiptOwnerGoneError extends Error {
  override name = "ReceiptOwnerGoneError";
}

async function copyOne(db: Kysely<DB>, storage: StorageDriver, job: ReceiptJob, uploadsDir: string, result: ReceiptCopyResult): Promise<void> {
  const existing = await db.selectFrom("core_attachment").select(["storageKey", "sizeBytes", "householdId", "deletedAt"]).where("id", "=", job.attachmentId).executeTakeFirst();
  const intact = existing !== undefined && existing.householdId === job.householdId && existing.deletedAt === null && (await importedImageIntact(storage, existing.storageKey, existing.sizeBytes));
  let image: StoredImportedImage | undefined;
  if (intact) {
    result.skipped += 1;
  } else {
    image = await storeImportedImage(storage, { householdId: job.householdId, attachmentId: job.attachmentId, sourcePath: join(uploadsDir, job.fileName), at: job.createdAt });
  }
  const write = db.transaction().execute(async (tx) => {
    // La carga ya se ha confirmado: entretanto, el hogar puede haberse cerrado o borrado, o el gasto, trasladado.
    const open = await tx.selectFrom("core_household").select("id").where("id", "=", job.householdId).where("removalDueAt", "is", null).forKeyShare().executeTakeFirst();
    const present = open === undefined ? [] : await tx.selectFrom("expenses_expense").select("id").where("householdId", "=", job.householdId).where("id", "in", job.expenseIds).forKeyShare().execute();
    if (present.length < job.expenseIds.length) throw new ReceiptOwnerGoneError();
    if (image) {
      const { linksCreated } = await recordImportedAttachment(
        tx,
        { id: job.attachmentId, householdId: job.householdId, uploadedByMemberId: job.uploadedByMemberId, originalName: job.fileName, createdAt: job.createdAt },
        image,
        job.expenseIds.map((expenseId) => ({ ref: EXPENSE_REF(expenseId), role: "receipt" as const })),
      );
      result.linksCreated += linksCreated;
    } else {
      // Ya copiado: solo se asegura que los enlaces siguen ahí (un gasto nuevo de la serie).
      const linked = new Set(
        (await tx.selectFrom("core_attachment_link").select("refId").where("attachmentId", "=", job.attachmentId).where("refModule", "=", "expenses").where("refType", "=", "expense").where("role", "=", "receipt").execute()).map((row) => row.refId),
      );
      const missing = job.expenseIds.filter((expenseId) => !linked.has(expenseId));
      if (missing.length > 0) {
        await tx
          .insertInto("core_attachment_link")
          .values(missing.map((expenseId) => ({ id: `al_${job.attachmentId}_${expenseId}`, householdId: job.householdId, attachmentId: job.attachmentId, refModule: "expenses", refType: "expense", refId: expenseId, role: "receipt", position: 0 })))
          .onConflict((conflict) => conflict.doNothing())
          .execute();
        result.linksCreated += missing.length;
      }
    }
    // El puntero de Gastos (filtro «con ticket», RF-GAS-07). `updatedAt` no cambia: el gasto
    // sigue siendo el de killbill y reimportar no debe verlo como modificado.
    const pointers = await tx
      .updateTable("expenses_expense")
      .set({ receiptAttachmentId: job.attachmentId })
      .where("householdId", "=", job.householdId)
      .where("id", "in", job.expenseIds)
      .where((eb) => eb.or([eb("receiptAttachmentId", "is", null), eb("receiptAttachmentId", "!=", job.attachmentId)]))
      .executeTakeFirst();
    result.pointersSet += Number(pointers.numUpdatedRows);
  });
  try {
    await write;
  } catch (error) {
    // Sin fila que lo nombre, nadie borraría el fichero.
    if (image && !existing) for (const key of [image.storageKey, thumbKeyOf(image.storageKey)]) await storage.delete(key);
    throw error;
  }
  if (image) result.copied += 1;
}

export function createReceiptTarget(dataDir: string, db: Kysely<DB> = getRootDb()): ReceiptTarget {
  const storage = new LocalStorage(dataDir);
  return {
    async freeBytes() {
      // Se mide en la carpeta existente más cercana: la simulación no crea nada en disco.
      for (let dir = storage.root; ; dir = dirname(dir)) {
        try {
          const info = await statfs(dir);
          return Number(info.bavail) * Number(info.bsize);
        } catch {
          if (dirname(dir) === dir) return null;
        }
      }
    },
    async copy(jobs, uploadsDir) {
      const result: ReceiptCopyResult = { attachments: jobs.length, copied: 0, skipped: 0, linksCreated: 0, pointersSet: 0, bytesStored: 0, rejected: [], failed: [] };
      for (const job of jobs) {
        try {
          await copyOne(db, storage, job, uploadsDir, result);
        } catch (error) {
          if (error instanceof ImportedImageRejectedError) result.rejected.push({ fileName: job.fileName, householdId: job.householdId, reason: error.reason });
          else result.failed.push({ fileName: job.fileName, householdId: job.householdId, error: errorName(error) });
        }
      }
      const ids = jobs.map((job) => job.attachmentId);
      if (ids.length > 0) {
        const rows = await db.selectFrom("core_attachment").select("sizeBytes").where("id", "in", ids).where("deletedAt", "is", null).execute();
        result.bytesStored = rows.reduce((total, row) => total + row.sizeBytes, 0);
      }
      return result;
    },
    async verify(receipts, reported) {
      const valid = receipts.filter((receipt) => receipt.attachmentId !== null);
      const expenseIds = valid.map((receipt) => receipt.expenseId);
      const links = expenseIds.length === 0 ? [] : await db.selectFrom("core_attachment_link").select(["attachmentId", "refId", "householdId"]).where("refModule", "=", "expenses").where("refType", "=", "expense").where("role", "=", "receipt").where("refId", "in", expenseIds).execute();
      const pointers = new Map(
        (expenseIds.length === 0 ? [] : await db.selectFrom("expenses_expense").select(["id", "receiptAttachmentId"]).where("id", "in", expenseIds).execute()).map((row) => [row.id, row.receiptAttachmentId]),
      );
      const problems: string[] = [];
      const linkedAttachments = new Set<string>();
      let linked = 0;
      for (const receipt of valid) {
        const id = receipt.attachmentId as string;
        const hasLink = links.some((link) => link.refId === receipt.expenseId && link.attachmentId === id && link.householdId === receipt.householdId);
        if (hasLink && pointers.get(receipt.expenseId) === id) {
          linked += 1;
          linkedAttachments.add(id);
        } else if (!reported.has(receipt.expenseId)) {
          problems.push(`gasto ${receipt.expenseId} sin ticket ni ausencia informada`);
        }
      }
      const rows = linkedAttachments.size === 0 ? [] : await db.selectFrom("core_attachment").select(["id", "storageKey", "sizeBytes", "householdId", "deletedAt"]).where("id", "in", [...linkedAttachments]).execute();
      for (const id of [...linkedAttachments].sort()) {
        const row = rows.find((item) => item.id === id);
        if (!row || row.deletedAt !== null) problems.push(`adjunto ${id} sin fila`);
        else if (!row.storageKey.startsWith(`${row.householdId}/`) || !(await importedImageIntact(storage, row.storageKey, row.sizeBytes))) problems.push(`adjunto ${id} sin fichero, con otro tamaño o sin miniatura`);
      }
      const reportedValid = valid.filter((receipt) => reported.has(receipt.expenseId)).length;
      const detail = `${valid.length} gastos con ticket = ${linked} enlazados + ${reportedValid} ausentes informados; ${linkedAttachments.size} adjuntos en disco con su miniatura`;
      return problems.length === 0 ? { code: "V-6", ok: true, detail } : { code: "V-6", ok: false, detail: `${problems.slice(0, 20).join("; ")} (${detail})` };
    },
  };
}
