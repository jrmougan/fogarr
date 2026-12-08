import pino from "pino";

/**
 * Registro estructurado. Prohibido `console.log` fuera de `scripts/`. Nunca se registran
 * importes con nombres, contenido de tickets, tokens ni secretos.
 */
export const logger = pino({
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
});
