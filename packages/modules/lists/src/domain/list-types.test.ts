import { describe, expect, it } from "vitest";
import { capabilitiesOf, DEFAULT_LIST_TYPE, LIST_TYPE_CAPABILITIES } from "./list-types";
import { findPendingDuplicate, normalizeItemName } from "./normalize";
import { LIST_TYPES } from "./types";

describe("capacidades por tipo (apartado 1.5)", () => {
  it("RF-LIS-01 CA1: el tipo por defecto es la compra; hay una fila por cada tipo", () => {
    expect(DEFAULT_LIST_TYPE).toBe("SHOPPING");
    expect(Object.keys(LIST_TYPE_CAPABILITIES).sort()).toEqual([...LIST_TYPES].sort());
  });

  it("RF-LIS-08 CA3, RF-LIS-14: cantidad, unidad y pasillos según la tabla", () => {
    const table = Object.fromEntries(LIST_TYPES.map((type) => [type, [LIST_TYPE_CAPABILITIES[type].quantity, LIST_TYPE_CAPABILITIES[type].unit, LIST_TYPE_CAPABILITIES[type].aisles]]));
    expect(table).toEqual({
      SHOPPING: [true, true, true],
      TODO: [false, false, false],
      PACKING: [true, false, false],
      WISHLIST: [true, false, false],
      GENERIC: [true, true, false],
    });
  });

  it("RF-LIS-20, RF-LIS-24, RF-LIS-25: sugerencias, secciones y campos de deseo según la tabla", () => {
    const having = (capability: "suggestions" | "sections" | "wish") => LIST_TYPES.filter((type) => LIST_TYPE_CAPABILITIES[type][capability]);
    expect(having("suggestions")).toEqual(["SHOPPING", "PACKING"]);
    expect(having("sections")).toEqual(["TODO", "PACKING", "GENERIC"]);
    expect(having("wish")).toEqual(["WISHLIST"]);
  });

  it("RF-LIS-11, RF-LIS-12: limpieza por defecto y disponible", () => {
    expect(LIST_TYPE_CAPABILITIES.SHOPPING.defaultCleanup).toBe("clearChecked");
    expect(LIST_TYPE_CAPABILITIES.PACKING.defaultCleanup).toBe("reset");
    expect(LIST_TYPE_CAPABILITIES.TODO.cleanups).toEqual(["clearChecked", "reset"]);
    expect(LIST_TYPE_CAPABILITIES.GENERIC.cleanups).toEqual(["clearChecked", "reset"]);
    for (const type of LIST_TYPES) expect(LIST_TYPE_CAPABILITIES[type].cleanups).toContain(LIST_TYPE_CAPABILITIES[type].defaultCleanup);
  });

  it("un tipo desconocido (enumerado abierto) se trata como GENERIC y se marca como desconocido", () => {
    expect(capabilitiesOf("RECIPE")).toMatchObject({ ...LIST_TYPE_CAPABILITIES.GENERIC, known: false });
    expect(capabilitiesOf("TODO").known).toBe(true);
  });
});

describe("RF-LIS-07 CA4: aviso «Ya está en la lista»", () => {
  const items = [
    { id: "1", name: "Leche entera", isChecked: false },
    { id: "2", name: "Pan", isChecked: true },
  ];
  it("encuentra un pendiente con el mismo nombre normalizado; uno marcado no cuenta", () => {
    expect(normalizeItemName("  LÉCHE   Entera ")).toBe("leche entera");
    expect(findPendingDuplicate(items, "leche  ENTERA")?.id).toBe("1");
    expect(findPendingDuplicate(items, "pan")).toBeNull();
    expect(findPendingDuplicate(items, "   ")).toBeNull();
  });
});
