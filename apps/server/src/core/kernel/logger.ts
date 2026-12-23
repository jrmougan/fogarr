import pino, { type LoggerOptions } from "pino";
import { describeError } from "./describe-error";

/**
 * Registro estructurado. Prohibido `console.log` fuera de `scripts/`. Nunca se registran
 * importes con nombres, contenido de tickets, tokens ni secretos.
 *
 * Un error se pasa ENTERO en `err` y aquí se registra solo lo que `describeError` deja salir. Un
 * texto se registra tal cual: quien lo escribe responde de lo que lleva.
 */
export const loggerOptions = {
  serializers: { err: (error: unknown) => (typeof error === "string" ? error : describeError(error)) },
  level: process.env["FOGARR_LOG_LEVEL"] ?? (process.env["NODE_ENV"] === "test" ? "silent" : "info"),
  redact: {
    paths: [
      "authorization",
      "cookie",
      "password",
      "token",
      "*.authorization",
      "*.cookie",
      "*.password",
      "*.token",
      "*.apiKey",
      "headers.authorization",
      "headers.cookie",
    ],
    censor: "[redactado]",
  },
} satisfies LoggerOptions;

export const logger = pino(loggerOptions);
