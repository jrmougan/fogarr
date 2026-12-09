/**
 * Reglas puras de los adjuntos, comunes al servidor y a los clientes
 * (docs/arquitectura/03-tenancy-y-seguridad.md, apartado 7).
 */

/** Tipos que el servidor acepta, decididos SIEMPRE por el contenido del fichero. */
export const ATTACHMENT_ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export type AttachmentAcceptedType = (typeof ATTACHMENT_ACCEPTED_TYPES)[number];

/**
 * Tipos con los que se GUARDA y se sirve un adjunto: toda imagen se recodifica a WebP y el
 * PDF se guarda tal cual. Es la lista cerrada del `Content-Type` de una descarga.
 */
export const ATTACHMENT_STORED_TYPES = ["image/webp", "application/pdf"] as const;
export type AttachmentStoredType = (typeof ATTACHMENT_STORED_TYPES)[number];

/** Papel de un adjunto en la entidad a la que está enlazado (`core_attachment_link.role`). */
export const ATTACHMENT_ROLES = ["receipt", "photo", "document", "invoice", "avatar"] as const;
export type AttachmentRole = (typeof ATTACHMENT_ROLES)[number];

/** Lado mayor de una imagen normalizada, en píxeles. */
export const ATTACHMENT_IMAGE_MAX_SIDE = 2560;
/** Lado mayor de la miniatura, en píxeles. */
export const ATTACHMENT_THUMB_SIDE = 400;
/** Longitud máxima del nombre mostrado y del título. */
export const ATTACHMENT_NAME_MAX_LENGTH = 120;
export const ATTACHMENT_TITLE_MAX_LENGTH = 120;

const FALLBACK_NAME = "adjunto";

// Caracteres de control (incluido el byte nulo), marcas de dirección del texto (con ellas
// «factura‮fdp.exe» se lee «facturaexe.pdf») y separadores invisibles.
const UNSAFE_CHARACTERS = /[\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
const RESERVED_CHARACTERS = /[<>:"|?*]/g;

/**
 * Nombre de fichero para ENSEÑAR, a partir del que dijo el cliente. Nunca es una ruta: se
 * queda con lo que sigue a la última barra (de cualquier sentido), quita caracteres de
 * control y de dirección del texto, los reservados y los puntos y espacios de los extremos,
 * y lo acota. El resultado no contiene `/`, `\` ni `..` como nombre.
 *
 * NO sirve para construir rutas en disco: el nombre en disco es el identificador que genera
 * el servidor, y este valor solo se guarda en la base de datos.
 */
export function sanitizeFileName(value: string, maxLength: number = ATTACHMENT_NAME_MAX_LENGTH): string {
  const lastSegment = value.normalize("NFC").split(/[\\/]/).at(-1) ?? "";
  const cleaned = lastSegment
    .replace(UNSAFE_CHARACTERS, "")
    .replace(RESERVED_CHARACTERS, "_")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (cleaned.length === 0) return FALLBACK_NAME;
  const characters = Array.from(cleaned);
  if (characters.length <= maxLength) return cleaned;
  // Al recortar se conserva la extensión, que es lo que orienta a quien lo lee.
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 ? Array.from(cleaned.slice(dot)) : [];
  if (extension.length === 0 || extension.length > 10) return characters.slice(0, maxLength).join("").trimEnd();
  const stem = Array.from(cleaned.slice(0, dot)).slice(0, maxLength - extension.length).join("").replace(/[.\s]+$/g, "");
  return `${stem || FALLBACK_NAME}${extension.join("")}`;
}

/** Extensión con la que se guarda y se descarga cada tipo almacenado. */
export function extensionOfStoredType(mimeType: AttachmentStoredType): "webp" | "pdf" {
  return mimeType === "application/pdf" ? "pdf" : "webp";
}

/**
 * Nombre con el que se descarga un adjunto: el nombre mostrado con la extensión del tipo
 * REAL almacenado («foto.jpg» se guardó como WebP y se descarga como «foto.webp»), de modo
 * que la extensión nunca contradice al contenido.
 */
export function downloadFileName(originalName: string, mimeType: AttachmentStoredType): string {
  const safe = sanitizeFileName(originalName, ATTACHMENT_NAME_MAX_LENGTH - 5);
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  return `${stem}.${extensionOfStoredType(mimeType)}`;
}

/**
 * Tamaño de una imagen reducida para que su lado mayor no pase de `maxSide`, conservando la
 * proporción. Nunca amplía.
 */
export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number; resized: boolean } {
  if (!(width > 0) || !(height > 0) || !(maxSide > 0)) throw new RangeError("fitWithin: las medidas deben ser positivas");
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height, resized: false };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), resized: true };
}
