import { describe, expect, it } from "vitest";
import { textMatches, toSearchQuery } from "./index";

describe("RF-NUC-120: comparación de textos", () => {
  it("RF-NUC-120: quita tildes y mayúsculas, parte en palabras sin repetir y no pasa de ocho", () => {
    expect(toSearchQuery("  PÓLIZA  del Coche póliza ")).toEqual({ text: "poliza del coche poliza", words: ["poliza", "del", "coche"] });
    expect(toSearchQuery("a b c d e f g h i j").words).toHaveLength(8);
    expect(toSearchQuery(" ´ ").words).toEqual([]);
  });

  it("RF-NUC-120: todas las palabras, en cualquier orden; sin palabras, nada", () => {
    expect(textMatches("Seguro del coche – Póliza 2026", toSearchQuery("poliza coche"))).toBe(true);
    expect(textMatches("Seguro del coche", toSearchQuery("poliza coche"))).toBe(false);
    expect(textMatches("Lo que sea", toSearchQuery("  "))).toBe(false);
  });
});
