import { DomainError } from "@fogarr/core/kernel";

/**
 * Errores propios de Listas (docs/spec/03-listas.md, apartado 5.2). El texto para el usuario
 * sale de `lists.errors.<CODE>`; `data` nunca lleva nombres de elementos ni notas.
 */
class ListsError extends DomainError {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string, data?: Record<string, unknown>) {
    super(message, data);
    this.status = status;
    this.code = code;
  }
}

/**
 * La lista no existe, es de otro hogar o NO ES VISIBLE para el miembro (una privada ajena):
 * los tres casos responden exactamente lo mismo, para no revelar que existe.
 */
export const listNotFound = () => new ListsError(404, "LIST_NOT_FOUND", "Lista no encontrada");
/** El elemento no existe o no pertenece a esa lista. */
export const itemNotFound = () => new ListsError(404, "ITEM_NOT_FOUND", "Elemento no encontrado");
export const sectionNotFound = () => new ListsError(404, "SECTION_NOT_FOUND", "Sección no encontrada");
/** No existe o es de otro hogar: el mismo 404 (RF-LIS-21). */
export const templateNotFound = () => new ListsError(404, "TEMPLATE_NOT_FOUND", "Plantilla no encontrada");
/** Escritura en una lista archivada (RF-LIS-03 CA2, RF-LIS-32). */
export const listArchived = () => new ListsError(409, "LIST_ARCHIVED", "La lista está archivada");
/** El `id` de cliente ya existe y no corresponde a la misma alta (apartado 5.2, regla 3). */
export const idConflict = () => new ListsError(409, "ID_CONFLICT", "Ese identificador ya está en uso");

/** Dato no válido con un código propio: 422 (`INVALID_AISLE`, `NOTHING_TO_UPDATE`…). */
export const invalidInput = (code: string, message: string, data?: Record<string, unknown>) => new ListsError(422, code, message, data);

/** ¿Es una violación de unicidad de PostgreSQL (23505)? Opcionalmente, de una restricción concreta. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const failure = error as { code?: unknown; constraint?: unknown } | null;
  return failure?.code === "23505" && (constraint === undefined || failure.constraint === constraint);
}
