import type { OdometerConflictData } from "@fogarr/module-vehicles/domain/types";
import { DomainError, NotFoundError, PolicyError, ValidationError } from "@fogarr/core/kernel";

// Errores de Vehículos. El texto para el usuario sale de `vehicles.errors.<CODE>`; `data` nunca lleva
// nombres, matrículas ni importes. Un identificador de otro hogar, 404 como uno inventado.

export const notFound = (what: string) => new NotFoundError(`${what}: no existe en este hogar`);
/** Dato no válido que depende de otros datos: 422 con el campo. */
export const invalid = (field: string, message: string) => new ValidationError(message, { field });

export const plateTaken = () => new PolicyError("VEHICLE_PLATE_TAKEN", "Ya hay un vehículo con esa matrícula");
export const vehicleArchived = () => new PolicyError("VEHICLE_ARCHIVED", "El vehículo está archivado");
export const sectionDisabled = () => new PolicyError("SECTION_DISABLED", "Ese vehículo no lleva este dato");
export const readingIsDerived = () => new PolicyError("READING_IS_DERIVED", "La lectura sale de otro registro: cámbiala allí");

/** 422 con código propio. */
export class VehicleInputError extends DomainError {
  readonly status = 422;
  constructor(
    readonly code: string,
    message: string,
    data?: Record<string, unknown>,
  ) {
    super(message, data);
  }
}
/** Con la lectura con la que choca. */
export const odometerInconsistent = (data: OdometerConflictData) => new VehicleInputError("ODOMETER_INCONSISTENT", "Los kilómetros no encajan con otra lectura", data);
export const refuelAmountsMismatch = () => new VehicleInputError("REFUEL_AMOUNTS_MISMATCH", "La cantidad por el precio no da ese importe");
export const energyNotAllowed = () => new VehicleInputError("ENERGY_NOT_ALLOWED", "Ese vehículo no usa esa energía");
export const planRequiresOdometer = () => new VehicleInputError("PLAN_REQUIRES_ODOMETER", "Falta saber cuántos kilómetros lleva");
export const confirmNameMismatch = () => new VehicleInputError("CONFIRM_NAME_MISMATCH", "El nombre escrito no es el del vehículo");
export const taxYearExists = () => new PolicyError("TAX_YEAR_EXISTS", "Ya está apuntado el impuesto de ese año");

/** ¿Es una violación de unicidad de PostgreSQL (23505)? Opcionalmente, de una restricción concreta. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  return failure?.code === "23505" && (constraint === undefined || failure.constraint === constraint);
}
