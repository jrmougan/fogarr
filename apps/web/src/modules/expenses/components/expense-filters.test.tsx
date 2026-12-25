import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { ExpenseSearch } from "@fogarr/module-expenses/domain/types";
import { renderWithApp } from "@/testing/render";
import { ExpenseFilters, type ExpenseFiltersProps } from "./expense-filters";

// Qué se ve según la anchura lo comprueba el e2e: jsdom no aplica las clases de Tailwind.

const LISTS: Omit<ExpenseFiltersProps, "search" | "onSearch"> = {
  today: "2026-12-25",
  categories: { items: [{ id: "c1", name: "Comida", emoji: "🍞" }], ready: true },
  members: { items: [{ id: "m1", displayName: "Ana" }], ready: true },
  tags: { items: [], ready: true },
  originIds: [],
  moduleName: (id) => ({ pets: "Mascotas" })[id] ?? id,
};

async function show(initial: ExpenseSearch, lists: Partial<typeof LISTS> = {}) {
  const searches: ExpenseSearch[] = [];
  function Page() {
    const [search, setSearch] = useState(initial);
    return (
      <ExpenseFilters
        {...LISTS}
        {...lists}
        search={search}
        onSearch={(next) => {
          searches.push(next);
          setSearch(next);
        }}
      />
    );
  }
  await renderWithApp(<Page />);
  return searches;
}

const toggle = () => screen.getByTestId("filters-toggle");
const chipNames = () => within(screen.getByTestId("filters-active")).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent);

describe("filtros del inicio de Gastos", () => {
  it("RF-GAS-07 (CA5): empieza plegado aunque haya filtros, y el botón dice cuántos hay y qué despliega", async () => {
    await show({ q: "pan", category: "c1", from: "2026-12-01", to: "2026-12-31" });
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("filters-count").textContent).toBe("2");
    expect(toggle().textContent).toContain("2 activos");
    expect(document.getElementById(toggle().getAttribute("aria-controls") ?? "")).toBe(screen.getByTestId("filters-more"));
    await userEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("RF-GAS-07 (CA5): cada filtro activo tiene su botón y quitarlo conserva los demás y deja el foco en «Filtros»", async () => {
    const searches = await show({ q: "pan", category: "c1", payer: "m1", from: "2026-12-01", to: "2026-12-31", receipt: "yes" });
    expect(chipNames()).toEqual(["Quitar filtro Categoría: Comida", "Quitar filtro Pagado por: Ana", "Quitar filtro Periodo: Este mes", "Quitar filtro Con ticket", "Quitar filtros"]);
    await userEvent.click(screen.getByRole("button", { name: "Quitar filtro Periodo: Este mes" }));
    expect(searches).toEqual([{ q: "pan", category: "c1", payer: "m1", receipt: "yes" }]);
    expect(document.activeElement).toBe(toggle());
    await userEvent.click(screen.getByRole("button", { name: "Quitar filtros" }));
    expect(searches.at(-1)).toEqual({});
    expect(document.activeElement).toBe(toggle());
    expect(screen.queryByTestId("filters-active")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Buscar por descripción").value).toBe("");
  });

  it("RF-GAS-07 (CA5): un valor que ya no existe se ve y se puede quitar", async () => {
    const searches = await show({ category: "borrada", tag: "borrada", origin: "pets" });
    expect(chipNames()).toEqual(["Quitar filtro Categoría: no disponible", "Quitar filtro Etiqueta: no disponible", "Quitar filtro Vinculado a: Mascotas", "Quitar filtros"]);
    // El desplegable no dice «Todas» con un filtro puesto.
    expect(screen.getByLabelText<HTMLSelectElement>("Categoría").value).toBe("borrada");
    await userEvent.click(screen.getByRole("button", { name: "Quitar filtro Categoría: no disponible" }));
    expect(searches).toEqual([{ tag: "borrada", origin: "pets" }]);
  });

  it("RF-GAS-07 (CA5): mientras no ha llegado la lista, un filtro no se da por inexistente", async () => {
    await show({ category: "c1" }, { categories: { items: [], ready: false } });
    expect(chipNames()).toEqual(["Quitar filtro Categoría: …", "Quitar filtros"]);
  });

  it("RF-GAS-07 (CA5): un rango a medias se cuenta con palabras, y solo con la búsqueda no hay recuento", async () => {
    await show({ q: "pan", from: "2026-12-02" });
    expect(chipNames()[0]).toMatch(/^Quitar filtro Periodo: desde .*2026/);
    await userEvent.click(screen.getByRole("button", { name: /Periodo/ }));
    expect(screen.queryByTestId("filters-count")).toBeNull();
    expect(chipNames()).toEqual(["Quitar filtros"]);
  });

  it("RF-GAS-07 (CA5): buscar no quita el foco de la caja", async () => {
    const searches = await show({});
    const box = screen.getByLabelText<HTMLInputElement>("Buscar por descripción");
    await userEvent.type(box, " pan {Enter}");
    expect(searches).toEqual([{ q: "pan" }]);
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("pan");
  });
});
