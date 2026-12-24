import { describe, expect, it } from "vitest";
import { analyticsRange, averageCents, balanceSeries, monthsBetween, percentChange, summarizeMonth, summarizeSpending, topProducts } from "./analytics";

describe("rango de la analítica (RF-GAS-55)", () => {
  it("RF-GAS-55: por defecto, los seis meses que acaban en el mes en curso", () => {
    expect(analyticsRange("2024-03")).toEqual({ from: "2023-10", to: "2024-03" });
    expect(monthsBetween("2023-10", "2024-03")).toEqual(["2023-10", "2023-11", "2023-12", "2024-01", "2024-02", "2024-03"]);
  });

  it("RF-GAS-55: con un solo extremo se deduce el otro", () => {
    expect(analyticsRange("2024-03", "2024-01")).toEqual({ from: "2024-01", to: "2024-03" });
    expect(analyticsRange("2024-03", undefined, "2023-12")).toEqual({ from: "2023-07", to: "2023-12" });
    expect(analyticsRange("2024-03", "2024-03", "2024-03")).toEqual({ from: "2024-03", to: "2024-03" });
  });

  it("RF-GAS-55: un rango al revés, mal escrito o de más de 24 meses no vale", () => {
    expect(analyticsRange("2024-03", "2024-03", "2024-01")).toBeNull();
    expect(analyticsRange("2024-03", "2024-13")).toBeNull();
    expect(analyticsRange("2024-03", "9999-11")).toBeNull();
    expect(analyticsRange("2024-03", undefined, "0001-01")).toBeNull();
    expect(analyticsRange("2024-03", "marzo")).toBeNull();
    expect(analyticsRange("2024-03", "2022-03", "2024-03")).toBeNull();
    expect(analyticsRange("2024-03", "2022-04", "2024-03")).toEqual({ from: "2022-04", to: "2024-03" });
  });

  it("RF-GAS-55: monthsBetween vacío si el final es anterior, y cruza el cambio de año", () => {
    expect(monthsBetween("2024-03", "2024-02")).toEqual([]);
    expect(monthsBetween("2023-12", "2024-01")).toEqual(["2023-12", "2024-01"]);
    expect(() => monthsBetween("2024-3", "2024-04")).toThrow(RangeError);
  });
});

describe("agregaciones de la analítica (RF-GAS-55)", () => {
  const totals = [
    { date: "2024-01-31", categoryId: "food", totalCents: 1000, count: 1 },
    { date: "2024-02-01", categoryId: "food", totalCents: 2000, count: 2 },
    { date: "2024-02-29", categoryId: "rent", totalCents: 50000, count: 1 },
    { date: "2024-03-01", categoryId: "food", totalCents: 333, count: 1 },
    { date: "2023-12-31", categoryId: "food", totalCents: 999999, count: 9 },
  ];
  const shares = [
    { date: "2024-02-01", categoryId: "food", shareCents: 700 },
    { date: "2024-02-29", categoryId: "rent", shareCents: 25000 },
    { date: "2023-12-31", categoryId: "food", shareCents: 5 },
  ];

  it("RF-GAS-55: gasto por mes (total y mi parte), con los meses vacíos a cero y lo de fuera del rango ignorado", () => {
    const summary = summarizeSpending(["2024-01", "2024-02", "2024-03", "2024-04"], totals, shares);
    expect(summary.months).toEqual([
      { month: "2024-01", totalCents: 1000, shareCents: 0, count: 1 },
      { month: "2024-02", totalCents: 52000, shareCents: 25700, count: 3 },
      { month: "2024-03", totalCents: 333, shareCents: 0, count: 1 },
      { month: "2024-04", totalCents: 0, shareCents: 0, count: 0 },
    ]);
    expect(summary).toMatchObject({ totalCents: 53333, shareCents: 25700, count: 5 });
  });

  it("RF-GAS-55 CA1: «mi parte» de un gasto sin parte mía es 0", () => {
    const summary = summarizeSpending(["2024-01"], totals, []);
    expect(summary.months[0]).toEqual({ month: "2024-01", totalCents: 1000, shareCents: 0, count: 1 });
    expect(summary.shareCents).toBe(0);
  });

  it("RF-GAS-55: desglose por categoría, de mayor a menor, que suma lo mismo que los meses", () => {
    const summary = summarizeSpending(["2024-01", "2024-02", "2024-03"], totals, shares);
    expect(summary.categories).toEqual([
      { categoryId: "rent", totalCents: 50000, shareCents: 25000, count: 1 },
      { categoryId: "food", totalCents: 3333, shareCents: 700, count: 4 },
    ]);
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
    expect(sum(summary.categories.map((row) => row.totalCents))).toBe(sum(summary.months.map((row) => row.totalCents)));
    expect(sum(summary.categories.map((row) => row.shareCents))).toBe(sum(summary.months.map((row) => row.shareCents)));
  });

  it("RF-GAS-55: a igual importe, el orden de las categorías es estable", () => {
    const tie = [
      { date: "2024-01-01", categoryId: "b", totalCents: 100, count: 1 },
      { date: "2024-01-01", categoryId: "a", totalCents: 100, count: 1 },
      { date: "2024-01-02", categoryId: "c", totalCents: 100, count: 2 },
    ];
    expect(summarizeSpending(["2024-01"], tie, []).categories.map((row) => row.categoryId)).toEqual(["c", "a", "b"]);
  });

  it("RF-GAS-56: resumen del mes: total, categoría principal y total del mes anterior", () => {
    expect(summarizeMonth("2024-02", totals, shares)).toEqual({ month: "2024-02", totalCents: 52000, shareCents: 25700, count: 3, topCategoryId: "rent", previousTotalCents: 1000 });
    expect(summarizeMonth("2024-05", totals, shares)).toEqual({ month: "2024-05", totalCents: 0, shareCents: 0, count: 0, topCategoryId: null, previousTotalCents: 0 });
  });

  it("RF-GAS-55: media mensual redondeada al céntimo, con enteros", () => {
    expect(averageCents(1000, 3)).toBe(333);
    expect(averageCents(1001, 2)).toBe(501);
    expect(averageCents(2000, 3)).toBe(667);
    expect(averageCents(0, 6)).toBe(0);
    expect(averageCents(100, 0)).toBe(0);
  });

  it("RF-GAS-56: variación respecto al mes anterior, en tanto por ciento entero", () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(50, 100)).toBe(-50);
    expect(percentChange(100, 100)).toBe(0);
    expect(percentChange(1, 3)).toBe(-67);
    expect(percentChange(0, 100)).toBe(-100);
    expect(percentChange(100, 0)).toBeNull();
  });

  it("RF-GAS-55 CA3: la evolución del saldo acumula las entradas del libro por fecha desde el saldo de apertura", () => {
    const entries = [
      { date: "2024-01-10", amountCents: 600 },
      { date: "2024-01-20", amountCents: -200 },
      { date: "2024-03-01", amountCents: -1000 },
    ];
    expect(balanceSeries(["2024-01", "2024-02", "2024-03"], 500, entries)).toEqual([
      { month: "2024-01", balanceCents: 900 },
      { month: "2024-02", balanceCents: 900 },
      { month: "2024-03", balanceCents: -100 },
    ]);
    expect(balanceSeries(["2024-01"], 0, [])).toEqual([{ month: "2024-01", balanceCents: 0 }]);
  });

  it("RF-GAS-55 CA3: el último punto es el saldo de apertura más la suma de todas las entradas del rango", () => {
    const entries = Array.from({ length: 200 }, (_, index) => ({ date: `2024-0${(index % 6) + 1}-15`, amountCents: ((index * 37) % 501) - 250 }));
    const series = balanceSeries(["2024-01", "2024-02", "2024-03", "2024-04", "2024-05", "2024-06"], 1234, entries);
    expect(series.at(-1)?.balanceCents).toBe(1234 + entries.reduce((sum, entry) => sum + entry.amountCents, 0));
  });
});

describe("topProducts (RF-GAS-55)", () => {
  it("RF-GAS-55: agrupa por descripción normalizada: total, unidades y precio medio", () => {
    const products = topProducts([
      { description: "Leche Entera", totalCents: 300, quantityMilli: 3000, count: 2 },
      { description: "LECHE  ENTERA", totalCents: 110, quantityMilli: 1000, count: 1 },
      { description: "Plátano", totalCents: 245, quantityMilli: 1250, count: 1 },
      { description: "platano", totalCents: 100, quantityMilli: 500, count: 3 },
      { description: "   ", totalCents: 999, quantityMilli: 1000, count: 1 },
    ]);
    expect(products).toEqual([
      { description: "Leche Entera", totalCents: 410, quantityMilli: 4000, averagePriceCents: 103, count: 3 },
      { description: "platano", totalCents: 345, quantityMilli: 1750, averagePriceCents: 197, count: 4 },
    ]);
  });

  it("RF-GAS-55: como mucho 15, de mayor a menor importe", () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({ description: `Producto ${index}`, totalCents: (index + 1) * 10, quantityMilli: 1000, count: 1 }));
    const products = topProducts(rows);
    expect(products).toHaveLength(15);
    expect(products[0]).toMatchObject({ description: "Producto 39", totalCents: 400 });
    expect(products.map((row) => row.totalCents)).toEqual([...products.map((row) => row.totalCents)].sort((a, b) => b - a));
    expect(topProducts(rows, 3)).toHaveLength(3);
    expect(topProducts([])).toEqual([]);
  });

  it("RF-GAS-55: sin unidades, el precio medio es 0 (no divide por cero)", () => {
    expect(topProducts([{ description: "Raro", totalCents: 100, quantityMilli: 0, count: 1 }])[0]?.averagePriceCents).toBe(0);
  });
});
