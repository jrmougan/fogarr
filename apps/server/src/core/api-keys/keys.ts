import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { API_KEY_PATTERN, API_KEY_PREFIX, apiKeyDisplayPrefix } from "@fogarr/core/kernel";

// El secreto de una clave de API (docs/spec/01-nucleo.md, RF-NUC-140). Sale del generador
// aleatorio del sistema y en la base de datos solo vive su sha256: el texto en claro existe
// únicamente en la respuesta que lo entrega.

const KEY_BYTES = 32;

/** sha256 en hexadecimal: lo único que se guarda de una clave. */
export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** Comparación en tiempo constante de dos hashes. */
export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface NewApiKey {
  /** En claro: se entrega UNA vez y no se guarda ni se registra. */
  value: string;
  hash: string;
  /** `fgr_` y cuatro caracteres: lo que se enseña en la lista. */
  prefix: string;
}

/** Clave nueva: `fgr_` + 32 bytes aleatorios en base64url (256 bits). */
export function generateApiKey(): NewApiKey {
  const value = `${API_KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;
  return { value, hash: hashApiKey(value), prefix: apiKeyDisplayPrefix(value) };
}

/** Hash con el que buscar una clave, o `null` si no tiene su forma (no se consulta la base de datos). */
export function apiKeyLookup(key: string): string | null {
  return API_KEY_PATTERN.test(key) ? hashApiKey(key) : null;
}
