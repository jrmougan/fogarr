import { describe, expect, it } from "vitest";
import { LIST_TYPE_CAPABILITIES } from "./list-types";
import { parseQuickAdd, parseQuickAddFor } from "./quick-add";
import { formatThousandths, parseQuantity, quantityFromDb, splitProposedQuantity } from "./quantity";

describe("RF-LIS-07 CA2: captura rápida con cantidad y unidad", () => {
  it.each([
    ["2 leche", { name: "leche", quantity: "2", unit: null }],
    ["leche x2", { name: "leche", quantity: "2", unit: null }],
    ["leche x 3", { name: "leche", quantity: "3", unit: null }],
    ["1,5 kg tomates", { name: "tomates", quantity: "1.5", unit: "kg" }],
    ["1.5 kg tomates", { name: "tomates", quantity: "1.5", unit: "kg" }],
    ["1,5kg de tomates", { name: "tomates", quantity: "1.5", unit: "kg" }],
    ["500 g de queso rallado", { name: "queso rallado", quantity: "500", unit: "g" }],
    ["2 Kg Patatas", { name: "Patatas", quantity: "2", unit: "kg" }],
    ["tomates 1,5 kg", { name: "tomates", quantity: "1.5", unit: "kg" }],
    ["Pilas 4 uds", { name: "Pilas", quantity: "4", unit: "uds" }],
    ["2x yogures", { name: "yogures", quantity: "2", unit: null }],
    ["3 leche entera", { name: "leche entera", quantity: "3", unit: null }],
    ["  2   leche  ", { name: "leche", quantity: "2", unit: null }],
  ])("«%s»", (text, expected) => {
    expect(parseQuickAdd(text)).toEqual(expected);
  });

  it.each(["7up", "3 en 1", "Leche", "Leche 2", "Pilas AA 4", "Vitamina B12", "0 leche", "2 de leche", "100001 tornillos", "1,2345 kg arroz", "2", "2 kg", "x2"])(
    "ambiguo o inválido: «%s» es todo nombre",
    (text) => {
      expect(parseQuickAdd(text)).toEqual({ name: text.trim().replace(/\s+/g, " "), quantity: null, unit: null });
    },
  );

  it("según el tipo de lista: sin cantidad no se interpreta nada; sin unidad, una cantidad con unidad tampoco", () => {
    expect(parseQuickAddFor(LIST_TYPE_CAPABILITIES.TODO, "2 llamadas")).toEqual({ name: "2 llamadas", quantity: null, unit: null });
    expect(parseQuickAddFor(LIST_TYPE_CAPABILITIES.PACKING, "3 camisetas")).toEqual({ name: "camisetas", quantity: "3", unit: null });
    expect(parseQuickAddFor(LIST_TYPE_CAPABILITIES.PACKING, "2 kg ropa")).toEqual({ name: "2 kg ropa", quantity: null, unit: null });
    expect(parseQuickAddFor(LIST_TYPE_CAPABILITIES.SHOPPING, "2 kg patatas")).toEqual({ name: "patatas", quantity: "2", unit: "kg" });
  });
});

describe("RF-LIS-08: cantidad decimal", () => {
  it("CA1: «1,5» y «1.5» se aceptan; también números", () => {
    expect(parseQuantity("1,5")).toBe("1.5");
    expect(parseQuantity("1.5")).toBe("1.5");
    expect(parseQuantity(1.5)).toBe("1.5");
    expect(parseQuantity("2")).toBe("2");
    expect(parseQuantity("2.000")).toBe("2");
    expect(parseQuantity("0,125")).toBe("0.125");
    expect(parseQuantity("100000")).toBe("100000");
    expect(parseQuantity(" 3 ")).toBe("3");
  });

  it("CA2: cero, negativos, más de 3 decimales o más de 100 000 → no válida", () => {
    for (const value of ["0", "0,000", "-1", "1,2345", "100000.001", "abc", "", "1e3", "1,", ",5"]) expect(parseQuantity(value), value).toBeNull();
    for (const value of [0, -2, 1.2345, Number.NaN, Number.POSITIVE_INFINITY, 1e-7, 100_000.5]) expect(parseQuantity(value), String(value)).toBeNull();
  });

  it("forma canónica desde la base de datos (`NUMERIC(10,3)` llega como «1.500»)", () => {
    expect(quantityFromDb("1.500")).toBe("1.5");
    expect(quantityFromDb("2.000")).toBe("2");
    expect(quantityFromDb("0.125")).toBe("0.125");
    expect(quantityFromDb(null)).toBeNull();
    expect(formatThousandths(100_000_000)).toBe("100000");
  });
});

describe("RF-LIS-36 (CA3): cantidad libre de una propuesta", () => {
  const shopping = { quantity: true, unit: true, unitMax: 20, noteMax: 500 };

  it("RF-LIS-36 (CA3): un número es la cantidad; «número + resto», cantidad y unidad", () => {
    expect(splitProposedQuantity("2", null, shopping)).toEqual({ quantity: "2", unit: null, note: null });
    expect(splitProposedQuantity(" 1,5 ", " seca ", shopping)).toEqual({ quantity: "1.5", unit: null, note: "seca" });
    expect(splitProposedQuantity("2 sacos", null, shopping)).toEqual({ quantity: "2", unit: "sacos", note: null });
    expect(splitProposedQuantity("500g", "", shopping)).toEqual({ quantity: "500", unit: "g", note: null });
    expect(splitProposedQuantity(null, " ", shopping)).toEqual({ quantity: null, unit: null, note: null });
    expect(splitProposedQuantity("  ", "nota", shopping)).toEqual({ quantity: null, unit: null, note: "nota" });
  });

  it("RF-LIS-36 (CA3): lo que no se puede separar va a la nota, delante de la que hubiera, sin perderse", () => {
    expect(splitProposedQuantity("un par", null, shopping)).toEqual({ quantity: null, unit: null, note: "un par" });
    expect(splitProposedQuantity("un par", "de las grandes", shopping)).toEqual({ quantity: null, unit: null, note: "un par · de las grandes" });
    // Número no válido (cero, demasiados decimales) o unidad demasiado larga.
    expect(splitProposedQuantity("0 sacos", null, shopping)?.note).toBe("0 sacos");
    expect(splitProposedQuantity("1.2345 kg", null, shopping)?.note).toBe("1.2345 kg");
    expect(splitProposedQuantity("2 sacos de veintiún kilos", null, shopping)?.note).toBe("2 sacos de veintiún kilos");
    expect(splitProposedQuantity("1234567 g", null, shopping)?.note).toBe("1234567 g");
    // Un tipo sin unidad o sin cantidad.
    expect(splitProposedQuantity("2 sacos", null, { ...shopping, unit: false })).toEqual({ quantity: null, unit: null, note: "2 sacos" });
    expect(splitProposedQuantity("2", null, { ...shopping, quantity: false })).toEqual({ quantity: null, unit: null, note: "2" });
  });

  it("RF-LIS-36 (CA3): si la nota no tiene sitio para la cantidad, `null` (el servidor responde 422)", () => {
    expect(splitProposedQuantity("un par", "n".repeat(491), shopping)).toEqual({ quantity: null, unit: null, note: `un par · ${"n".repeat(491)}` });
    expect(splitProposedQuantity("un par", "n".repeat(492), shopping)).toBeNull();
    expect(splitProposedQuantity("2", "n".repeat(500), shopping)).toEqual({ quantity: "2", unit: null, note: "n".repeat(500) });
  });
});
