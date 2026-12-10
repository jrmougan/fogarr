// PKCE (RFC 7636) y `state` del emparejamiento desde el móvil (RF-NUC-153). Puro: la
// aleatoriedad y el sha256 entran por parámetro (en la aplicación, `expo-crypto`; en las
// pruebas, `node:crypto`). El verificador NUNCA sale del dispositivo: solo viaja el reto, y
// el verificador va únicamente en el canje (`devices.token`), al servidor que lo pidió.
import { PAIR_STATE_PATTERN, PKCE_CHALLENGE_PATTERN, PKCE_VERIFIER_PATTERN } from "@fogarr/core/kernel";

/** Bytes aleatorios de un generador criptográfico. */
export type RandomBytes = (count: number) => Uint8Array;
/** sha256 de un texto ASCII. */
export type Sha256 = (ascii: string) => Promise<Uint8Array>;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** `base64url` sin relleno (RFC 4648, apartado 5), sin depender de `Buffer` ni de `btoa`. */
export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const n = ((bytes[index] as number) << 16) | ((bytes[index + 1] as number) << 8) | (bytes[index + 2] as number);
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63) + ALPHABET.charAt((n >> 6) & 63) + ALPHABET.charAt(n & 63);
  }
  const rest = bytes.length - index;
  if (rest === 1) {
    const n = (bytes[index] as number) << 16;
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63);
  } else if (rest === 2) {
    const n = ((bytes[index] as number) << 16) | ((bytes[index + 1] as number) << 8);
    out += ALPHABET.charAt((n >> 18) & 63) + ALPHABET.charAt((n >> 12) & 63) + ALPHABET.charAt((n >> 6) & 63);
  }
  return out;
}

/** Bytes aleatorios comprobados: un generador que devuelve menos de lo pedido es un fallo. */
function randomOf(random: RandomBytes, count: number): Uint8Array {
  const bytes = random(count);
  if (bytes.length !== count) throw new Error("El generador aleatorio no ha devuelto los bytes pedidos");
  return bytes;
}

/** Reto S256: `base64url(sha256(verificador))`, 43 caracteres. `plain` no existe. */
export async function pkceChallenge(verifier: string, sha256: Sha256): Promise<string> {
  if (!PKCE_VERIFIER_PATTERN.test(verifier)) throw new Error("Verificador PKCE no válido");
  const challenge = base64UrlEncode(await sha256(verifier));
  if (!PKCE_CHALLENGE_PATTERN.test(challenge)) throw new Error("Reto PKCE no válido");
  return challenge;
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

/** Verificador de 32 bytes aleatorios (43 caracteres `base64url`) y su reto S256. */
export async function createPkcePair(random: RandomBytes, sha256: Sha256): Promise<PkcePair> {
  const verifier = base64UrlEncode(randomOf(random, 32));
  return { verifier, challenge: await pkceChallenge(verifier, sha256) };
}

/** `state` de 32 bytes aleatorios (43 caracteres): lo bastante largo para no adivinarse. */
export function createPairState(random: RandomBytes): string {
  const state = base64UrlEncode(randomOf(random, 32));
  if (!PAIR_STATE_PATTERN.test(state)) throw new Error("state no válido");
  return state;
}

/**
 * Comparación en tiempo constante respecto al contenido: recorre siempre la longitud del
 * valor esperado y no sale antes al encontrar la primera diferencia. La longitud del
 * esperado no es secreta (siempre 43).
 */
export function constantTimeEqual(expected: string, received: string): boolean {
  let diff = expected.length ^ received.length;
  for (let index = 0; index < expected.length; index += 1) {
    diff |= expected.charCodeAt(index) ^ (index < received.length ? received.charCodeAt(index) : 0);
  }
  return diff === 0;
}
