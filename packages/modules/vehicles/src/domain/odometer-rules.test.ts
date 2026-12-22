import { describe, expect, it } from "vitest";
import { assumedKm, currentOdometer, estimateUsage, findOdometerConflict, isOdometerJump, odometerAt, odometerScale, type OdometerPoint } from "./odometer-rules";

const point = (id: string, date: string, km: number, previousFinalKm: number | null = null): OdometerPoint => ({ id, date, km, previousFinalKm });

describe("lecturas", () => {
  const points = [point("a", "2026-01-01", 1000), point("b", "2026-02-01", 2000), point("c", "2026-03-01", 3000)];

  it("RF-VEH-07 a: una lectura que cabe entre dos se acepta; si no, dice con cuál choca, la más cercana", () => {
    expect(findOdometerConflict([...points, point("x", "2026-02-15", 2500)], "x")).toBeNull();
    expect(findOdometerConflict([...points, point("x", "2026-02-15", 1500)], "x")).toMatchObject({ earlier: { id: "b" }, later: { id: "x" } });
    expect(findOdometerConflict([...points, point("x", "2026-01-15", 9000)], "x")).toMatchObject({ earlier: { id: "x" }, later: { id: "b" } });
  });

  it("RF-VEH-07 a (mismo día): dos lecturas del mismo día no chocan entre sí, sean cuales sean", () => {
    expect(findOdometerConflict([...points, point("x", "2026-02-01", 1800)], "x")).toBeNull();
    expect(findOdometerConflict([...points, point("x", "2026-02-01", 1800)])).toBeNull();
  });

  it("RF-VEH-07 c: más de 2.000 km por día desde la anterior es un salto; justo 2.000, no", () => {
    expect(isOdometerJump([...points, point("x", "2026-03-02", 5000)], "x")).toBe(false);
    expect(isOdometerJump([...points, point("x", "2026-03-02", 5001)], "x")).toBe(true);
    expect(isOdometerJump([point("x", "2026-03-02", 250_000)], "x")).toBe(false);
  });

  it("RF-VEH-07 d: la actual es la de fecha más reciente, aunque se apuntara antes", () => {
    expect(currentOdometer([points[2]!, points[0]!, points[1]!])?.id).toBe("c");
    expect(currentOdometer([])).toBeNull();
    expect(odometerAt(points, "2026-02-10")?.id).toBe("b");
  });
});

describe("cambio de cuentakilómetros", () => {
  // Marcaba 100.300 y el nuevo empezó en 0.
  const points = [point("a", "2026-01-01", 100_000), point("x", "2026-02-01", 0, 100_300), point("b", "2026-03-01", 700)];

  it("RF-VEH-50: los kilómetros acumulados siguen, y lo que marcará el actual se deshace igual", () => {
    const scale = odometerScale(points);
    expect(scale.toTotal(100_000, "2026-01-01")).toBe(100_000);
    expect(scale.toTotal(700, "2026-03-01")).toBe(101_000);
    expect(scale.toCurrentShown(115_300)).toBe(15_000);
    expect(findOdometerConflict(points)).toBeNull();
    expect(currentOdometer(points)?.km).toBe(700);
  });

  it("RF-VEH-50: el día del cambio, una lectura es del cuentakilómetros del que quede más cerca", () => {
    const scale = odometerScale(points);
    expect(scale.toTotal(100_250, "2026-02-01")).toBe(100_250);
    expect(scale.toTotal(20, "2026-02-01")).toBe(100_320);
  });

  it("RF-VEH-50: dos cambios se acumulan", () => {
    const twice = odometerScale([...points, point("y", "2026-04-01", 50_000, 1000)]);
    expect(twice.toTotal(50_100, "2026-05-01")).toBe(101_400);
    expect(twice.toCurrentShown(101_400)).toBe(50_100);
  });

  it("RF-VEH-50: el día del cambio queda el cuentakilómetros nuevo, también con otra lectura igual que el viejo", () => {
    const change = point("x", "2026-03-01", 0, 80_000);
    const repair = point("r", "2026-03-01", 80_000);
    for (const day of [[change, repair], [repair, change]]) {
      expect(currentOdometer(day)?.id).toBe("x");
      expect(assumedKm(day, "2026-04-01")).toBe(0);
    }
  });

  it("RF-VEH-50: unos kilómetros que quedaron en el cuentakilómetros viejo no los enseña el nuevo", () => {
    const scale = odometerScale([point("x", "2026-03-01", 0, 80_000)]);
    expect(scale.toCurrentShown(75_000)).toBeNull();
    expect(scale.toCurrentShown(80_000)).toBe(0);
  });

  it("RF-VEH-50: sin el cambio, las lecturas siguientes ya no encajan", () => {
    expect(findOdometerConflict([points[0]!, points[2]!])).not.toBeNull();
  });
});

describe("estimación de uso", () => {
  it("RF-VEH-07b a: con dos lecturas separadas 14 días, kilómetros entre días; con 13, no basta", () => {
    expect(estimateUsage([point("a", "2026-01-01", 1000), point("b", "2026-01-15", 1700)], "2026-01-20", null)).toEqual({ km: 700, days: 14, source: "READINGS" });
    expect(estimateUsage([point("a", "2026-01-01", 1000), point("b", "2026-01-14", 1700)], "2026-01-20", null)).toBeNull();
  });

  it("RF-VEH-07b b: fuera de los últimos 365 días no cuentan; entonces vale lo declarado", () => {
    const old = [point("a", "2024-01-01", 0), point("b", "2025-01-19", 15_000), point("c", "2026-01-19", 30_000)];
    expect(estimateUsage(old, "2026-01-20", 12_000)).toEqual({ km: 12_000, days: 365, source: "DECLARED" });
    expect(estimateUsage(old, "2026-01-19", null)).toEqual({ km: 15_000, days: 365, source: "READINGS" });
  });

  it("RF-VEH-07b (cambio de cuentakilómetros): el uso no se vuelve negativo ni se dispara", () => {
    const points = [point("a", "2026-01-01", 100_000), point("x", "2026-01-10", 0, 100_300), point("b", "2026-01-31", 700)];
    expect(estimateUsage(points, "2026-02-01", null)).toMatchObject({ km: 1000, days: 30 });
  });
});
