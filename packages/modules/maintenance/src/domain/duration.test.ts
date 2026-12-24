import { describe, expect, it } from "vitest";
import { formatDuration } from "./duration";

const plain = (text: string) => text.replace(/\s/gu, " ");

describe("RF-MAN-27 (b): duración legible", () => {
  it("solo minutos por debajo de una hora, y horas con los minutos que sobren", () => {
    const cases: Array<[number, string]> = [[1, "1 min"], [45, "45 min"], [59, "59 min"], [60, "1 h"], [90, "1 h 30 min"], [121, "2 h 1 min"], [600, "10 h"]];
    for (const [minutes, text] of cases) expect(plain(formatDuration(minutes, "es")), String(minutes)).toBe(text);
  });

  it("escribe las unidades en el idioma pedido", () => {
    expect(plain(formatDuration(90, "en"))).toBe("1 hr 30 min");
  });
});
