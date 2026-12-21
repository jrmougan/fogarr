import { DeniedError, NotFoundError, PolicyError, ValidationError } from "@fogarr/core/kernel";

// Errores de Mantenimiento. El texto para el usuario sale de `maintenance.errors.<CODE>`; `data`
// nunca lleva nombres, notas ni importes. Un identificador de otro hogar, 404 como uno inventado.

export const notFound = (what: string) => new NotFoundError(`${what}: no existe en este hogar`);
/** Dato no válido que depende de otros datos: 422 con el campo. */
export const invalid = (field: string, message: string) => new ValidationError(message, { field });

export const propertyNotEmpty = () => new PolicyError("PROPERTY_NOT_EMPTY", "La vivienda tiene datos: archívala en lugar de borrarla");
export const propertyArchived = () => new PolicyError("PROPERTY_ARCHIVED", "La vivienda está archivada");
export const defaultPropertyRequired = () => new PolicyError("DEFAULT_PROPERTY_REQUIRED", "El hogar necesita una vivienda por defecto: elige otra antes");
export const roomNameTaken = () => new PolicyError("ROOM_NAME_TAKEN", "Ya hay una estancia con ese nombre en la vivienda");
export const assetHasHistory = () => new PolicyError("ASSET_HAS_HISTORY", "El elemento tiene historial: retíralo en lugar de borrarlo");
export const assetRetired = () => new PolicyError("ASSET_RETIRED", "El elemento está retirado");
export const taskNotActive = () => new PolicyError("TASK_NOT_ACTIVE", "La tarea no está activa");
export const taskAlreadyActive = () => new PolicyError("TASK_ALREADY_ACTIVE", "La tarea ya está activa");
export const listsUnavailable = () => new PolicyError("LISTS_UNAVAILABLE", "Listas no está disponible en este hogar");
export const invalidIssueTransition = () => new PolicyError("INVALID_ISSUE_TRANSITION", "La incidencia no puede pasar a ese estado");
export const contractEnded = () => new PolicyError("CONTRACT_ENDED", "El contrato está dado de baja");
export const contractRenewalChanged = () => new PolicyError("CONTRACT_RENEWAL_CHANGED", "La fecha de renovación ha cambiado");
export const contractWithoutRenewal = () => new PolicyError("CONTRACT_WITHOUT_RENEWAL", "El contrato no tiene fecha de renovación");
export const systemTemplateReadOnly = () => new DeniedError("SYSTEM_TEMPLATE_READ_ONLY", "Las plantillas de sistema no se cambian: duplícala");

/** 409 con lo que pasó con la ocurrencia que se vio (`occurrenceClosedDataSchema`). */
export const occurrenceAlreadyClosed = (data: { outcome: "COMPLETED" | "SKIPPED"; interventionId: string | null; performedOn: string | null; performedByMemberId: string | null }) =>
  new PolicyError("OCCURRENCE_ALREADY_CLOSED", "Esa ocurrencia ya se cerró", data);

/** ¿Es una violación de unicidad de PostgreSQL (23505)? Opcionalmente, de una restricción concreta. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  return failure?.code === "23505" && (constraint === undefined || failure.constraint === constraint);
}
