import { ConflictError, DomainError, NotFoundError, PolicyError, ValidationError } from "@fogarr/core/kernel";

// Errores de Mascotas. El texto para el usuario sale de `pets.errors.<CODE>`; `data` nunca lleva nombres
// ni datos de salud. Un identificador de otro hogar, 404 como uno inventado.

export const notFound = (what: string) => new NotFoundError(`${what}: no existe en este hogar`);
/** Dato no válido que depende de otros datos: 422 con el campo. */
export const invalid = (field: string, message: string) => new ValidationError(message, { field });

/** 422 con código propio. */
export class PetInputError extends DomainError {
  readonly status = 422;
  constructor(
    readonly code: string,
    message: string,
    data?: Record<string, unknown>,
  ) {
    super(message, data);
  }
}

export const microchipDuplicated = () => new PolicyError("PET_MICROCHIP_DUPLICATED", "Ya hay otra mascota con ese microchip");
export const petNotActive = () => new PolicyError("PET_NOT_ACTIVE", "La mascota ya no está activa");
export const medicationNotActive = () => new PolicyError("PET_MEDICATION_NOT_ACTIVE", "La medicación no admite ese cambio");
export const visitAlreadyCompleted = () => new PolicyError("PET_VISIT_ALREADY_COMPLETED", "La visita ya no está programada");
export const dietOverlap = () => new PolicyError("PET_DIET_OVERLAP", "Ya hay una dieta en esas fechas");
export const serviceCancelled = () => new PolicyError("PET_SERVICE_CANCELLED", "Una reserva cancelada no cambia de tipo ni de fechas");
export const serviceNotCancellable = () => new PolicyError("PET_SERVICE_NOT_CANCELLABLE", "Solo se cancela lo que aún no ha empezado");
export const alreadySaved = () => new PolicyError("PET_RECORD_ALREADY_SAVED", "Ya se guardó antes con otros datos");
export const confirmNameMismatch = () => new PetInputError("CONFIRM_NAME_MISMATCH", "El nombre escrito no es el de la mascota");
export const idReused = () => new ConflictError("Ese identificador ya está en uso con otro contenido", { reason: "log-id-reused" });

/** ¿Es una violación de unicidad de PostgreSQL (23505)? Opcionalmente, de una restricción concreta. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  return failure?.code === "23505" && (constraint === undefined || failure.constraint === constraint);
}
