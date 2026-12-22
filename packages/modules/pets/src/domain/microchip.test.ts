import { describe, expect, it } from "vitest";
import { isValidMicrochip, normalizeMicrochip } from "./microchip";

describe("microchip", () => {
  it("RF-MAS-04: se guarda sin espacios ni guiones y en mayúsculas", () => {
    expect(normalizeMicrochip(" 941 000-012 345 678 ")).toBe("941000012345678");
    expect(normalizeMicrochip("ab 12-cd 345")).toBe("AB12CD345");
    expect(normalizeMicrochip("  - ")).toBeNull();
  });

  it("RF-MAS-04: solo dígitos y letras, de 9 a 20", () => {
    expect(isValidMicrochip("123456789")).toBe(true);
    expect(isValidMicrochip("A".repeat(20))).toBe(true);
    for (const value of ["12345678", "A".repeat(21), "94100001234567Ñ", "941000.12345", ""]) expect(isValidMicrochip(value), value).toBe(false);
  });
});
