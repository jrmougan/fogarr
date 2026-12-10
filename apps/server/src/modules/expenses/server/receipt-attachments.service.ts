import type { TenantDb } from "@/core/db";
import { logger, type EventDelivery, type EventHandler } from "@/core/kernel";

// Ticket cuyo adjunto se borra en el núcleo (docs/spec/02-gastos.md, apartado 9, «Consumidos»).
//
// El núcleo borra un adjunto (borrado lógico, RF-NUC-74) sin saber de gastos y emite
// `core.attachment.deleted`. Gastos lo consume y suelta el puntero `receiptAttachmentId` del
// gasto que lo tenía como ticket: si no, el filtro «con ticket» (RF-GAS-07) lo seguiría
// contando y el detalle apuntaría a una imagen que ya no se sirve. El desglose (líneas y
// asignados) NO se toca: es del gasto, no de la foto (RF-GAS-32 CA2, como al quitar el ticket).
// Una lectura pendiente de esa foto en segundo plano se cierra sin leer (`ATTACHMENT_MISSING`);
// la revisión de una lectura ya hecha deja de ofrecerse sola, porque exige que la foto siga
// siendo el ticket del gasto (`pendingReviewFor`).

interface Source {
  db: TenantDb;
  now: Date;
}

/** Qué ha soltado (para las pruebas y el registro): gastos y peticiones de lectura. */
export interface DeletedReceiptOutcome {
  expenses: number;
  scanRequests: number;
}

/**
 * Suelta el adjunto borrado de los gastos del hogar que lo tenían como ticket. Idempotente
 * (la entrega es «al menos una vez»): repetirla no cambia nada. Solo actúa si el adjunto
 * está de verdad borrado en el núcleo.
 */
export async function releaseDeletedReceipt(source: Source, attachmentId: string): Promise<DeletedReceiptOutcome> {
  const { db, now } = source;
  return db.transaction(async (tx) => {
    const attachment = await tx.selectFrom("core_attachment").select("deletedAt").where("id", "=", attachmentId).executeTakeFirst();
    // Ya purgado (no queda la fila) o borrado: se suelta. Vivo: no es un borrado, no se toca.
    if (attachment && attachment.deletedAt === null) return { expenses: 0, scanRequests: 0 };
    const expenses = await tx
      .updateTable("expenses_expense")
      // `updatedAt` cambia: un formulario abierto con la versión anterior recibe 409 al guardar.
      .set({ receiptAttachmentId: null, updatedAt: now })
      .where("receiptAttachmentId", "=", attachmentId)
      .executeTakeFirst();
    const requests = await tx
      .updateTable("expenses_receipt_scan_request")
      .set({ status: "SKIPPED", skipReason: "ATTACHMENT_MISSING", claimedAt: null, updatedAt: now })
      .where("attachmentId", "=", attachmentId)
      .where("status", "in", ["PENDING", "READING"])
      .executeTakeFirst();
    return { expenses: Number(expenses.numUpdatedRows), scanRequests: Number(requests.numUpdatedRows) };
  });
}

/** Suscriptor de `core.attachment.deleted` (`manifest.consumes`, modo `job`: con reintentos). */
export const onAttachmentDeleted: EventHandler = async (delivery: EventDelivery) => {
  const attachmentId = (delivery.payload as { attachmentId?: unknown } | null)?.attachmentId;
  if (typeof attachmentId !== "string") return;
  const outcome = await releaseDeletedReceipt({ db: delivery.db, now: delivery.now }, attachmentId);
  if (outcome.expenses > 0 || outcome.scanRequests > 0) {
    logger.info({ event: "core.attachment.deleted", householdId: delivery.householdId, attachmentId, ...outcome }, "ticket borrado soltado de sus gastos");
  }
};
