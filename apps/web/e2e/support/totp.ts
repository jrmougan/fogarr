import { createHmac } from "node:crypto";

// La «aplicación de autenticación» de estas pruebas (RFC 6238: HMAC-SHA1, 6 cifras, 30 s), a
// partir del secreto en base32 que enseña la página.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const PERIOD_MS = 30_000;

function decodeBase32(text: string): Buffer {
  let bits = "";
  for (const char of text.replace(/[\s=]/g, "").toUpperCase()) bits += ALPHABET.indexOf(char).toString(2).padStart(5, "0");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

function codeAt(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", key).update(counter).digest();
  const value = digest.readUInt32BE((digest[digest.length - 1] as number) & 15) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

/**
 * Devuelve códigos sin repetir nunca intervalo, porque el servidor no acepta uno ya usado: si
 * el actual se ha gastado, da el siguiente, que el servidor admite por adelantado, y si ese
 * también, espera a que entre en el margen.
 */
export function createAuthenticator(secret: string): { next(): Promise<string> } {
  const key = decodeBase32(secret);
  let used = 0;
  return {
    async next() {
      const step = Math.max(used + 1, Math.floor(Date.now() / PERIOD_MS));
      const opensAt = (step - 1) * PERIOD_MS;
      if (opensAt > Date.now()) await new Promise((resolve) => setTimeout(resolve, opensAt - Date.now() + 250));
      used = step;
      return codeAt(key, step);
    },
  };
}
