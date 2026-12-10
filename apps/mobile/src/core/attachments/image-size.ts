// Preparación de una foto antes de subirla (RF-NUC-73; 05-clientes-y-api.md, apartado 1.5):
// lado mayor 2560 px como mucho y JPEG con calidad 0,85 (convierte HEIC). Puro.

export const MAX_IMAGE_SIDE = 2560;
export const JPEG_QUALITY = 0.85;

/**
 * Redimensionado para que el lado mayor no pase de `max`, conservando la proporción: se da
 * solo el lado que manda (el otro lo calcula el editor). `null` si ya cabe o si no se conocen
 * las medidas (entonces se recodifica sin redimensionar; el servidor vuelve a limitarla).
 */
export function fitWithin(width: number, height: number, max = MAX_IMAGE_SIDE): { width: number } | { height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (width <= max && height <= max) return null;
  return width >= height ? { width: max } : { height: max };
}
