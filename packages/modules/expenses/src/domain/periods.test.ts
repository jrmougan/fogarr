import { describe, expect, it } from "vitest";
import type { PlainDate } from "@fogarr/core/lib/dates";
import { periodOf, periodRange } from "./periods";

const day = (value: string) => value as PlainDate;

describe("periodos rápidos del listado", () => {
  it("RF-GAS-07 (periodo): la semana móvil son los siete días que acaban hoy, también a caballo entre dos meses", () => {
    expect(periodRange("week", day("2026-12-10"))).toEqual({ from: "2026-12-04", to: "2026-12-10" });
    expect(periodRange("week", day("2027-01-03"))).toEqual({ from: "2026-12-28", to: "2027-01-03" });
  });

  it("RF-GAS-07 (periodo): el mes y el año son los naturales en curso, completos (febrero bisiesto incluido)", () => {
    expect(periodRange("month", day("2026-12-10"))).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodRange("month", day("2028-02-29"))).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(periodRange("month", day("2027-02-01"))).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(periodRange("year", day("2026-12-10"))).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("RF-GAS-07 (periodo): un rango se reconoce como periodo rápido solo si coincide exactamente", () => {
    const today = day("2026-12-10");
    expect(periodOf(periodRange("month", today), today)).toBe("month");
    expect(periodOf({ from: "2026-12-04", to: "2026-12-10" }, today)).toBe("week");
    expect(periodOf({ from: "2026-12-02", to: "2026-12-31" }, today)).toBeNull();
    expect(periodOf({ from: "2026-12-01" }, today)).toBeNull();
    expect(periodOf({}, today)).toBeNull();
  });
});
