import { describe, expect, it } from "@jest/globals";
import { descriptors } from "@fogarr/api/descriptors";
import { makeDescriptor } from "@fogarr/core/testing";
import { defineMobileRegistry, moduleTabs, validateMobileManifests } from "@/core/household";
import { buildMessages } from "@/core/i18n";
import { moduleMessages } from "./messages";
import { mobileRegistry } from "./registry";

describe("registro de módulos de la aplicación", () => {
  it("solo contiene módulos que existen en los descriptores compartidos", () => {
    const known = descriptors.map((descriptor) => descriptor.id);
    for (const descriptor of mobileRegistry.descriptors) expect(known).toContain(descriptor.id);
    expect(validateMobileManifests(mobileRegistry.manifests)).toEqual([]);
  });

  it("genera las pestañas desde los descriptores, por orden", () => {
    const tabs = moduleTabs(mobileRegistry);
    expect(tabs.map((tab) => tab.routeName)).toEqual([
      "expenses/index",
      "lists/index",
      "pets/index",
      "vehicles/index",
      "maintenance/index",
    ]);
    expect(tabs[0]).toMatchObject({ moduleId: "expenses", icon: "Receipt", labelKey: "expenses.nav.home" });
  });

  it("quitar un módulo del registro quita su pestaña", () => {
    const partial = defineMobileRegistry(mobileRegistry.manifests.filter((m) => m.descriptor.id !== "pets"));
    expect(moduleTabs(partial).map((tab) => tab.moduleId)).not.toContain("pets");
    expect(partial.has("pets")).toBe(false);
  });

  it("rechaza widgets que no cuadran con el descriptor", () => {
    const descriptor = makeDescriptor("pets", { dashboard: [{ id: "pets.today", order: 1, size: "small" }] });
    expect(validateMobileManifests([{ descriptor, widgets: {} }]).join("\n")).toContain("pets.today");
    expect(() =>
      defineMobileRegistry([{ descriptor: makeDescriptor("pets"), widgets: { "pets.sobra": async () => () => null } }]),
    ).toThrow();
  });

  it("los textos de las pestañas existen en español y recurren a él en otros idiomas", () => {
    const lookup = (tree: unknown, key: string) =>
      key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);
    for (const locale of ["es", "gl", "en"] as const) {
      const messages = buildMessages(locale, moduleMessages);
      for (const tab of moduleTabs(mobileRegistry)) expect(typeof lookup(messages, tab.labelKey)).toBe("string");
    }
  });
});
