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

/** Nadie marcó una toma a su hora: quien no puede preguntar con un formulario (MCP) tiene que decir cuándo se hizo (RF-NUC-169 j). */
export class DoneAtRequiredError extends DomainError {
  readonly status = 422;
  readonly code = "DONE_AT_REQUIRED";
}

/** La credencial presentada no vale (p. ej. un *token* de refresco desconocido o caducado). */
export class UnauthorizedError extends DomainError {
  readonly status = 401;
  readonly code = "UNAUTHORIZED";
}

/** El dispositivo está desvinculado: la aplicación borra sus datos locales (RF-NUC-157). */
export class DeviceRevokedError extends DomainError {
  readonly status = 401;
  readonly code = "DEVICE_REVOKED";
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

/** Lo que se ha escrito para confirmar no es el nombre de lo que se va a borrar (RF-NUC-28). */
export class ConfirmNameMismatchError extends DomainError {
  readonly status = 422;
  readonly code = "CONFIRM_NAME_MISMATCH";
}

/** Demasiados intentos (límite de peticiones). `data.retryAfterSeconds` dice cuánto esperar. */
export class RateLimitedError extends DomainError {
  readonly status = 429;
  readonly code = "RATE_LIMITED";
}

/** El fichero subido supera `FOGARR_MAX_UPLOAD_MB` (docs/spec/01-nucleo.md, RF-NUC-70). */
export class PayloadTooLargeError extends DomainError {
  readonly status = 413;
  readonly code = "PAYLOAD_TOO_LARGE";
}

/** La subida haría superar la cuota de adjuntos del hogar (docs/spec/01-nucleo.md, RF-NUC-77). */
export class QuotaExceededError extends DomainError {
  readonly status = 413;
  readonly code = "QUOTA_EXCEEDED";
}

/**
 * El contenido del fichero no es de un tipo admitido, digan lo que digan su extensión y su
 * `Content-Type` (docs/spec/01-nucleo.md, RF-NUC-70).
 */
export class UnsupportedFileTypeError extends DomainError {
  readonly status = 422;
  readonly code = "UNSUPPORTED_FILE_TYPE";
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}
