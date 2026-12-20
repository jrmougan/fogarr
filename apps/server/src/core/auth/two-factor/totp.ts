import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// TOTP (RFC 6238: HMAC-SHA1, 6 cifras, 30 s), igual que lo calcula el plugin de Better Auth.
// Hace falta aquí porque el plugin solo dice si un código vale, no de QUÉ intervalo es, y sin
// saberlo no se puede rechazar uno ya usado.

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** Intervalos de margen a cada lado del actual: los mismos que admite el plugin. */
const TOTP_WINDOW = 1;
const SECRET_BYTES = 20;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * Secreto nuevo: 160 bits aleatorios escritos en base64url (27 caracteres). El plugin usa como
 * clave los bytes UTF-8 de ese TEXTO, no los 20 originales. Nunca contiene `:`, así que no puede
 * confundirse con su formato `base32:…`.
 */
export const generateTotpSecret = (): string => randomBytes(SECRET_BYTES).toString("base64url");

/** Base32 sin relleno (RFC 4648) de los bytes de la clave: lo que entiende la aplicación de autenticación. */
export function totpSecretBase32(secret: string): string {
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of Buffer.from(secret, "utf8")) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  return bits > 0 ? output + BASE32[(buffer << (5 - bits)) & 31] : output;
}

export function totpUri(secret: string, issuer: string, account: string): string {
  const params = new URLSearchParams({
    secret: totpSecretBase32(secret),
    issuer,
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?${params.toString()}`;
}

export const totpStepAt = (now: Date): number => Math.floor(now.getTime() / (TOTP_PERIOD_SECONDS * 1000));

export function totpCodeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", Buffer.from(secret, "utf8")).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, "0");
}

/** Sin espacios ni guiones: las aplicaciones enseñan «123 456». */
export const normalizeTotpCode = (code: string): string => code.replace(/[\s-]/g, "");

/**
 * Intervalo al que corresponde el código, o `null` si a ninguno de los admitidos. Si por
 * casualidad valiera para dos, devuelve el MAYOR: al gastarlo quedan gastados ambos.
 */
export function matchTotpStep(secret: string, code: string, now: Date): number | null {
  const normalized = normalizeTotpCode(code);
  if (!/^[0-9]{6}$/.test(normalized)) return null;
  const given = Buffer.from(normalized, "ascii");
  const current = totpStepAt(now);
  let matched: number | null = null;
  for (let step = current - TOTP_WINDOW; step <= current + TOTP_WINDOW; step += 1) {
    if (timingSafeEqual(given, Buffer.from(totpCodeAt(secret, step), "ascii"))) matched = step;
  }
  return matched;
}
