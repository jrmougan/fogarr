import { describe, expect, it } from "vitest";
import { normalizePlate } from "./plate";

describe("normalizePlate", () => {
  it("pasa a mayúsculas y quita espacios y guiones", () => {
    expect(normalizePlate("1234 bcd")).toBe("1234BCD");
    expect(normalizePlate(" po-1234-ab ")).toBe("PO1234AB");
  });

  it("devuelve null si no hay matrícula", () => {
    expect(normalizePlate("")).toBeNull();
    expect(normalizePlate(" - ")).toBeNull();
    expect(normalizePlate(null)).toBeNull();
  });
});
