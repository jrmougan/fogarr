/**
 * Matrícula normalizada: mayúsculas y sin separadores (RF-VEH-01 b). Devuelve `null`
 * si no queda nada, para guardar «sin matrícula».
 *
 * TODO(vehicles): reglas puras de la especificación: `consumption.ts`,
 * `service-intervals.ts`, `country-profiles/es.ts` (sugerencia de ITV) y `tco.ts`.
 */
export function normalizePlate(plate: string | null | undefined): string | null {
  if (!plate) return null;
  const normalized = plate.toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
  return normalized.length > 0 ? normalized : null;
}
