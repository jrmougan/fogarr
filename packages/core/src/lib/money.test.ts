import { describe, expect, it } from "vitest";
import { allocate, formatMoney, fromCents, sumCents, toCents } from "./money";

describe("toCents", () => {
  it("acepta coma o punto", () => {
    expect(toCents("12,34")).toBe(1234);
    expect(toCents("12.34")).toBe(1234);
  });

  it("completa los decimales que faltan", () => {
    expect(toCents("12")).toBe(1200);
    expect(toCents("12,3")).toBe(1230);
    expect(toCents(" 0,05 ")).toBe(5);
  });

  it("acepta números y signo", () => {
    expect(toCents(12.34)).toBe(1234);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents("-3,50")).toBe(-350);
  });

  it("lanza con más de 2 decimales o texto que no es un importe", () => {
    expect(() => toCents("1,234")).toThrow(RangeError);
    expect(() => toCents(1.234)).toThrow(RangeError);
    expect(() => toCents("")).toThrow(RangeError);
    expect(() => toCents("doce")).toThrow(RangeError);
    expect(() => toCents("1.000,50")).toThrow(RangeError);
    expect(() => toCents(Number.NaN)).toThrow(RangeError);
  });
});

describe("fromCents", () => {
  it("convierte a unidades", () => {
    expect(fromCents(1234)).toBe(12.34);
    expect(fromCents(-5)).toBe(-0.05);
  });

  it("rechaza valores que no son céntimos enteros", () => {
    expect(() => fromCents(12.5)).toThrow(RangeError);
  });
});

describe("formatMoney", () => {
  it("formatea con el idioma del usuario", () => {
    // Intl usa espacios de no separación entre la cifra y el símbolo.
    expect(formatMoney(1234, "EUR", "es").replace(/\s/g, " ")).toBe("12,34 €");
    expect(formatMoney(1234, "EUR", "en")).toBe("€12.34");
  });
});

describe("allocate", () => {
  it("reparte sin perder céntimos (mayor resto)", () => {
    expect(allocate(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(1, [1, 1])).toEqual([1, 0]);
  });

  it("respeta los pesos", () => {
    expect(allocate(1000, [70, 30])).toEqual([700, 300]);
    expect(allocate(1001, [2, 1])).toEqual([667, 334]);
    expect(allocate(500, [1, 0, 1])).toEqual([250, 0, 250]);
  });

  it("asigna el céntimo sobrante al mayor resto y, a igualdad, por posición", () => {
    // 100 * 3/7 = 42,86 · 100 * 4/7 = 57,14 → el resto mayor es el del primero.
    expect(allocate(100, [3, 4])).toEqual([43, 57]);
    expect(allocate(2, [1, 1, 1])).toEqual([1, 1, 0]);
  });

  it("admite totales negativos (descuentos) de forma simétrica", () => {
    expect(allocate(-1000, [1, 1, 1])).toEqual([-334, -333, -333]);
    expect(allocate(0, [1, 1])).toEqual([0, 0]);
  });

  it("invariante: la suma de las partes es exactamente el importe (3, 4 y 5 miembros)", () => {
    // Generador determinista (LCG): sin aleatoriedad real para que el test sea reproducible.
    let seed = 20261208;
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % max;
    };
    for (let round = 0; round < 500; round += 1) {
      const members = 3 + (round % 3);
      const weights = Array.from({ length: members }, () => 1 + next(100));
      const total = next(1_000_000);
      const parts = allocate(total, weights);
      expect(parts).toHaveLength(members);
      expect(sumCents(parts)).toBe(total);
      expect(parts.every((part) => part >= 0)).toBe(true);
    }
  });

  it("rechaza entradas no válidas", () => {
    expect(() => allocate(100, [])).toThrow(RangeError);
    expect(() => allocate(100, [0, 0])).toThrow(RangeError);
    expect(() => allocate(100, [1, -1])).toThrow(RangeError);
    expect(() => allocate(100, [0.5, 0.5])).toThrow(RangeError);
    expect(() => allocate(10.5, [1])).toThrow(RangeError);
  });
});
