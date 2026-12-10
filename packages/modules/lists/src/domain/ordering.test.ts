import { describe, expect, it } from "vitest";
import { compareByOrder, filterMine, groupItems, mergeOrder, moveWithinGroup, sortByOrder } from "./ordering";

const at = (minute: number) => `2026-12-10T10:${String(minute).padStart(2, "0")}:00.000Z`;

describe("RF-LIS-04 CA2, RF-LIS-13 CA1: tolerancia al reordenar", () => {
  it("los pedidos van primero; los visibles no incluidos, al final y en su orden; los desconocidos y repetidos se ignoran", () => {
    expect(mergeOrder(["a", "b", "c", "d"], ["c", "a"])).toEqual(["c", "a", "b", "d"]);
    expect(mergeOrder(["a", "b", "c"], ["x", "c", "c", "b", "y"])).toEqual(["c", "b", "a"]);
    expect(mergeOrder(["a", "b"], [])).toEqual(["a", "b"]);
    expect(mergeOrder([], ["a"])).toEqual([]);
  });

  it("propiedad: el resultado es siempre una permutación del orden actual", () => {
    const current = ["a", "b", "c", "d", "e"];
    for (const requested of [["e"], ["e", "d", "c", "b", "a"], ["z", "a", "a"], ["c", "x", "a", "e"]]) {
      const merged = mergeOrder(current, requested);
      expect([...merged].sort()).toEqual([...current].sort());
    }
  });
});

describe("RF-LIS-05 CA2: orden estable", () => {
  it("sortOrder ascendente y, a igualdad (altas simultáneas), createdAt y después id", () => {
    const items = [
      { id: "z", sortOrder: 2, createdAt: at(1) },
      { id: "b", sortOrder: 1, createdAt: at(5) },
      { id: "a", sortOrder: 1, createdAt: at(5) },
      { id: "c", sortOrder: 1, createdAt: at(2) },
    ];
    expect(sortByOrder(items).map((item) => item.id)).toEqual(["c", "a", "b", "z"]);
    expect(compareByOrder(items[2] as (typeof items)[number], items[2] as (typeof items)[number])).toBe(0);
  });
});

describe("RF-LIS-14 CA5, RF-LIS-13 CA2: agrupación por pasillo", () => {
  const item = (id: string, aisleKey: string | null, sortOrder: number, isChecked = false) => ({ id, aisleKey, sortOrder, isChecked, createdAt: at(0) });

  it("un grupo por pasillo en el orden del vocabulario, «sin pasillo» al final; dentro, pendientes por orden manual y después los marcados", () => {
    const { groups, showHeaders } = groupItems(
      [item("pan", "bakery", 1), item("leche", "dairy_eggs", 2, true), item("yogur", "dairy_eggs", 5), item("regalo", null, 0), item("queso", "dairy_eggs", 3), item("pera", "produce", 9)],
      { byAisle: true },
    );
    expect(showHeaders).toBe(true);
    expect(groups.map((group) => group.aisleKey)).toEqual(["produce", "dairy_eggs", "bakery", null]);
    expect(groups[1]?.items.map((entry) => entry.id)).toEqual(["queso", "yogur", "leche"]);
  });

  it("las cabeceras solo se pintan si hay más de un grupo o el único tiene pasillo", () => {
    expect(groupItems([item("a", null, 1), item("b", null, 2)], { byAisle: true }).showHeaders).toBe(false);
    expect(groupItems([item("a", "pantry", 1)], { byAisle: true }).showHeaders).toBe(true);
    expect(groupItems([], { byAisle: true })).toEqual({ groups: [], showHeaders: false });
  });

  it("sin pasillos (otros tipos), un único grupo sin cabecera", () => {
    const { groups, showHeaders } = groupItems([item("b", "bakery", 2), item("a", "produce", 1, true), item("c", null, 3)], { byAisle: false });
    expect(showHeaders).toBe(false);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.items.map((entry) => entry.id)).toEqual(["b", "c", "a"]);
  });

  it("mover arriba o abajo dentro del grupo (alternativa al arrastre)", () => {
    const full = ["a", "b", "c", "d"];
    expect(moveWithinGroup(full, ["b", "d"], "d", -1)).toEqual(["a", "d", "c", "b"]);
    expect(moveWithinGroup(full, ["b", "d"], "b", -1)).toBeNull();
    expect(moveWithinGroup(full, ["b", "d"], "d", 1)).toBeNull();
    expect(moveWithinGroup(full, ["b", "d"], "x", 1)).toBeNull();
  });
});

describe("RF-LIS-15 CA3: filtro «Lo mío»", () => {
  const items = [
    { id: "1", assignedToMemberId: "me" },
    { id: "2", assignedToMemberId: null },
    { id: "3", assignedToMemberId: "other" },
  ];
  it("«Lo mío» = asignados a mí más los no asignados; conmutable a «solo asignados a mí»", () => {
    expect(filterMine(items, "me", "all").map((item) => item.id)).toEqual(["1", "2", "3"]);
    expect(filterMine(items, "me", "mine").map((item) => item.id)).toEqual(["1", "2"]);
    expect(filterMine(items, "me", "onlyMine").map((item) => item.id)).toEqual(["1"]);
  });
});
