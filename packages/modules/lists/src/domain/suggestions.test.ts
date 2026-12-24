import { describe, expect, it } from "vitest";
import { normalizeItemName } from "./normalize";
import { pickSuggestions, type HistoryEntry } from "./suggestions";

const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z`;
const entry = (displayName: string, useCount = 1, minute = 0, values: Partial<HistoryEntry> = {}): HistoryEntry => ({
  id: `id-${displayName}`,
  normalizedName: normalizeItemName(displayName),
  displayName,
  aisleKey: null,
  unit: null,
  lastQuantity: null,
  useCount,
  lastUsedAt: at(minute),
  isHidden: false,
  ...values,
});
const names = (...args: Parameters<typeof pickSuggestions>) => pickSuggestions(...args).map((suggestion) => suggestion.name);

describe("RF-LIS-20 CA1: sugerencias al escribir", () => {
  it("RF-LIS-20 CA1: casa por principio de cualquier palabra, sin mirar mayúsculas ni tildes, nunca a media palabra", () => {
    const history = [entry("Leche"), entry("Café con leche", 2), entry("Chocoleche", 9), entry("Lentejas", 3), entry("Pan", 9)];
    expect(names(history, { query: "le" })).toEqual(["Lentejas", "Café con leche", "Leche"]);
    expect(names(history, { query: "  LÉCH " })).toEqual(["Café con leche", "Leche"]);
    expect(names(history, { query: "cafe con l" })).toEqual(["Café con leche"]);
    expect(names(history, { query: "zumo" })).toEqual([]);
    // Una palabra también empieza tras un guion o un paréntesis.
    expect(names([entry("Coca-Cola"), entry("Chocolata")], { query: "cola" })).toEqual(["Coca-Cola"]);
  });

  it("RF-LIS-20 CA1: ordena por usos y, a igualdad, por lo más reciente; el empate total es estable", () => {
    const history = [entry("Pan b", 1, 5), entry("Pan a", 1, 5), entry("Pan viejo", 2, 1), entry("Pan nuevo", 2, 9), entry("Pan top", 7, 0)];
    const expected = ["Pan top", "Pan nuevo", "Pan viejo", "Pan a", "Pan b"];
    expect(names(history, { query: "pan" })).toEqual(expected);
    expect(names([...history].reverse(), { query: "pan" })).toEqual(expected);
  });

  it("RF-LIS-20 CA1 y CA2: hasta 6 al escribir y 12 sin texto, salvo que se pida otro límite", () => {
    const history = Array.from({ length: 20 }, (_, index) => entry(`Pan ${String(index).padStart(2, "0")}`, 20 - index));
    expect(names(history, { query: "pan" })).toEqual(history.slice(0, 6).map((each) => each.displayName));
    expect(names(history, {})).toEqual(history.slice(0, 12).map((each) => each.displayName));
    expect(names(history, { query: "   " })).toHaveLength(12);
    expect(names(history, { query: "pan", limit: 2 })).toHaveLength(2);
    expect(names(history, { limit: 15 })).toHaveLength(15);
  });

  it("RF-LIS-20 CA1: lleva el pasillo, la unidad y la cantidad habituales, y nada más del historial", () => {
    expect(pickSuggestions([entry("Leche", 4, 0, { aisleKey: "frozen", unit: "l", lastQuantity: "1.5" })], {})).toEqual([{ id: "id-Leche", name: "Leche", aisleKey: "frozen", unit: "l", lastQuantity: "1.5" }]);
  });
});

describe("RF-LIS-20 CA2 y CA5: lo que no se sugiere", () => {
  it("RF-LIS-20 CA2 y CA5: fuera lo pendiente, se escriba como se escriba, y lo que se pidió no sugerir; no gastan sitio del límite", () => {
    const history = [entry("Plátano", 9), entry("Oculto", 8, 0, { isHidden: true }), ...Array.from({ length: 12 }, (_, index) => entry(`Artículo ${index}`))];
    const frequent = names(history, { pendingNames: ["  PLATANO "] });
    expect(frequent).toHaveLength(12);
    expect(frequent).not.toContain("Plátano");
    expect(names(history, { query: "oculto" })).toEqual([]);
    expect(names(history, { query: "pla", pendingNames: ["platano"] })).toEqual([]);
    expect(names(history, { query: "pla", pendingNames: ["platano macho"] })).toEqual(["Plátano"]);
  });

  it("RF-LIS-20: no cambia el historial que recibe", () => {
    const history = Object.freeze([entry("B", 1), entry("A", 2)]);
    expect(names(history, {})).toEqual(["A", "B"]);
    expect(history.map((each) => each.displayName)).toEqual(["B", "A"]);
  });
});
