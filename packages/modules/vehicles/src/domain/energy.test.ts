import { describe, expect, it } from "vitest";
import { amountsMatch, completeAmounts, energiesFor, energyUnit } from "./energy";

describe("repostaje", () => {
  it("RF-VEH-08 a: con dos de los tres valores calcula el tercero, en enteros", () => {
    expect(completeAmounts({ quantityMilli: 40_000, unitPriceMillis: 1459, amountCents: null }).amountCents).toBe(5836);
    expect(completeAmounts({ quantityMilli: 40_000, unitPriceMillis: null, amountCents: 5836 }).unitPriceMillis).toBe(1459);
    expect(completeAmounts({ quantityMilli: null, unitPriceMillis: 1459, amountCents: 5836 }).quantityMilli).toBe(40_000);
    expect(completeAmounts({ quantityMilli: null, unitPriceMillis: 0, amountCents: 0 }).quantityMilli).toBeNull();
  });

  it("RF-VEH-08 a: cuadra con 2 céntimos o un 1 % de diferencia; con más, no", () => {
    const fill = (amountCents: number) => amountsMatch({ quantityMilli: 40_000, unitPriceMillis: 1500, amountCents });
    expect([6000, 6060, 5941, 6061, 5940].map(fill)).toEqual([true, true, true, false, false]);
    const small = (amountCents: number) => amountsMatch({ quantityMilli: 1000, unitPriceMillis: 100, amountCents });
    expect([10, 12, 8, 13].map(small)).toEqual([true, true, true, false]);
  });

  it("RF-VEH-08 b: solo las energías del combustible, la principal primero; uno desconocido las ofrece todas", () => {
    expect(energiesFor("PLUGIN_HYBRID_DIESEL")).toEqual(["DIESEL", "ELECTRICITY"]);
    expect(energiesFor("NONE")).toEqual([]);
    expect(energiesFor("AMMONIA")).toHaveLength(6);
    expect([energyUnit("DIESEL"), energyUnit("CNG"), energyUnit("ELECTRICITY"), energyUnit("AMMONIA")]).toEqual(["L", "kg", "kWh", null]);
  });
});
