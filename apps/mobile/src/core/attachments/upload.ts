// Subida de un fichero local al punto de entrada único de adjuntos (RF-NUC-70; 05-clientes-y-api.md,
// apartado 2.5). Puro: el envío (`transport`) y la credencial (`authorized`) entran por
// parámetro, para probarlo en Node contra el servidor real. En la aplicación, el envío es una
// tarea de subida nativa que lee el fichero por su URI (sin cargarlo en memoria) y da progreso.
//
// Es la única llamada de la aplicación que no pasa por el cliente tipado: valida la respuesta
// con el esquema de salida del contrato. Lleva SIEMPRE `Idempotency-Key`: reintentar con la
// misma clave devuelve el mismo adjunto (`Idempotent-Replayed: true`) y no crea otro.
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENT_REPLAYED_HEADER } from "@fogarr/api/client";
import { attachmentSchema, type Attachment } from "@fogarr/core/contract";

/** El fichero que se sube: su URI local, su tipo y el nombre con que se envía. */
export interface UploadFile {
  uri: string;
  mimeType: string;
  name: string;
}

/** Una subida tal como la hace el transporte: `multipart/form-data` con el campo `file`. */
export interface UploadRequest {
  url: string;
  /** Todas las cabeceras, `Authorization` incluida. */
  headers: Record<string, string>;
  file: UploadFile;
  /** Campos de texto del formulario (`title`). */
  fields: Record<string, string>;
  /** Fracción enviada, de 0 a 1 (si el transporte la conoce). */
  onProgress?: (fraction: number) => void;
}

/** Envía la subida y devuelve la respuesta HTTP (cualquier estado). Sin red: lanza. */
export type UploadTransport = (request: UploadRequest) => Promise<Response>;

/** Envío con la credencial del dispositivo (`DeviceAuth.authorized`): renovación y revocación incluidas. */
export type AuthorizedSend = (send: (accessToken: string) => Promise<Response>) => Promise<Response>;

/** Error de la API con la forma de los de oRPC (`status`, `code`, `data`), para clasificarlo igual. */
export class ApiCallError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: unknown;
  constructor(status: number, code: string, message: string, data: unknown) {
    super(message);
    this.name = "ApiCallError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** La copia local del fichero ya no existe: la subida no puede hacerse nunca. */
export class LocalFileMissingError extends Error {
  readonly code = "LOCAL_FILE_MISSING";
  constructor() {
    super("El fichero pendiente de subir ya no está en el dispositivo");
    this.name = "LocalFileMissingError";
  }
}

/** La subida no obtuvo respuesta (sin red, servidor inalcanzable): se puede reintentar. */
export class UploadNetworkError extends Error {
  readonly code = "NETWORK";
  constructor() {
    super("No se ha podido contactar con el servidor");
    this.name = "UploadNetworkError";
  }
}

async function apiCallError(response: Response): Promise<ApiCallError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const code = typeof record["code"] === "string" ? record["code"] : `HTTP_${response.status}`;
  const message = typeof record["message"] === "string" ? record["message"] : `HTTP ${response.status}`;
  return new ApiCallError(response.status, code, message, record["data"] ?? null);
}

export interface UploadAttachmentOptions {
  /** Dirección normalizada del servidor (sin `/api/v1`). */
  serverUrl: string;
  householdId: string;
  /** La misma en cada reintento de la misma subida. */
  idempotencyKey: string;
  file: UploadFile;
  title?: string;
  /** Cabeceras comunes de la aplicación (`X-Fogarr-Client`, `Accept-Language`). */
  headers?: Record<string, string>;
  transport: UploadTransport;
  authorized: AuthorizedSend;
  onProgress?: (fraction: number) => void;
}

export interface UploadOutcome {
  attachment: Attachment;
  /** El servidor devolvió la respuesta guardada de un envío anterior con la misma clave. */
  replayed: boolean;
}

/** `POST /api/v1/households/{householdId}/attachments`. Un error de la API lanza `ApiCallError`. */
export async function uploadAttachment(options: UploadAttachmentOptions): Promise<UploadOutcome> {
  const url = `${options.serverUrl}/api/v1/households/${encodeURIComponent(options.householdId)}/attachments`;
  const response = await options.authorized((accessToken) =>
    options.transport({
      url,
      headers: {
        ...options.headers,
        authorization: `Bearer ${accessToken}`,
        [IDEMPOTENCY_KEY_HEADER]: options.idempotencyKey,
      },
      file: options.file,
      fields: options.title ? { title: options.title } : {},
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    }),
  );
  if (!response.ok) throw await apiCallError(response);
  const attachment = attachmentSchema.parse(await response.json());
  return { attachment, replayed: response.headers.get(IDEMPOTENT_REPLAYED_HEADER) === "true" };
}

/** Extensión de la copia local según el tipo (la cola nombra las copias `<id>.<ext>`). */
export function extensionFor(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    case "image/heic":
      return "heic";
    case "application/pdf":
      return "pdf";
    default:
      return "bin";
  }
}
