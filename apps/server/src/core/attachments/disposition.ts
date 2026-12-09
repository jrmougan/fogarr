import { downloadFileName, type AttachmentStoredType } from "@fogarr/core/lib/attachments";

/**
 * Cabeceras de una descarga (03-tenancy-y-seguridad.md, apartado 7.6). Junto con el
 * `Content-Type` de la lista cerrada, hacen que nada subido se interprete como una página
 * del propio origen:
 *
 *  - `X-Content-Type-Options: nosniff`: el navegador no adivina otro tipo.
 *  - `Content-Disposition`: `inline` solo para las imágenes (que el servidor ha recodificado);
 *    un PDF, que se guarda tal cual, se descarga (`attachment`) y no se abre en el origen.
 *  - `Cache-Control: private…`: el contenido de un adjunto no cambia nunca, pero es privado.
 */
export function contentHeaders(originalName: string, mimeType: AttachmentStoredType) {
  return {
    "content-disposition": contentDisposition(mimeType === "application/pdf" ? "attachment" : "inline", downloadFileName(originalName, mimeType)),
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff" as const,
  };
}

/**
 * Valor de `Content-Disposition` (RFC 6266) con un nombre que puede traer cualquier cosa:
 * `filename` lleva solo ASCII imprimible sin comillas ni barras invertidas (lo demás, `_`) y
 * `filename*` el nombre real en UTF-8 con codificación por ciento (RFC 5987). El valor nunca
 * contiene saltos de línea ni caracteres fuera de ASCII: no se puede inyectar otra cabecera.
 */
export function contentDisposition(kind: "inline" | "attachment", fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
