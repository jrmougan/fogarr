// Cómo se envía cada escritura de la cola. Puro: el cliente tipado y la subida entran por
// parámetro.
//
// - `core.attachments.upload`: la subida del fichero local (con su `Idempotency-Key`) y, si la
//   escritura tiene `purpose`, lo que hay que hacer con el adjunto cuando el servidor lo
//   confirma (p. ej. ponerlo de imagen de perfil). Si ese segundo paso falla de forma pasajera,
//   la escritura entera se reintenta: la subida, con la misma clave, devuelve el MISMO adjunto
//   (`Idempotent-Replayed`) en lugar de crear otro.
// - Cualquier otro procedimiento `offline: true`: por el cliente tipado, con la clave en el
//   contexto de la llamada (`{ context: { idempotencyKey } }`).
import type { ApiClient } from "@fogarr/api/client";
import type { Attachment } from "@fogarr/core/contract";
import type { OutboxEntry } from "@/core/db";
import { UPLOAD_PROCEDURE, type OutboxDispatch } from "./queue";

/** Error local de una escritura que no se puede enviar nunca (sin estado HTTP: `FAILED`). */
export class OutboxEntryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`Escritura de la cola no válida: ${code}`);
    this.name = "OutboxEntryError";
    this.code = code;
  }
}

export interface PurposeContext {
  attachment: Attachment;
  entry: OutboxEntry;
  client: ApiClient;
}

/** Qué hacer con un adjunto recién confirmado. Lanza el error de la API si falla. */
export type PurposeHandler = (context: PurposeContext) => Promise<void>;

/** Sube el fichero de una escritura `core.attachments.upload` y devuelve el adjunto. */
export type UploadEntry = (entry: OutboxEntry, file: { uri: string; mimeType: string; name: string }, progress: (fraction: number) => void) => Promise<Attachment>;

export interface DispatcherOptions {
  client: ApiClient;
  upload: UploadEntry;
  purposes: Readonly<Record<string, PurposeHandler>>;
}

type Procedure = (input: unknown, options: { context: { idempotencyKey: string } }) => Promise<unknown>;

/** El procedimiento del cliente tipado por su nombre («lists.items.check»). */
function procedureOf(client: ApiClient, path: string): Procedure {
  let node: unknown = client;
  for (const segment of path.split(".")) {
    if ((typeof node !== "object" && typeof node !== "function") || node === null) throw new OutboxEntryError("UNKNOWN_PROCEDURE");
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node !== "function") throw new OutboxEntryError("UNKNOWN_PROCEDURE");
  return node as Procedure;
}

export function createOutboxDispatcher(options: DispatcherOptions): OutboxDispatch {
  return async (entry, progress) => {
    if (entry.procedure === UPLOAD_PROCEDURE) {
      if (!entry.attachmentLocalUri || !entry.attachmentMimeType) throw new OutboxEntryError("LOCAL_FILE_MISSING");
      const handler = entry.purpose ? options.purposes[entry.purpose] : undefined;
      // Una escritura de una versión más nueva de la aplicación con un destino desconocido.
      if (entry.purpose && !handler) throw new OutboxEntryError("UNKNOWN_PURPOSE");
      const attachment = await options.upload(
        entry,
        { uri: entry.attachmentLocalUri, mimeType: entry.attachmentMimeType, name: entry.attachmentName ?? "fichero" },
        progress,
      );
      if (handler) await handler({ attachment, entry, client: options.client });
      return attachment;
    }
    return procedureOf(options.client, entry.procedure)(entry.input, { context: { idempotencyKey: entry.idempotencyKey } });
  };
}

/** Destinos del núcleo para una subida confirmada. */
export const CORE_PURPOSES: Readonly<Record<string, PurposeHandler>> = {
  /**
   * Imagen de perfil (RF-NUC-12): el adjunto, subido al hogar PERSONAL, pasa a ser el avatar.
   * Repetirlo con el mismo adjunto no cambia nada.
   */
  "core.profileImage": async ({ attachment, client }) => {
    await client.core.me.update({ imageAttachmentId: attachment.id });
  },
};
