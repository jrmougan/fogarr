// API pública de `@/core/attachments`: dirección del contenido de un adjunto y preparación
// de una imagen antes de subirla. La subida y el borrado son hooks de `@fogarr/core/client`.
import { attachmentContentPath } from "@fogarr/core/client";

export { prepareImage } from "./prepare";

/**
 * Dirección (del mismo origen) del contenido de un adjunto, para el `src` de un `<img>` o el
 * `href` de un enlace: el navegador manda la cookie de sesión y el servidor comprueba el
 * acceso en cada petición. No hay `fetch` ni direcciones firmadas.
 */
export function attachmentUrl(householdId: string, attachmentId: string, variant: "original" | "thumb" = "original"): string {
  return `/api/v1${attachmentContentPath(householdId, attachmentId, variant)}`;
}
