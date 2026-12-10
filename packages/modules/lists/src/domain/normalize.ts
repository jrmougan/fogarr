import { normalizeText } from "@fogarr/core/lib/text";

/**
 * Nombre normalizado de un elemento (docs/spec/03-listas.md, apartado 4.7): minúsculas, sin
 * tildes y con los espacios colapsados. Sirve para el aviso «Ya está en la lista»
 * (RF-LIS-07 CA4); el nombre se guarda siempre tal como lo escribió la persona.
 */
export function normalizeItemName(name: string): string {
  return normalizeText(name);
}

/**
 * El elemento PENDIENTE con el mismo nombre normalizado, si lo hay (RF-LIS-07 CA4). Los
 * duplicados se permiten: esto solo alimenta un aviso no bloqueante.
 */
export function findPendingDuplicate<T extends { name: string; isChecked: boolean }>(items: readonly T[], name: string): T | null {
  const wanted = normalizeItemName(name);
  if (wanted === "") return null;
  return items.find((item) => !item.isChecked && normalizeItemName(item.name) === wanted) ?? null;
}
