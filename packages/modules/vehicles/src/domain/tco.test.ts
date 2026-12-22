import { describe, expect, it } from "vitest";
import { computeTco, monthsOwned } from "./tco";

const base = { purchasePriceCents: 2_000_000, salePriceCents: null, estimatedValueCents: 1_400_000, usageCents: 350_001, purchaseDate: "2024-01-15", until: "2026-01-14", distanceKm: 30_000 } as const;

describe("coste total de propiedad", () => {
  it("RF-VEH-40: depreciación más costes de uso, por kilómetro y por mes completo", () => {
    expect(computeTco(base)).toEqual({ depreciationCents: 600_000, depreciationBasis: "ESTIMATE", totalCents: 950_001, months: 23, costCentsPerMonth: 41_304, costMillisPerKm: 317 });
  });

  it("RF-VEH-40: vendido manda el precio de venta; si ha ganado valor, la depreciación resta", () => {
    expect(computeTco({ ...base, salePriceCents: 2_100_000 })).toMatchObject({ depreciationCents: -100_000, depreciationBasis: "SALE", totalCents: 250_001 });
    expect(computeTco({ ...base, salePriceCents: 0 })).toMatchObject({ depreciationCents: 2_000_000, depreciationBasis: "SALE" });
  });

  it("RF-VEH-40 a y b: sin compra o sin valor, solo costes de uso; sin kilómetros no hay coste por kilómetro", () => {
    expect(computeTco({ ...base, purchasePriceCents: null })).toMatchObject({ depreciationCents: null, depreciationBasis: null, totalCents: 350_001 });
    expect(computeTco({ ...base, estimatedValueCents: null })).toMatchObject({ depreciationCents: null, totalCents: 350_001 });
    expect([null, 0, -5].map((distanceKm) => computeTco({ ...base, distanceKm }).costMillisPerKm)).toEqual([null, null, null]);
    expect(computeTco({ ...base, purchaseDate: null })).toMatchObject({ months: null, costCentsPerMonth: null });
  });

  it("RF-VEH-40: meses completos, como mínimo uno, también a fin de mes", () => {
    expect([monthsOwned("2026-01-10", "2026-01-20"), monthsOwned("2026-01-31", "2026-02-28"), monthsOwned("2026-01-31", "2026-03-30"), monthsOwned("2025-12-15", "2026-12-15")]).toEqual([1, 1, 1, 12]);
  });
});
