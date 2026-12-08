/**
 * Importes: siempre enteros en la unidad menor de la moneda (céntimos).
 * La conversión solo ocurre en los bordes (04-convenciones.md, apartado 7).
 * v1 admite solo monedas de dos decimales.
 */

const AMOUNT_PATTERN = /^([+-])?(\d+)(?:[.,](\d{1,2}))?$/;

/**
 * Convierte un texto o número con decimales a céntimos. Acepta coma o punto.
 * Lanza si hay más de 2 decimales o si no es un importe.
 */
export function toCents(value: string | number): number {
  const text = typeof value === "number" ? numberToText(value) : value.trim();
  const match = AMOUNT_PATTERN.exec(text);
  if (!match) throw new RangeError(`Importe no válido: "${text}"`);
  const [, sign, whole = "0", fraction = ""] = match;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new RangeError(`Importe fuera de rango: "${text}"`);
  return sign === "-" ? -cents : cents;
}

function numberToText(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError(`Importe no válido: ${value}`);
  // Evita el ruido de coma flotante (0.1 + 0.2) sin aceptar más de 2 decimales reales.
  const rounded = Math.round(value * 100) / 100;
  if (Math.abs(rounded - value) > 1e-9) {
    throw new RangeError(`Importe con más de 2 decimales: ${value}`);
  }
  return rounded.toFixed(2);
}

/** Céntimos → unidades con decimales. Solo para formularios; nunca para calcular. */
export function fromCents(cents: number): number {
  assertCents(cents);
  return cents / 100;
}

/** Formatea con `Intl` en el idioma del usuario: `formatMoney(1234, "EUR", "es")` → "12,34 €". */
export function formatMoney(cents: number, currency: string, locale: string): string {
  assertCents(cents);
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
}

/**
 * Reparte `totalCents` según `weights` sin perder céntimos (método del mayor resto).
 * Los céntimos sobrantes se asignan de forma determinista: mayor resto primero y,
 * a igualdad, por posición ascendente. Quien llama ordena los participantes
 * (por `memberId` ascendente salvo que la especificación de Gastos fije otra regla).
 *
 * `allocate(1000, [1, 1, 1])` → `[334, 333, 333]`
 */
export function allocate(totalCents: number, weights: readonly number[]): number[] {
  assertCents(totalCents);
  if (weights.length === 0) throw new RangeError("allocate: hace falta al menos un peso");
  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) {
    throw new RangeError("allocate: los pesos deben ser enteros >= 0");
  }
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight === 0) throw new RangeError("allocate: la suma de pesos no puede ser 0");

  const sign = totalCents < 0 ? -1 : 1;
  const total = BigInt(Math.abs(totalCents));
  const divisor = BigInt(totalWeight);

  const shares = weights.map((weight, index) => {
    const numerator = total * BigInt(weight);
    return { index, base: numerator / divisor, remainder: numerator % divisor };
  });
  let leftover = total - shares.reduce((sum, share) => sum + share.base, 0n);

  const byRemainder = [...shares].sort((a, b) =>
    a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
  );
  for (const share of byRemainder) {
    if (leftover === 0n) break;
    share.base += 1n;
    leftover -= 1n;
  }
  return shares.map((share) => {
    const cents = sign * Number(share.base);
    return cents === 0 ? 0 : cents;
  });
}

/** Suma de importes en céntimos, comprobando que todos son enteros. */
export function sumCents(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    assertCents(value);
    total += value;
  }
  return total;
}

function assertCents(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Se esperaba un entero en céntimos y llegó: ${value}`);
  }
}
