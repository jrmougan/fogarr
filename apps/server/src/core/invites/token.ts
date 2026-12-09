import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { INVITE_TOKEN_PATTERN, INVITE_TOKEN_PREFIX_LENGTH } from "@fogarr/core/kernel";

// Token de invitación (docs/spec/01-nucleo.md, RF-NUC-45): 32 bytes aleatorios del sistema
// (256 bits) en base64url. En la base de datos solo viven su sha256 y sus 8 primeros
// caracteres; el texto en claro existe únicamente en la respuesta de `invites.create`.

const TOKEN_BYTES = 32;

export interface NewInviteToken {
  /** El token en claro: se devuelve UNA vez y no se guarda ni se registra. */
  token: string;
  /** sha256 del token en hexadecimal: lo único que se guarda para reconocerlo. */
  hash: string;
  /** Primeros caracteres, para que quien gestiona las invitaciones distinga un enlace de otro. */
  prefix: string;
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateInviteToken(): NewInviteToken {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, hash: hashInviteToken(token), prefix: token.slice(0, INVITE_TOKEN_PREFIX_LENGTH) };
}

/**
 * Hash con el que buscar un token recibido, o `null` si no tiene forma de token (no se
 * consulta la base de datos por algo que no puede existir).
 */
export function lookupHashOf(token: string): string | null {
  return INVITE_TOKEN_PATTERN.test(token) ? hashInviteToken(token) : null;
}

/**
 * Comparación en tiempo constante de dos hashes (RNF-NUC-02). La búsqueda ya se hace por el
 * sha256, no por el token: lo que el tiempo de la consulta pudiera revelar es un resumen del
 * que no se puede volver al token. Esto cierra además la comparación final.
 */
export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}
