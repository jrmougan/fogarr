import { ATTACHMENT_IMAGE_MAX_SIDE, fitWithin } from "@fogarr/core/lib/attachments";

/** Tipos que el navegador sabe descodificar y que merece la pena reducir antes de subir. */
const SCALABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * Reduce en el navegador una imagen cuyo lado mayor pasa de 2560 px (RF-NUC-70), para no
 * subir los 10 MB de una foto de móvil. Es solo un ahorro: el servidor decide el tipo por el
 * contenido, vuelve a reducir y recodifica SIEMPRE. Si el navegador no puede (formato raro,
 * sin `createImageBitmap`), se sube el fichero tal cual.
 */
export async function prepareImage(file: File): Promise<File> {
  if (!SCALABLE.has(file.type) || typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }
  try {
    const size = fitWithin(bitmap.width, bitmap.height, ATTACHMENT_IMAGE_MAX_SIDE);
    if (!size.resized) return file;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
