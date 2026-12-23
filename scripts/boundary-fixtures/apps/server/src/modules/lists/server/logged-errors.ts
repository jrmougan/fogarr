// Casos que `scripts/check-logged-errors.ts` DEBE detectar (uno por línea marcada).
declare const logger: Record<"info" | "warn" | "error", (payload: object, message: string) => void>;
declare const deps: { logger: typeof logger };
declare const error: Error;
declare const cause: Error;
declare const messageOf: (value: unknown) => string;

export function bad(): object {
  logger.error({ err: error.message }, "x"); // el mensaje
  logger.error({ err: error instanceof Error ? error.message : String(error) }, "x"); // el mensaje, con rodeo
  logger.warn({ err: messageOf(error) }, "x"); // una función que lo saca
  logger.warn({ err: `${error}` }, "x"); // una plantilla
  logger.error({ reason: error.message }, "x"); // con otra clave
  deps.logger.error({ detail: { stack: cause.stack } }, "x"); // la traza, anidada
  logger.info({ reason: String(cause) }, "x"); // el error hecho texto
  logger.info({}, `falló: ${error.message}`); // en el texto
  return { job: "x", err: error.message }; // preparado antes de registrarlo
}

export function good(err: unknown): string {
  logger.error({ err: error }, "x");
  logger.error({ err: cause }, "x");
  logger.error({ err }, "x");
  return error.message;
}
