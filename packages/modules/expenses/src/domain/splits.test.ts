import { describe, expect, it } from "vitest";
import { splitEqually } from "./splits";

describe("splitEqually", () => {
  it("reparte a partes iguales entre dos", () => {
    expect(splitEqually(1000, ["a", "b"])).toEqual([
      { memberId: "a", amountCents: 500 },
      { memberId: "b", amountCents: 500 },
    ]);
  });

  it("da el céntimo sobrante a los primeros en orden canónico", () => {
    expect(splitEqually(1000, ["a", "b", "c"]).map((part) => part.amountCents)).toEqual([334, 333, 333]);
    expect(splitEqually(1001, ["a", "b"]).map((part) => part.amountCents)).toEqual([501, 500]);
  });

  it("invariante: la suma de partes es exactamente el importe con 3, 4 y 5 miembros", () => {
    for (const members of [3, 4, 5]) {
      const ids = Array.from({ length: members }, (_, index) => `m${index}`);
      for (let amount = 1; amount <= 400; amount += 1) {
        const total = splitEqually(amount, ids).reduce((sum, part) => sum + part.amountCents, 0);
        expect(total).toBe(amount);
      }
    }
  });

  it("rechaza entradas no válidas", () => {
    expect(() => splitEqually(0, ["a"])).toThrow(RangeError);
    expect(() => splitEqually(100, [])).toThrow(RangeError);
    expect(() => splitEqually(100, ["a", "a"])).toThrow(RangeError);
  });
});
