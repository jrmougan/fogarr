import { describe, expect, it } from "vitest";
import { averageConsumption, averageCostPer100Km, combinedCostPer100Km, consumptionSegments, segmentConsumption, type ConsumptionRefuel } from "./consumption";
import { odometerScale } from "./odometer-rules";

const flat = odometerScale([]);
let counter = 0;
const refuel = (date: string, odometerKm: number | null, litres: number, options: Partial<ConsumptionRefuel> = {}): ConsumptionRefuel => ({
  id: `r${String((counter += 1)).padStart(3, "0")}`,
  date,
  odometerKm,
  quantityMilli: Math.round(litres * 1000),
  amountCents: null,
  isFullTank: true,
  missedPrevious: false,
  ...options,
});
const segments = (...refuels: ConsumptionRefuel[]) => consumptionSegments(refuels, flat);

describe("consumo de lleno a lleno", () => {
  it("RF-VEH-10 a: llenos en 10.000 km (40 L) y 10.600 km (38,4 L) dan 6,40 L/100 km", () => {
    const [segment, ...rest] = segments(refuel("2026-01-01", 10_000, 40), refuel("2026-01-15", 10_600, 38.4));
    expect(rest).toEqual([]);
    expect(segment && segmentConsumption(segment)).toBe(6400);
  });

  it("RF-VEH-10 b: los parciales suman su cantidad al tramo que los contiene, lleven kilómetros o no", () => {
    const [segment] = segments(refuel("2026-01-01", 10_000, 40), refuel("2026-01-05", 10_200, 10, { isFullTank: false }), refuel("2026-01-07", null, 5, { isFullTank: false }), refuel("2026-01-15", 10_800, 33));
    expect(segment).toMatchObject({ distanceKm: 800, quantityMilli: 48_000 });
  });

  it("RF-VEH-08 c: un lleno sin kilómetros no cierra tramo, pero su cantidad cuenta", () => {
    expect(segments(refuel("2026-01-01", 1000, 40), refuel("2026-01-05", null, 20), refuel("2026-01-10", 2000, 30))).toMatchObject([{ distanceKm: 1000, quantityMilli: 50_000 }]);
  });

  it("RF-VEH-10 c: «me faltó apuntar el anterior» invalida el tramo que cierra y abre el siguiente; en un parcial, invalida el que lo contiene", () => {
    const full = segments(refuel("2026-01-01", 1000, 40), refuel("2026-01-10", 2000, 30, { missedPrevious: true }), refuel("2026-01-20", 2500, 25));
    expect(full).toMatchObject([{ distanceKm: 500, quantityMilli: 25_000 }]);
    const partial = segments(refuel("2026-01-01", 1000, 40), refuel("2026-01-10", 1500, 30, { missedPrevious: true, isFullTank: false }), refuel("2026-01-20", 2000, 25), refuel("2026-01-30", 2400, 20));
    expect(partial).toMatchObject([{ distanceKm: 400, quantityMilli: 20_000 }]);
  });

  it("RF-VEH-10 d: la media es suma de cantidades entre suma de distancias, no media de medias", () => {
    const found = segments(refuel("2026-01-01", 0, 40), refuel("2026-01-10", 100, 10), refuel("2026-01-20", 1100, 50));
    expect(found.map(segmentConsumption)).toEqual([10_000, 5000]);
    expect(averageConsumption(found)).toBe(5455);
    expect(averageConsumption([])).toBeNull();
  });

  it("RF-VEH-10 e: el orden de apuntarlos no importa, y uno tardío parte el tramo en dos", () => {
    const [a, b, c] = [refuel("2026-01-01", 1000, 40), refuel("2026-01-10", 1500, 30), refuel("2026-01-20", 2000, 25)];
    expect(segments(c, a)).toMatchObject([{ distanceKm: 1000 }]);
    expect(segments(c, a, b).map((segment) => segment.distanceKm)).toEqual([500, 500]);
    expect(segments(c, b, a)).toEqual(segments(a, b, c));
  });

  it("RF-VEH-10 (mismo día): dos repostajes del mismo día se ordenan por kilómetros, y uno sin ellos va al final", () => {
    expect(segments(refuel("2026-01-10", 1500, 30), refuel("2026-01-10", 1000, 40))).toMatchObject([{ distanceKm: 500, quantityMilli: 30_000 }]);
    expect(segments(refuel("2026-01-10", null, 7, { isFullTank: false }), refuel("2026-01-10", 1000, 40), refuel("2026-01-20", 1500, 30))).toMatchObject([{ quantityMilli: 37_000 }]);
  });

  it("RF-VEH-10 (distancia cero): dos llenos en el mismo kilómetro no dan un tramo ni una división por cero", () => {
    expect(segments(refuel("2026-01-01", 1000, 40), refuel("2026-01-02", 1000, 3), refuel("2026-01-10", 1500, 30))).toMatchObject([{ distanceKm: 500, quantityMilli: 30_000 }]);
  });

  it("RF-VEH-50 (consumo): un cambio de cuentakilómetros entre dos llenos no rompe el tramo", () => {
    const scale = odometerScale([{ id: "x", date: "2026-01-05", km: 0, previousFinalKm: 100_300 }]);
    expect(consumptionSegments([refuel("2026-01-01", 100_000, 40), refuel("2026-01-10", 300, 36)], scale)).toMatchObject([{ distanceKm: 600, quantityMilli: 36_000 }]);
  });

  it("RF-VEH-11 (coste por km): un importe que falta deja sin coste SU tramo; con dos energías se suman, y si a una le falta no hay cifra", () => {
    const fuel = segments(refuel("2026-01-01", 0, 40, { amountCents: 6000 }), refuel("2026-01-10", 1000, 50, { amountCents: 7500 }), refuel("2026-01-20", 2000, 50));
    expect(fuel.map((segment) => segment.amountCents)).toEqual([7500, null]);
    expect(averageCostPer100Km(fuel)).toBe(750);
    const power = segments(refuel("2026-01-01", 0, 10, { amountCents: 100 }), refuel("2026-01-10", 1000, 50, { amountCents: 500 }));
    expect(combinedCostPer100Km([fuel, power])).toBe(800);
    expect(combinedCostPer100Km([fuel, []])).toBeNull();
  });
});
