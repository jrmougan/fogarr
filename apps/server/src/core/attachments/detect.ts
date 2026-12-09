import { open } from "node:fs/promises";
import { ATTACHMENT_ACCEPTED_TYPES, type AttachmentAcceptedType } from "@fogarr/core/lib/attachments";

/** Bytes que se leen del principio del fichero para decidir su tipo (lo que pide `file-type`). */
const SNIFF_BYTES = 4100;

/**
 * Tipo REAL de un fichero, decidido por sus bytes mágicos con `file-type`
 * (03-tenancy-y-seguridad.md, apartado 7.3). La extensión y el `Content-Type` que dijo el
 * cliente no llegan hasta aquí. Devuelve `null` para todo lo que no esté en la lista cerrada:
 * HTML, SVG, scripts, ejecutables, GIF, HEIC, ZIP… y cualquier contenido sin firma conocida.
 */
export async function detectAcceptedType(filePath: string): Promise<AttachmentAcceptedType | null> {
  const handle = await open(filePath, "r");
  let head: Uint8Array;
  try {
    const buffer = new Uint8Array(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, SNIFF_BYTES, 0);
    head = buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  return detectAcceptedTypeOf(head);
}

export async function detectAcceptedTypeOf(head: Uint8Array): Promise<AttachmentAcceptedType | null> {
  if (head.length === 0) return null;
  // `file-type` es solo ESM y no hace falta hasta la primera subida: se carga entonces.
  const { fileTypeFromBuffer } = await import("file-type");
  const detected = await fileTypeFromBuffer(head);
  if (!detected) return null;
  const accepted: readonly string[] = ATTACHMENT_ACCEPTED_TYPES;
  return accepted.includes(detected.mime) ? (detected.mime as AttachmentAcceptedType) : null;
}
