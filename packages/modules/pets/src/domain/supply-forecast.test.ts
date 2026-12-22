import { describe, expect, it } from "vitest";
import { daysCovered, forecast as forecastRecorded, restockDay, runOutAfter, type PurchaseFact, type SupplyRule } from "./supply-forecast";

const estimated = (extra: Partial<SupplyRule> = {}): SupplyRule => ({ restockMode: "ESTIMATED", packageQuantity: 1_000, dailyConsumption: 300, restockIntervalDays: null, ...extra });
const fixed = (restockIntervalDays: number | null): SupplyRule => ({ restockMode: "FIXED_INTERVAL", packageQuantity: null, dailyConsumption: null, restockIntervalDays });
const manual = estimated({ restockMode: "MANUAL", restockIntervalDays: 10 });

/** Como si todas se hubieran apuntado con esa regla. */
const forecast = (rule: SupplyRule, purchases: readonly PurchaseFact[]) => forecastRecorded(rule.restockMode, purchases.map(({ purchasedOn, packages }) => ({ purchasedOn, coverageDays: daysCovered(rule, packages) })));

describe("cuándo se acaba un suministro", () => {
  it("RF-MAS-92 b: en `ESTIMATED` son los envases entre el consumo, redondeado hacia abajo", () => {
    expect(daysCovered(estimated(), 1)).toBe(3);
    // Se redondea el total, no cada envase.
    expect(daysCovered(estimated(), 3)).toBe(10);
    expect(daysCovered(estimated({ packageQuantity: 100 }), 1)).toBe(0);
    expect(runOutAfter(estimated(), null, { purchasedOn: "2026-02-27", packages: 1 })).toBe("2026-03-02");
  });

  it("RF-MAS-92 b y RNF-MAS-04: comprar antes de que se acabe suma lo que quedaba; después, no", () => {
    const first = { purchasedOn: "2026-01-01", packages: 3 };
    expect(forecast(estimated(), [first])).toEqual({ lastPurchasedOn: "2026-01-01", estimatedRunOutDate: "2026-01-11" });
    expect(forecast(estimated(), [first, { purchasedOn: "2026-01-05", packages: 1 }])).toEqual({ lastPurchasedOn: "2026-01-05", estimatedRunOutDate: "2026-01-14" });
    expect(forecast(estimated(), [first, { purchasedOn: "2026-02-01", packages: 1 }])).toEqual({ lastPurchasedOn: "2026-02-01", estimatedRunOutDate: "2026-02-04" });
  });

  it("RF-MAS-92 (historial): da igual en qué orden se apunten las compras", () => {
    const purchases = [
      { purchasedOn: "2026-01-01", packages: 3 },
      { purchasedOn: "2026-01-05", packages: 1 },
      { purchasedOn: "2026-03-01", packages: 2 },
    ];
    expect(forecast(estimated(), purchases.toReversed())).toEqual(forecast(estimated(), purchases));
  });

  it("RF-MAS-92 b: en `FIXED_INTERVAL` cuentan los días desde la última compra, sin importar los envases", () => {
    expect(forecast(fixed(30), [{ purchasedOn: "2026-01-01", packages: 5 }, { purchasedOn: "2026-01-10", packages: 1 }])).toEqual({ lastPurchasedOn: "2026-01-10", estimatedRunOutDate: "2026-02-09" });
  });

  it("RF-MAS-91 b y RNF-MAS-04: sin aviso en `MANUAL`, con consumo cero, sin datos o sin compras", () => {
    const purchase = { purchasedOn: "2026-01-01", packages: 1 } as const;
    for (const rule of [manual, estimated({ dailyConsumption: 0 }), estimated({ dailyConsumption: null }), estimated({ packageQuantity: null }), fixed(null)]) {
      expect(forecast(rule, [purchase])).toEqual({ lastPurchasedOn: "2026-01-01", estimatedRunOutDate: null });
    }
    expect(forecast(estimated(), [])).toEqual({ lastPurchasedOn: null, estimatedRunOutDate: null });
    // Más allá de cien años no es una previsión.
    expect(forecast(estimated({ packageQuantity: 100_000_000, dailyConsumption: 1 }), [purchase]).estimatedRunOutDate).toBeNull();
  });

  it("RF-MAS-92 b (cambio de regla): las compras antiguas valen lo que cubrían entonces", () => {
    const monthly = Array.from({ length: 6 }, (_, index) => ({ purchasedOn: `2026-0${index + 1}-01`, coverageDays: 30 }));
    expect(forecastRecorded("ESTIMATED", monthly).estimatedRunOutDate).toBe("2026-07-01");
    // La última, con sacos el doble de grandes: solo cambia ella.
    expect(forecastRecorded("ESTIMATED", [...monthly.slice(0, -1), { purchasedOn: "2026-06-01", coverageDays: 60 }]).estimatedRunOutDate).toBe("2026-07-31");
    expect(forecastRecorded("MANUAL", monthly).estimatedRunOutDate).toBeNull();
  });

  it("RF-MAS-92 c: el aviso va los días de antelación antes de acabarse", () => {
    expect(restockDay("2026-03-05", 7)).toBe("2026-02-26");
    expect(restockDay("2026-03-05", 0)).toBe("2026-03-05");
    expect(restockDay(null, 7)).toBeNull();
  });
});
