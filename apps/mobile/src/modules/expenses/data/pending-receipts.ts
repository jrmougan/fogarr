// Ticket de un gasto en la cola de escrituras (RF-GAS-75 CA2; docs/spec/02-gastos.md, apartado
// 6.6). Puro: sin React ni red.
//
// La foto del ticket que no se pudo subir (sin conexión, o porque no se leyó antes de guardar)
// entra en la cola como una SUBIDA del núcleo (`core.attachments.upload`) con el destino
// `expenses.receipt` y, como datos del destino, el gasto al que va y el ticket que se esperaba
// que tuviera. Cuando el servidor confirma la subida, el destino llama a `setReceipt`. En un
// alta, la subida se encola DESPUÉS del gasto: misma cola, mismo hogar, así que llegan en orden
// (primero el gasto, luego el ticket) y una sola vez cada uno (su `id` de cliente y su
// `Idempotency-Key`; `setReceipt` repetido con el mismo adjunto no cambia nada). Si la foto se
// hizo sin conexión, el destino lleva `scanInBackground`: el servidor la lee al llegar y avisa
// «Ticket listo para revisar» (RF-GAS-75 CA2).
//
// Mientras está en la cola, el detalle del gasto enseña la foto LOCAL («Ticket pendiente de
// enviar») y la cronología lo marca. Una `FAILED` se ve como fallida y está en «Pendientes».
import type { ReceiptSetInput } from "@fogarr/module-expenses/domain/types";

/** Destino de la subida de la foto de un ticket. */
export const RECEIPT_PURPOSE = "expenses.receipt";

/** Procedimiento de la subida de adjuntos (`UPLOAD_PROCEDURE` del núcleo). */
const UPLOAD_PROCEDURE = "core.attachments.upload";

/** Lo que hace falta de una escritura de la cola (`OutboxEntry`). */
export interface QueuedUpload {
  id: string;
  householdId: string;
  procedure: string;
  purpose?: string | null;
  input: unknown;
  status: "PENDING" | "SENDING" | "FAILED";
  attachmentLocalUri?: string | null;
  attempts?: number;
}

/** Un ticket todavía en la cola, como se pinta. */
export interface PendingReceipt {
  /** Escritura de la cola que lo lleva. */
  entryId: string;
  expenseId: string;
  /** La copia local de la foto (se pinta mientras no llega). */
  localUri: string | null;
  /** El servidor la rechazó: está en «Pendientes». */
  failed: boolean;
  /** Ya intentó salir y no pudo: espera a reintentarlo. */
  waiting: boolean;
}

/** Datos del destino que se guardan con la subida. */
export interface ReceiptTarget {
  expenseId: string;
  /** El ticket que el gasto tenía al hacer la foto (`null`: ninguno). */
  replacesAttachmentId: string | null;
  /**
   * La foto se hizo SIN conexión y no se leyó: al llegar, el servidor la lee en segundo plano y
   * avisa para revisarla (revisión 20, RF-GAS-75 CA2). Ausente en lo encolado antes.
   */
  scanInBackground?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** El gasto y el ticket esperado de una subida con destino `expenses.receipt`, o `null`. */
export function receiptTargetOf(entry: Pick<QueuedUpload, "procedure" | "purpose" | "input">): ReceiptTarget | null {
  if (entry.procedure !== UPLOAD_PROCEDURE || entry.purpose !== RECEIPT_PURPOSE || !isRecord(entry.input)) return null;
  const target = entry.input["target"];
  if (!isRecord(target)) return null;
  const expenseId = target["expenseId"];
  const replaces = target["replacesAttachmentId"];
  if (typeof expenseId !== "string" || expenseId === "") return null;
  if (replaces !== null && typeof replaces !== "string") return null;
  return { expenseId, replacesAttachmentId: replaces, ...(target["scanInBackground"] === true ? { scanInBackground: true } : {}) };
}

/** La entrada de `setReceipt` para una subida ya confirmada (`null` si la escritura no es un ticket). */
export function setReceiptInput(
  entry: Pick<QueuedUpload, "householdId" | "procedure" | "purpose" | "input">,
  attachmentId: string,
): (ReceiptSetInput & { householdId: string; expenseId: string }) | null {
  const target = receiptTargetOf(entry);
  if (!target) return null;
  return {
    householdId: entry.householdId,
    expenseId: target.expenseId,
    attachmentId,
    replacesAttachmentId: target.replacesAttachmentId,
    ...(target.scanInBackground ? { scanInBackground: true } : {}),
  };
}

/**
 * Tickets del hogar que siguen en la cola, por gasto (el último encolado de cada gasto: si se
 * hizo otra foto, esa es la que manda).
 */
export function pendingReceiptsFor(entries: readonly QueuedUpload[], householdId: string): Map<string, PendingReceipt> {
  const byExpense = new Map<string, PendingReceipt>();
  for (const entry of entries) {
    if (entry.householdId !== householdId) continue;
    const target = receiptTargetOf(entry);
    if (!target) continue;
    byExpense.set(target.expenseId, {
      entryId: entry.id,
      expenseId: target.expenseId,
      localUri: entry.attachmentLocalUri ?? null,
      failed: entry.status === "FAILED",
      waiting: entry.status === "PENDING" && (entry.attempts ?? 0) > 0,
    });
  }
  return byExpense;
}
