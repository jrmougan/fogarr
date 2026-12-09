import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import {
  PAIRING_CODE_ALPHABET,
  PAIRING_SHORT_CODE_LENGTH,
  PKCE_CHALLENGE_PATTERN,
  PKCE_VERIFIER_PATTERN,
} from "@fogarr/core/kernel";
import { DEVICE_ACCESS_TOKEN_PREFIX, DEVICE_REFRESH_TOKEN_PREFIX } from "@/core/auth";

// Secretos de los dispositivos (docs/spec/01-nucleo.md, RF-NUC-153 a RF-NUC-155). Todos
// salen del generador aleatorio del sistema y en la base de datos solo vive su sha256: el
// texto en claro existe únicamente en la respuesta que lo entrega.

const TOKEN_BYTES = 32;
const TOKEN_BODY = "[A-Za-z0-9_-]{43}";
const ACCESS_TOKEN_PATTERN = new RegExp(`^${DEVICE_ACCESS_TOKEN_PREFIX}${TOKEN_BODY}$`);
const REFRESH_TOKEN_PATTERN = new RegExp(`^${DEVICE_REFRESH_TOKEN_PREFIX}${TOKEN_BODY}$`);

/** sha256 en hexadecimal: lo único que se guarda de un código o de un *token*. */
export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Comparación en tiempo constante de dos textos (hashes o retos PKCE). */
export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface NewSecret {
  /** En claro: se entrega UNA vez y no se guarda ni se registra. */
  value: string;
  hash: string;
}

const secret = (value: string): NewSecret => ({ value, hash: hashSecret(value) });

/** *Token* de acceso: `fgd_a_` + 32 bytes aleatorios en base64url. */
export const generateAccessToken = (): NewSecret => secret(`${DEVICE_ACCESS_TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`);
/** *Token* de refresco: `fgd_r_` + 32 bytes aleatorios en base64url. */
export const generateRefreshToken = (): NewSecret => secret(`${DEVICE_REFRESH_TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`);

/** Código del flujo A (`/pair`): 32 bytes aleatorios; nadie lo teclea y además lo ata PKCE. */
export const generateLongPairingCode = (): NewSecret => secret(randomBytes(TOKEN_BYTES).toString("base64url"));

/** Código del QR (flujo B): 8 símbolos del alfabeto sin ambigüedades, sin sesgo (`randomInt`). */
export function generateShortPairingCode(): NewSecret {
  let code = "";
  for (let index = 0; index < PAIRING_SHORT_CODE_LENGTH; index += 1) code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  return secret(code);
}

/** Hash con el que buscar un *token* de acceso, o `null` si no tiene su forma (no se consulta la base de datos). */
export function accessTokenLookup(token: string): string | null {
  return ACCESS_TOKEN_PATTERN.test(token) ? hashSecret(token) : null;
}

export function refreshTokenLookup(token: string): string | null {
  return REFRESH_TOKEN_PATTERN.test(token) ? hashSecret(token) : null;
}

/** Reto PKCE de un verificador: `base64url(sha256(verificador))` (RFC 7636, método S256). */
export function pkceChallengeOf(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/**
 * ¿Demuestra el verificador que quien canjea es quien pidió el código? SOLO S256: el reto
 * guardado nunca se compara con el verificador tal cual (`plain` no existe). Sin verificador,
 * o con uno que no tiene la forma de la RFC, la respuesta es `false`.
 */
export function verifyPkce(challenge: string, verifier: string | undefined): boolean {
  if (verifier === undefined || !PKCE_VERIFIER_PATTERN.test(verifier) || !PKCE_CHALLENGE_PATTERN.test(challenge)) return false;
  return sameSecret(pkceChallengeOf(verifier), challenge);
}
