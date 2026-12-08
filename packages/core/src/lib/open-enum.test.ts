import { describe, expect, it } from "vitest";
import { isKnownValue, openEnum } from "./open-enum";

describe("openEnum", () => {
  const strategy = openEnum(["EQUAL", "CUSTOM"]);

  it("acepta valores conocidos y desconocidos (servidor más nuevo que el cliente)", () => {
    expect(strategy.parse("EQUAL")).toBe("EQUAL");
    expect(strategy.parse("BY_INCOME")).toBe("BY_INCOME");
    expect(() => strategy.parse(3)).toThrow();
  });

  it("permite distinguir el caso desconocido", () => {
    expect(isKnownValue(["EQUAL", "CUSTOM"], "EQUAL")).toBe(true);
    expect(isKnownValue(["EQUAL", "CUSTOM"], "BY_INCOME")).toBe(false);
  });
});
