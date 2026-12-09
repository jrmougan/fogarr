/**
 * Errores de dominio. Los servicios los lanzan y `@/core/http` (servidor) los traduce
 * al formato de error de la API. Nunca se devuelve un mensaje interno al cliente.
 */
export abstract class DomainError extends Error {
  abstract readonly status: number;
  abstract readonly code: string;
  readonly data: Record<string, unknown> | undefined;

  constructor(message: string, data?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.data = data;
  }
}

export class ValidationError extends DomainError {
  readonly status = 422;
  readonly code = "VALIDATION_ERROR";
}

export class NotFoundError extends DomainError {
  readonly status = 404;
  readonly code = "NOT_FOUND";
}

export class ForbiddenError extends DomainError {
  readonly status = 403;
  readonly code = "FORBIDDEN";
}

export class ConflictError extends DomainError {
  readonly status = 409;
  readonly code = "CONFLICT";
}

/** Regla de negocio incumplida, con código propio (p. ej. HOUSEHOLD_NOT_WRITABLE). */
export class PolicyError extends DomainError {
  readonly status = 409;
  readonly code: string;

  constructor(code: string, message: string, data?: Record<string, unknown>) {
    super(message, data);
    this.code = code;
  }
}

/** Denegación por una regla de la instancia, con código propio (p. ej. REGISTRATION_CLOSED). */
export class DeniedError extends DomainError {
  readonly status = 403;
  readonly code: string;

  constructor(code: string, message: string, data?: Record<string, unknown>) {
    super(message, data);
    this.code = code;
  }
}

/** Función apagada en esta instancia o todavía no disponible (p. ej. los hogares efímeros). */
export class FeatureDisabledError extends DomainError {
  readonly status = 403;
  readonly code = "FEATURE_DISABLED";
}

/** Demasiados intentos (límite de peticiones). `data.retryAfterSeconds` dice cuánto esperar. */
export class RateLimitedError extends DomainError {
  readonly status = 429;
  readonly code = "RATE_LIMITED";
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
