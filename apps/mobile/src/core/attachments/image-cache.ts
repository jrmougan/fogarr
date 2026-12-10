// Imágenes de los adjuntos en la aplicación (RF-NUC-71; docs/spec/02-gastos.md, apartado 6.6:
// «las imágenes de ticket ya abiertas» se ven sin conexión). Puro: el envío con la credencial
// (`authorized`), el `fetch` y los ficheros entran por parámetro, para probarlo en Node contra
// el servidor real.
//
// El contenido de un adjunto no tiene URL pública ni firmada: se pide SIEMPRE con la credencial
// del dispositivo en la cabecera `Authorization` (nunca en la URL, que acabaría en registros) y
// se guarda en un fichero local, que es lo que pinta `<Image>`. El contenido de un adjunto no
// cambia nunca (sustituir un ticket crea otro adjunto), así que lo guardado no caduca.
import { ApiCallError, type AuthorizedSend } from "./upload";

export type AttachmentVariant = "thumb" | "original";

/** Ruta del contenido de un adjunto en el servidor (`core.attachments.content`). */
export function attachmentContentUrl(serverUrl: string, householdId: string, attachmentId: string, variant: AttachmentVariant): string {
  const base = `${serverUrl}/api/v1/households/${encodeURIComponent(householdId)}/attachments/${encodeURIComponent(attachmentId)}/content`;
  return variant === "thumb" ? `${base}?variant=thumb` : base;
}

/** Ficheros guardados de las imágenes de un servidor (`attachmentImageStore` en el dispositivo). */
export interface AttachmentImageFiles {
  /** URI del fichero `name` si ya está guardado; `null` si no. */
  find(name: string): string | null;
  /** Guarda `bytes` como `name` y devuelve su URI. */
  save(name: string, bytes: Uint8Array): string;
}

export interface LoadAttachmentImageOptions {
  serverUrl: string;
  householdId: string;
  attachmentId: string;
  variant: AttachmentVariant;
  authorized: AuthorizedSend;
  fetch: (request: Request) => Promise<Response>;
  files: AttachmentImageFiles;
  /** Cabeceras comunes de la aplicación (`X-Fogarr-Client`, `Accept-Language`). */
  headers?: Record<string, string>;
}

/** Nombre del fichero guardado: el hogar va en él, así que lo de otro hogar nunca se sirve de aquí. */
export function attachmentImageName(householdId: string, attachmentId: string, variant: AttachmentVariant): string {
  const safe = (value: string) => {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new Error("Identificador no válido");
    return value;
  };
  return `${safe(householdId)}-${safe(attachmentId)}-${variant}.img`;
}

/**
 * URI local de la imagen de un adjunto: la guardada, o la descarga con la credencial y la
 * guarda. Un error de la API (404 si no existe o es de otro hogar) lanza `ApiCallError`; sin
 * red, lanza el error del `fetch`.
 */
export async function loadAttachmentImage(options: LoadAttachmentImageOptions): Promise<string> {
  const name = attachmentImageName(options.householdId, options.attachmentId, options.variant);
  const saved = options.files.find(name);
  if (saved) return saved;
  const url = attachmentContentUrl(options.serverUrl, options.householdId, options.attachmentId, options.variant);
  const response = await options.authorized((accessToken) =>
    options.fetch(new Request(url, { headers: { ...options.headers, authorization: `Bearer ${accessToken}` } })),
  );
  if (!response.ok) {
    let body: Record<string, unknown> = {};
    try {
      body = (await response.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const code = typeof body["code"] === "string" ? body["code"] : `HTTP_${response.status}`;
    throw new ApiCallError(response.status, code, typeof body["message"] === "string" ? body["message"] : code, body["data"] ?? null);
  }
  const type = response.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new ApiCallError(415, "NOT_AN_IMAGE", "El adjunto no es una imagen", null);
  return options.files.save(name, new Uint8Array(await response.arrayBuffer()));
}
