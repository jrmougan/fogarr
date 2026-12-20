import { createHmac, randomInt } from "node:crypto";
import { PAIRING_CODE_ALPHABET } from "@fogarr/core/kernel";

// Códigos de recuperación (RF-NUC-15): 10 de 16 símbolos del alfabeto sin ambigüedades
// (≈ 79 bits cada uno). En la base de datos solo vive su HMAC, ligado al usuario.

export const RECOVERY_CODE_COUNT = 10;
const CODE_LENGTH = 16;
const HASH_PREFIX = "rc1_";
const HASH_PATTERN = /^rc1_[A-Za-z0-9_-]{43}$/;

/** `XXXX-XXXX-XXXX-XXXX`, sin sesgo (`randomInt`). */
export function generateRecoveryCode(): string {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    if (index > 0 && index % 4 === 0) code += "-";
    code += PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)];
  }
  return code;
}

export const normalizeRecoveryCode = (code: string): string => code.replace(/[\s-]/g, "").toUpperCase();

export function recoveryCodeHash(key: string, userId: string, code: string): string {
  return HASH_PREFIX + createHmac("sha256", key).update(`${userId}:${normalizeRecoveryCode(code)}`, "utf8").digest("base64url");
}

/**
 * Lee la columna `backupCodes`. Lanza si contiene cualquier cosa que no sea un hash (sin decir
 * qué: podría ser un código en claro).
 */
export function parseRecoveryCodeHashes(json: string): string[] {
  let value: unknown = null;
  try {
    value = JSON.parse(json);
  } catch {
    // Se trata igual que una lista mal formada.
  }
  if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string" && HASH_PATTERN.test(item))) {
    throw new Error("la lista de códigos de recuperación no contiene solo hashes");
  }
  return value;
}
