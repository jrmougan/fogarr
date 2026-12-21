/** Bastidor o número de serie: sin espacios y en mayúsculas; vacío, `null`. */
export function normalizeVin(vin: string | null | undefined): string | null {
  const normalized = (vin ?? "").toUpperCase().replace(/\s/g, "");
  return normalized.length > 0 ? normalized : null;
}

/** Un bastidor de 17 caracteres nunca lleva I, O ni Q (RF-VEH-01 d). Con otra longitud es un número de serie. */
export const isSuspiciousVin = (vin: string | null): boolean => vin !== null && vin.length === 17 && /[IOQ]/.test(vin);
