// Conversión de valores del origen (apartado 3.4). Funciones puras: ningún importe ni
// cantidad pasa por `float`.
import { toPlainDate, type PlainDate } from "@fogarr/core/lib/dates";

/**
 * Importe del origen → céntimos enteros. Acepta un entero de JavaScript o su texto (también
 * con ceros decimales: «1050.00»). Cualquier otra cosa —fracción de céntimo, texto, `null`—
 * devuelve `NaN`, que el control previo convierte en el bloqueante `B-AMOUNT-FORMAT`: un
 * importe con decimales no se redondea nunca en silencio.
 */
export function parseCents(value: unknown): number {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : Number.NaN;
  if (typeof value === "bigint") return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : Number.NaN;
  if (typeof value !== "string") return Number.NaN;
  const match = /^\s*(-?)(\d+)(?:\.(0*))?\s*$/.exec(value);
  if (!match) return Number.NaN;
  const parsed = Number(`${match[1]}${match[2]}`);
  return Number.isSafeInteger(parsed) ? (parsed === 0 ? 0 : parsed) : Number.NaN;
}

/** Entero cualquiera del origen (posiciones, `sortOrder`). `null` si no lo es. */
export function parseInteger(value: unknown): number | null {
  const parsed = parseCents(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Número decimal escrito como texto (también en notación científica, «1e-7», que es como
 * MySQL convierte un `DOUBLE` pequeño en texto) → texto con exactamente 3 decimales,
 * redondeando la mitad hacia arriba (en valor absoluto). Todo con enteros grandes.
 * `null` si el texto no es un número.
 */
export function decimalToScale3(value: unknown): string | null {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : null;
  if (text === null) return null;
  const match = /^([+-])?(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return null;
  const [, sign, intPart = "", fracPart = "", exponentText] = match;
  if (intPart === "" && fracPart === "") return null;
  const digits = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, "") || "0";
  // valor = digits × 10^(exponente − decimales escritos)
  const exponent = Number(exponentText ?? 0) - fracPart.length;
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 400) return null;
  // Queremos valor × 1000, redondeado.
  const shift = exponent + 3;
  let scaled: bigint;
  if (shift >= 0) {
    scaled = BigInt(digits) * 10n ** BigInt(shift);
  } else {
    const divisor = 10n ** BigInt(-shift);
    const whole = BigInt(digits) / divisor;
    const rest = BigInt(digits) % divisor;
    scaled = rest * 2n >= divisor ? whole + 1n : whole;
  }
  const negative = sign === "-" && scaled !== 0n;
  const abs = scaled.toString().padStart(4, "0");
  return `${negative ? "-" : ""}${abs.slice(0, -3)}.${abs.slice(-3)}`;
}

/** ¿Es positivo un texto con 3 decimales («0.000» no lo es)? */
export function isPositiveScale3(value: string): boolean {
  return !value.startsWith("-") && /[1-9]/.test(value);
}

/**
 * `DATETIME(3)` de MySQL leído como texto («2026-03-04 10:20:30.123», sin zona y escrito por
 * Prisma en UTC) → instante. Lanza si no tiene esa forma: es un dato que nadie espera.
 */
export function parseInstant(value: unknown): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError("instante no válido en el origen");
    return value;
  }
  if (typeof value !== "string") throw new RangeError("instante no válido en el origen");
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z?$/.exec(value.trim());
  if (!match) throw new RangeError("instante no válido en el origen");
  const [, y, mo, d, h, mi, s, fraction = ""] = match;
  const ms = Number(fraction.padEnd(3, "0").slice(0, 3));
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms));
  if (Number.isNaN(date.getTime())) throw new RangeError("instante no válido en el origen");
  return date;
}

export function parseInstantOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : parseInstant(value);
}

/** Instante UTC → fecha civil en la zona indicada (`--timezone`, apartado 3.4). */
export function civilDate(instant: Date, timeZone: string): PlainDate {
  return toPlainDate(instant, timeZone);
}

/** Booleano de MySQL (`TINYINT(1)`): 0/1, «0»/«1» o booleano. */
export function parseBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === 1n;
}

/** Quita los bytes NUL (PostgreSQL no los admite en `TEXT`): aviso `A-NUL`. */
export function stripNul(value: string): { value: string; changed: boolean } {
  if (!value.includes("\u0000")) return { value, changed: false };
  return { value: value.replaceAll("\u0000", ""), changed: true };
}

/** Recorta a `max` caracteres (puntos de código), sin añadir nada: aviso `A-TRUNCATED`. */
export function cutChars(value: string, max: number): { value: string; cut: boolean } {
  const chars = Array.from(value);
  if (chars.length <= max) return { value, cut: false };
  return { value: chars.slice(0, max).join(""), cut: true };
}
