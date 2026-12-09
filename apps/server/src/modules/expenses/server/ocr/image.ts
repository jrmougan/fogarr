// Formato de la imagen enviada al OCR (docs/spec/02-gastos.md, RF-GAS-22 CA6). El adjunto
// almacenado es siempre WebP; la conversión a JPEG (calidad 90) se hace en memoria, sin
// tocar el adjunto, y solo si algún proveedor la pide.

type Sharp = (typeof import("sharp"))["default"];
let sharpModule: Promise<Sharp> | undefined;

/** `sharp` se carga en la primera conversión, con los mismos ajustes que los adjuntos del núcleo. */
function loadSharp(): Promise<Sharp> {
  sharpModule ??= import("sharp").then((module) => {
    const sharp = module.default;
    sharp.concurrency(1);
    sharp.cache(false);
    return sharp;
  });
  return sharpModule;
}

export async function webpToJpeg(webp: Buffer): Promise<Buffer> {
  const sharp = await loadSharp();
  return sharp(webp, { failOn: "error" }).timeout({ seconds: 20 }).jpeg({ quality: 90 }).toBuffer();
}

/** Da los bytes en el formato pedido, convirtiendo como mucho una vez. */
export function imageSource(webp: Buffer): (format: "webp" | "jpeg") => Promise<Buffer> {
  let jpeg: Promise<Buffer> | undefined;
  return (format) => {
    if (format === "webp") return Promise.resolve(webp);
    jpeg ??= webpToJpeg(webp);
    return jpeg;
  };
}
