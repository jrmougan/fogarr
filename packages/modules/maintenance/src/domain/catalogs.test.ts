import { describe, expect, it } from "vitest";
import es from "../i18n/es.json";
import { ASSET_CATEGORIES, ASSET_CATEGORY_KEYS, assetCategory, ROOM_KINDS, suggestCategory } from "./catalogs";

describe("catálogos", () => {
  it("RF-MAN-05 (b): cada categoría y cada tipo de estancia tienen su texto en «es», sin claves repetidas", () => {
    expect(new Set(ASSET_CATEGORY_KEYS).size).toBe(ASSET_CATEGORIES.length);
    expect(Object.keys(es.maintenance.assetCategory).sort()).toEqual([...ASSET_CATEGORY_KEYS].sort());
    expect(Object.keys(es.maintenance.roomKind).sort()).toEqual([...ROOM_KINDS].sort());
  });

  it("RF-MAN-05 (b): una categoría desconocida se trata como «otra»", () => {
    expect(assetCategory("teleporter").key).toBe("other");
    expect(assetCategory("boiler").contactKinds).toEqual(["hvac", "gasTechnician"]);
  });

  it("RF-MAN-05 (preselección al escribir): «cald» propone caldera, sin distinguir tildes ni mayúsculas", () => {
    const labels = ASSET_CATEGORIES.map(({ key }) => ({ key, label: (es.maintenance.assetCategory as Record<string, string>)[key] as string }));
    expect(suggestCategory("Cald", labels)).toBe("boiler");
    expect(suggestCategory("lavadora bosch", labels)).toBe("washingMachine");
    expect(suggestCategory("ca", labels)).toBeNull();
    expect(suggestCategory("xyzxyz", labels)).toBeNull();
  });
});
