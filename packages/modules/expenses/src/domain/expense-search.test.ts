import { describe, expect, it } from "vitest";
import { expenseSearchSchema } from "./types";
import { expenseFiltersFromSearch, isFilteredSearch, searchDateInput } from "./expense-search";

describe("filtros del inicio de Gastos", () => {
  it("RF-GAS-07: el filtro de la pantalla se convierte en los parámetros del listado que usan la web y la aplicación", () => {
    expect(expenseFiltersFromSearch({ q: "pan", category: "cat-1", tag: "tag-1", payer: "m-1", from: "2026-12-01", to: "2026-12-31", receipt: "yes", origin: "vehicles" })).toEqual({
      q: "pan",
      categoryIds: ["cat-1"],
      tagIds: ["tag-1"],
      paidByMemberId: "m-1",
      from: "2026-12-01",
      to: "2026-12-31",
      hasReceipt: true,
      originModule: "vehicles",
    });
    expect(expenseFiltersFromSearch({})).toEqual({ q: undefined, categoryIds: undefined, tagIds: undefined, paidByMemberId: undefined, from: undefined, to: undefined, hasReceipt: false, originModule: undefined });
  });

  it("RF-GAS-07: sin ningún valor no hay filtro", () => {
    expect(isFilteredSearch({})).toBe(false);
    expect(isFilteredSearch({ q: undefined, category: undefined })).toBe(false);
    expect(isFilteredSearch({ tag: "tag-1" })).toBe(true);
  });

  it("RF-GAS-07: el origen va en la URL; un valor que no se entiende se ignora y cuenta como filtro puesto", () => {
    expect(expenseSearchSchema.parse({ origin: "vehicles" })).toEqual({ origin: "vehicles" });
    for (const bad of ["", 7, "x".repeat(65)]) expect(expenseSearchSchema.parse({ origin: bad }).origin).toBeUndefined();
    expect(isFilteredSearch({ origin: "vehicles" })).toBe(true);
    expect(isFilteredSearch(expenseSearchSchema.parse({ origin: "" }))).toBe(false);
  });

  it("RF-GAS-07 (aplicación): una fecha a medio teclear no se aplica; vacía quita el extremo", () => {
    expect(searchDateInput("")).toEqual({ value: undefined, invalid: false });
    expect(searchDateInput("  ")).toEqual({ value: undefined, invalid: false });
    expect(searchDateInput("2026-12-01")).toEqual({ value: "2026-12-01", invalid: false });
    expect(searchDateInput(" 2026-12-01 ")).toEqual({ value: "2026-12-01", invalid: false });
    for (const bad of ["2026-12", "2026-02-30", "01/12/2026", "2026-13-01"]) expect(searchDateInput(bad), bad).toEqual({ value: undefined, invalid: true });
  });
});
