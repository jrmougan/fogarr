/**
 * Errores comunes a todas las rutas (05-clientes-y-api.md, apartado 2.2, regla 5).
 * Formato nativo de oRPC: `{ defined, code, status, message, data }`. El cliente traduce
 * `errors.<CODE>`; si no conoce el código, muestra `message`.
 */
export const commonErrors = {
  UNAUTHORIZED: { status: 401, message: "No autenticado" },
  DEVICE_REVOKED: { status: 401, message: "Dispositivo desvinculado" },
  FORBIDDEN: { status: 403, message: "Sin permiso" },
  /** Escritura con una clave de API de solo lectura (RF-NUC-141): vale para toda ruta. */
  API_KEY_READ_ONLY: { status: 403, message: "Esta clave de API solo permite leer" },
  NOT_FOUND: { status: 404, message: "No encontrado" },
  CONFLICT: { status: 409, message: "Conflicto" },
  /** Escritura en un hogar archivado (docs/spec/01-nucleo.md, RF-NUC-25): vale para toda ruta de hogar. */
  HOUSEHOLD_NOT_WRITABLE: { status: 409, message: "El hogar está archivado" },
  VALIDATION_ERROR: { status: 422, message: "Datos no válidos" },
  CLIENT_TOO_OLD: { status: 426, message: "Actualiza la aplicación" },
  RATE_LIMITED: { status: 429, message: "Demasiadas peticiones" },
} as const;

export type CommonErrorCode = keyof typeof commonErrors;
