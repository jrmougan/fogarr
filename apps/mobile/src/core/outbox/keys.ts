// Claves e identificadores de la cola. Puro: la aleatoriedad (criptográfica: `expo-crypto`
// en la aplicación, `node:crypto` en las pruebas) entra por parámetro.

export type RandomBytes = (count: number) => Uint8Array;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** base64url sin relleno. */
export function base64Url(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const n = ((bytes[index] as number) << 16) | ((bytes[index + 1] as number) << 8) | (bytes[index + 2] as number);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]! + ALPHABET[n & 63]!;
  }
  const rest = bytes.length - index;
  if (rest === 1) {
    const n = (bytes[index] as number) << 16;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
  } else if (rest === 2) {
    const n = ((bytes[index] as number) << 16) | ((bytes[index + 1] as number) << 8);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]!;
  }
  return out;
}

/**
 * `Idempotency-Key` de UNA escritura de la cola: 256 bits aleatorios en base64url (43
 * caracteres imprimibles, dentro de los 1–128 que admite el servidor). Se genera al encolar,
 * se guarda con la escritura y se repite en todos sus reintentos (RF-NUC-160, RF-NUC-162).
 */
export function newIdempotencyKey(random: RandomBytes): string {
  const bytes = random(32);
  if (bytes.length !== 32) throw new Error("Aleatoriedad insuficiente para la clave de idempotencia");
  return base64Url(bytes);
}

/** Identificador local de un elemento de la cola (no viaja al servidor). */
export function newEntryId(random: RandomBytes): string {
  return `o_${base64Url(random(15))}`;
}
