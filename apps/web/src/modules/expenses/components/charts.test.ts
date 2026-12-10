import { describe, expect, it } from "vitest";
import { barPath, niceMax, scaleY } from "./charts";

describe("gráficos de la analítica", () => {
  it("RF-GAS-55 (web): el tope del eje es 1, 2 o 5 por una potencia de diez, nunca menor que el dato ni cero", () => {
    expect([0, -5, Number.NaN, 1, 100, 101, 250, 501, 84_333, 1_000_000].map(niceMax)).toEqual([100, 100, 100, 1, 100, 200, 500, 1000, 100_000, 1_000_000]);
  });

  it("RF-GAS-55 (web): la escala es lineal, con el cero en la base, y una barra sin valor no dibuja altura", () => {
    expect(scaleY(0, 0, 100)).toBe(176);
    expect(scaleY(100, 0, 100)).toBe(12);
    expect(scaleY(50, 0, 100)).toBe(94);
    expect(scaleY(0, -100, 100)).toBe(94);
    expect(scaleY(5, 0, 0)).toBe(176);
    expect(barPath(10, 176, 8, 0)).toBe("M10,176V176Q10,176 10,176H18Q18,176 18,176V176Z");
    expect(barPath(10, 176, 8, 100)).toBe("M10,176V79Q10,76 13,76H15Q18,76 18,79V176Z");
    expect(barPath(10, 176, 8, -3)).toBe(barPath(10, 176, 8, 0));
  });
});
