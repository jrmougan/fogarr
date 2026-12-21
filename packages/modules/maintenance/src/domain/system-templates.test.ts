import { describe, expect, it } from "vitest";
import es from "../i18n/es.json";
import { ASSET_CATEGORY_KEYS } from "./catalogs";
import { SYSTEM_TEMPLATES } from "./system-templates";

const texts = es.maintenance.systemTemplate as Record<string, { title: string; step?: Record<string, string>; supply?: Record<string, string> }>;

describe("plantillas de sistema", () => {
  it("RF-MAN-23 (b): cada una tiene su título, sus pasos y sus consumibles en «es», y nada de más", () => {
    expect(Object.keys(texts).sort()).toEqual(SYSTEM_TEMPLATES.map((item) => item.key).sort());
    for (const item of SYSTEM_TEMPLATES) {
      expect(Object.keys(texts[item.key]?.step ?? {}), item.key).toEqual(Array.from({ length: item.steps }, (_, index) => `s${index + 1}`));
      expect(Object.keys(texts[item.key]?.supply ?? {}), item.key).toEqual(Array.from({ length: item.supplies }, (_, index) => `${index + 1}`));
    }
  });

  it("RF-MAN-24 (a): a una caldera se le sugieren su revisión y purgar los radiadores; las categorías existen", () => {
    const keysFor = (category: string) => SYSTEM_TEMPLATES.filter((item) => item.assetCategoryKeys.includes(category)).map((item) => item.key);
    expect(keysFor("boiler")).toEqual(expect.arrayContaining(["boilerService", "radiatorBleed"]));
    for (const item of SYSTEM_TEMPLATES) for (const category of item.assetCategoryKeys) expect(ASSET_CATEGORY_KEYS).toContain(category);
  });
});
