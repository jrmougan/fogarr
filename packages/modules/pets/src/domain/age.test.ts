import { describe, expect, it } from "vitest";
import { ageInMonths, ageParts } from "./age";

describe("ageInMonths", () => {
  it("cuenta meses completos", () => {
    expect(ageInMonths("2026-01-15", "2026-12-08")).toBe(10);
    expect(ageInMonths("2026-01-08", "2026-12-08")).toBe(11);
    expect(ageInMonths("2026-12-08", "2026-12-08")).toBe(0);
  });

  it("desglosa en años y meses", () => {
    expect(ageParts("2023-10-01", "2026-12-08")).toEqual({ years: 3, months: 2 });
  });

  it("rechaza nacimientos futuros", () => {
    expect(() => ageInMonths("2027-01-01", "2026-12-08")).toThrow(RangeError);
  });
});
