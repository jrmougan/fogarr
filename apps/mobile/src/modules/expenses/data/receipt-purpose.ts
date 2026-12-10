// Destino `expenses.receipt` de la cola (RF-GAS-75 CA2): qué hace la aplicación cuando el
// servidor confirma la subida de la foto de un ticket. Sin React: lo usan la cola de la
// aplicación y las pruebas de integración contra el servidor real.
import type { PurposeHandler } from "@/core/outbox";
import { setReceiptInput } from "./pending-receipts";

/**
 * Fallo de la escritura que no se arregla reintentando: sin estado HTTP, la cola la deja
 * `FAILED` con este código (como `OutboxEntryError` del núcleo).
 */
export class ReceiptEntryError extends Error {
  readonly code: string;
  constructor(code: "RECEIPT_TARGET_INVALID" | "RECEIPT_EXPENSE_MISSING") {
    super(`El ticket de la cola no se puede vincular: ${code}`);
    this.name = "ReceiptEntryError";
    this.code = code;
  }
}

const statusOf = (error: unknown) => (typeof error === "object" && error !== null && "status" in error ? Number((error as { status: unknown }).status) : 0);

/**
 * Vincula el adjunto recién subido al gasto con `setReceipt` (compara con el ticket que se
 * esperaba). Si falla de forma pasajera, la cola repite la escritura entera: la subida, con la
 * misma clave, devuelve el MISMO adjunto, y `setReceipt` con ese adjunto no cambia nada.
 *
 * Un 404 aquí no es «ya no existe, se descarta»: es que el gasto no llegó al servidor (su alta
 * fue rechazada) o que el servidor es anterior a la revisión 19. Se convierte en un fallo
 * visible en «Pendientes» (`RECEIPT_EXPENSE_MISSING`) para no perder la foto en silencio.
 */
export const receiptPurpose: PurposeHandler = async ({ attachment, entry, client }) => {
  const input = setReceiptInput(entry, attachment.id);
  if (!input) throw new ReceiptEntryError("RECEIPT_TARGET_INVALID");
  try {
    await client.expenses.expenses.setReceipt(input);
  } catch (error) {
    if (statusOf(error) === 404) throw new ReceiptEntryError("RECEIPT_EXPENSE_MISSING");
    throw error;
  }
};
