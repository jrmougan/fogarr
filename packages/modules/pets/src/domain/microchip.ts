/** Microchip sin espacios ni guiones y en mayúsculas, como se guarda (RF-MAS-04 a). Vacío: `null`. */
export function normalizeMicrochip(value: string): string | null {
  const clean = value.replace(/[\s-]+/g, "").toUpperCase();
  return clean === "" ? null : clean;
}

/** De 9 a 20 dígitos y letras, ya normalizado. */
export const isValidMicrochip = (normalized: string): boolean => /^[0-9A-Z]{9,20}$/.test(normalized);
