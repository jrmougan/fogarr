import { describe, expect, it } from "vitest";
import { CATEGORY_ICONS } from "@fogarr/module-expenses/domain/categories";
import { CATEGORY_ICON_COMPONENTS } from "./category-icon";

describe("iconos de categoría", () => {
  it("RF-GAS-45 (iconos): todo icono admitido por el dominio tiene su componente, y no hay de más", () => {
    expect(Object.keys(CATEGORY_ICON_COMPONENTS).sort()).toEqual([...CATEGORY_ICONS].sort());
  });
});
