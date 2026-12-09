import { ATTACHMENT_IMAGE_MAX_SIDE, ATTACHMENT_THUMB_SIDE } from "@fogarr/core/lib/attachments";

/**
 * Tope de píxeles de una imagen de entrada: 50 megapíxeles. Una «bomba de descompresión»
 * (un PNG de pocos kB que declara 30 000 × 30 000 píxeles) se rechaza al leer su cabecera,
 * antes de descodificar nada. Cubre de sobra las fotos de un móvil (48 Mpx), que además la
 * web y la aplicación reducen a 2560 px antes de subirlas.
 */
export const MAX_INPUT_PIXELS = 50_000_000;

/** Segundos que puede tardar `sharp` con una imagen antes de abandonar. */
const PROCESSING_TIMEOUT_SECONDS = 30;

export type ImageRejection = "pixels" | "corrupt";

/** La imagen no se puede (o no se debe) procesar. El servicio responde 422. */
export class ImageRejectedError extends Error {
  constructor(readonly reason: ImageRejection) {
    super(reason === "pixels" ? "La imagen tiene demasiados píxeles" : "La imagen no se puede leer");
    this.name = "ImageRejectedError";
  }
}

export interface NormalizedImage {
  width: number;
  height: number;
  sizeBytes: number;
}

type Sharp = (typeof import("sharp"))["default"];
let sharpModule: Promise<Sharp> | undefined;

/**
 * `sharp` se carga en la primera imagen, no al arrancar: la memoria en reposo del servidor
 * no cambia. Una sola hebra de libvips y sin caché, para que el normalizado no dispare la
 * memoria nativa (01-stack.md, apartado 6).
 */
function loadSharp(): Promise<Sharp> {
  sharpModule ??= import("sharp").then((module) => {
    const sharp = module.default;
    sharp.concurrency(1);
    sharp.cache(false);
    return sharp;
  });
  return sharpModule;
}

/**
 * Normaliza una imagen ya identificada como JPEG, PNG o WebP (03-tenancy-y-seguridad.md,
 * apartado 7.4): la DESCODIFICA y la vuelve a codificar como WebP (calidad 82), girada según
 * su orientación EXIF, con el lado mayor a 2560 px como mucho y SIN metadatos (EXIF con la
 * ubicación, XMP, IPTC, perfil de color, comentarios). Escribe además la miniatura de 400 px.
 *
 * Como el resultado se genera a partir de los píxeles, nada de lo que el fichero original
 * llevase además de la imagen (un HTML o un script pegado detrás, un segundo fichero)
 * llega al disco.
 */
export async function normalizeImage(inputPath: string, outputPath: string, thumbPath: string): Promise<NormalizedImage> {
  const sharp = await loadSharp();
  const options = { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" as const, sequentialRead: true };
  try {
    const metadata = await sharp(inputPath, options).metadata();
    const { width, height } = metadata;
    if (!width || !height) throw new ImageRejectedError("corrupt");
    if (width * height > MAX_INPUT_PIXELS) throw new ImageRejectedError("pixels");

    const output = await sharp(inputPath, options)
      .timeout({ seconds: PROCESSING_TIMEOUT_SECONDS })
      .rotate() // aplica la orientación EXIF; sin `withMetadata()`, la salida no lleva metadatos
      .resize({ width: ATTACHMENT_IMAGE_MAX_SIDE, height: ATTACHMENT_IMAGE_MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(outputPath);
    await sharp(outputPath, options)
      .timeout({ seconds: PROCESSING_TIMEOUT_SECONDS })
      .resize({ width: ATTACHMENT_THUMB_SIDE, height: ATTACHMENT_THUMB_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 75 })
      .toFile(thumbPath);
    return { width: output.width, height: output.height, sizeBytes: output.size };
  } catch (error) {
    if (error instanceof ImageRejectedError) throw error;
    const message = error instanceof Error ? error.message : "";
    throw new ImageRejectedError(/pixel limit/i.test(message) ? "pixels" : "corrupt");
  }
}
