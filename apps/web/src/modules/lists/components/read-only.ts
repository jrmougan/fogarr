import type { HouseholdView } from "@/core/household";

/**
 * ¿Se puede escribir en las listas del hogar? (RF-LIS-32.) Solo un hogar ARCHIVADO las deja
 * de solo lectura: «cerrado para liquidar» (`SETTLING`) solo afecta a Gastos (CA2). Un estado
 * desconocido (enumerado abierto) se trata como de solo lectura.
 */
export function canWriteHousehold(household: Pick<HouseholdView, "status">): boolean {
  return household.status === "ACTIVE" || household.status === "SETTLING";
}
