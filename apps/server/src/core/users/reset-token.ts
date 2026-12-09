import { createHash, randomBytes } from "node:crypto";

// Token de un enlace de restablecimiento (docs/spec/01-nucleo.md, RF-NUC-13): 32 bytes
// aleatorios del sistema (256 bits) en base64url. En la base de datos solo vive su sha256,
// dentro del `identifier` de `core_verification`; el texto en claro existe únicamente en la
// salida de `fogarr user reset-password`.

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const IDENTIFIER_PREFIX = "password-reset:";

export function generateResetToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

/** `identifier` de `core_verification` para un token: el prefijo y su sha256 en hexadecimal. */
export function resetIdentifierOf(token: string): string {
  return `${IDENTIFIER_PREFIX}${createHash("sha256").update(token, "utf8").digest("hex")}`;
}

/** Como `resetIdentifierOf`, o `null` si el texto no tiene forma de token (no se consulta la base de datos). */
export function lookupResetIdentifier(token: string): string | null {
  return TOKEN_PATTERN.test(token) ? resetIdentifierOf(token) : null;
}

/** Patrón `LIKE` de todos los enlaces de restablecimiento. */
export const RESET_IDENTIFIER_LIKE = `${IDENTIFIER_PREFIX}%`;
