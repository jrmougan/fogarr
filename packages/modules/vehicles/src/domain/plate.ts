/**
 * Matrícula normalizada: mayúsculas y sin separadores (RF-VEH-01 b). Devuelve `null` si no queda
 * nada, para guardar «sin matrícula». Si tiene la forma de su país lo dice `isUsualPlate` del perfil.
 */
export function normalizePlate(plate: string | null | undefined): string | null {
  if (!plate) return null;
  const normalized = plate.toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
  return normalized.length > 0 ? normalized : null;
}
