import { describe, expect, it } from "vitest";
import { formatWeight, parseWeight, weightText } from "./number-text";

describe("pesos de los formularios", () => {
  it("RF-MAS-06 (lo tecleado): coma o punto, en kg o en lb, siempre a gramos", () => {
    expect(parseWeight("7,25", "kg")).toBe(7_250);
    expect(parseWeight(" 7.25 ", "kg")).toBe(7_250);
    expect(parseWeight("0,035", "kg")).toBe(35);
    expect(parseWeight("10", "lb")).toBe(4_536);
    for (const text of ["", "0", "-1", "1,2345", "1.000,5", "siete", "9999999"]) expect(parseWeight(text, "kg")).toBeNull();
  });

  it("el campo se rellena sin ceros sobrantes y vuelve a dar los mismos gramos", () => {
    expect(weightText(7_250, "kg", ",")).toBe("7,25");
    expect(weightText(10_000, "kg", ",")).toBe("10");
    expect(weightText(null, "kg", ",")).toBe("");
    for (const grams of [35, 4_536, 7_250, 31_400]) expect(parseWeight(weightText(grams, "lb", ","), "lb")).toBe(grams);
  });

  it("se enseña en la unidad del hogar y con signo en una variación", () => {
    expect(formatWeight(7_250, "kg", "es")).toBe("7,25 kg");
    expect(formatWeight(300, "kg", "es", { signed: true })).toBe("+0,3 kg");
    expect(formatWeight(4_536, "lb", "es")).toBe("10 lb");
  });
});
