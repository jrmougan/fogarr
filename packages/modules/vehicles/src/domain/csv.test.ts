import { describe, expect, it } from "vitest";
import { csvLine, decimalToCsv } from "./csv";

describe("CSV", () => {
  it("RF-VEH-43 a: punto y coma, coma decimal y comillas donde hacen falta", () => {
    expect(csvLine(["2026-05-01", "Aceite; filtro", 'Taller "Pepe"', decimalToCsv(12_345, 2), null])).toBe('2026-05-01;"Aceite; filtro";"Taller ""Pepe""";123,45;\r\n');
    expect([5, 0, -1_230].map((value) => decimalToCsv(value, 3))).toEqual([{ number: "0,005" }, { number: "0,000" }, { number: "-1,230" }]);
    expect(decimalToCsv(120_000, 0)).toEqual({ number: "120000" });
  });

  it("RF-VEH-43: un texto que parece una fórmula no se ejecuta; un número negativo sigue siendo un número", () => {
    expect(csvLine(["=1+1", "@x", decimalToCsv(-100, 2)])).toBe("'=1+1;'@x;-1,00\r\n");
  });
});
