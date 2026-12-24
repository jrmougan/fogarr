import { describe, expect, it } from "vitest";
import { LIST_TYPE_CAPABILITIES } from "./list-types";
import { isSameTemplate, templateItemProblem, templateItemsInput, type TemplateItemDraft } from "./template-draft";

const draft = (values: Partial<TemplateItemDraft>): TemplateItemDraft => ({ id: "x", name: "Arroz", quantity: "", unit: "", note: "", aisleKey: "", sectionName: "", ...values });
const { SHOPPING, TODO } = LIST_TYPE_CAPABILITIES;

describe("RF-LIS-21 (vista): elementos de una plantilla", () => {
  it("RF-LIS-21 CA1: se manda cada campo limpio, y solo los que admite el tipo de lista", () => {
    const full = draft({ name: "  Arroz  largo ", quantity: "1,50", unit: " kg ", note: " del bueno ", aisleKey: "pantry", sectionName: " Cocina " });
    expect(templateItemsInput([full], SHOPPING)).toEqual([{ name: "Arroz largo", quantity: "1.5", unit: "kg", note: "del bueno", aisleKey: "pantry", sectionName: null }]);
    expect(templateItemsInput([full], TODO)).toEqual([{ name: "Arroz largo", quantity: null, unit: null, note: "del bueno", aisleKey: null, sectionName: "Cocina" }]);
  });

  it("RF-LIS-21 CA4: sin nombre o con una cantidad que no vale no se guarda; en un tipo sin cantidad da igual", () => {
    expect(templateItemProblem(draft({ name: " " }), SHOPPING)).toBe("name");
    expect(templateItemProblem(draft({ quantity: "muchos" }), SHOPPING)).toBe("quantity");
    expect(templateItemProblem(draft({ quantity: "muchos" }), TODO)).toBeNull();
    expect(templateItemsInput([draft({}), draft({ quantity: "0" })], SHOPPING)).toBeNull();
  });

  it("RF-LIS-21 CA4: se distingue lo cambiado de lo que sigue igual; el orden cuenta", () => {
    const saved = ["Arroz", "Sal"].map((name) => ({ id: name, name, quantity: null, unit: null, note: null, aisleKey: null, sectionName: null }));
    const same = templateItemsInput([draft({}), draft({ name: "Sal" })], SHOPPING) ?? [];
    expect(isSameTemplate(saved, same)).toBe(true);
    expect(isSameTemplate(saved, [...same].reverse())).toBe(false);
    expect(isSameTemplate(saved, same.slice(1))).toBe(false);
  });
});
