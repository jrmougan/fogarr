import { describe, expect, it } from "@jest/globals";
import { makeDescriptor } from "@fogarr/core/testing";
import { dashboardWidgets, defineMobileRegistry, moduleTabs, visibleModuleTabs, webOnlyModules, type HouseholdAccess } from "./registry";

const lists = makeDescriptor("lists", {
  navigation: [{ id: "lists.index", labelKey: "lists.nav.index", icon: "ListChecks", href: "/lists", placement: "primary", order: 20, permission: "lists.list.read" }],
  dashboard: [{ id: "lists.overview", order: 2, size: "small" }],
  permissions: [{ key: "lists.list.read", labelKey: "lists.perm.listRead", minRole: "LIMITED" }],
});
const pets = makeDescriptor("pets", {
  navigation: [{ id: "pets.index", labelKey: "pets.nav.index", icon: "PawPrint", href: "/pets", placement: "primary", order: 30 }],
});
const widget = async () => () => null;
const registry = defineMobileRegistry([
  { descriptor: lists, widgets: { "lists.overview": widget } },
  { descriptor: pets, widgets: {} },
]);

const household = (modules: Array<[string, boolean]>, permissions: string[] = []): HouseholdAccess => ({
  modules: modules.map(([id, enabled]) => ({ id, enabled, name: `Módulo ${id}`, icon: "Box" })),
  permissions,
});

describe("carcasa del hogar", () => {
  it("solo enseña las pestañas de módulos activos y con permiso; sin datos, ninguna", () => {
    const tabs = moduleTabs(registry);
    expect(visibleModuleTabs(tabs, null)).toEqual([]);
    expect(visibleModuleTabs(tabs, household([["lists", true], ["pets", true]], ["lists.list.read"])).map((tab) => tab.moduleId)).toEqual(["lists", "pets"]);
    expect(visibleModuleTabs(tabs, household([["lists", true], ["pets", false]])).map((tab) => tab.moduleId)).toEqual([]);
    expect(visibleModuleTabs(tabs, household([["pets", true]])).map((tab) => tab.moduleId)).toEqual(["pets"]);
  });

  it("los widgets del panel son solo los de módulos activos", () => {
    expect(dashboardWidgets(registry, household([["lists", false]]))).toEqual([]);
    expect(dashboardWidgets(registry, household([["lists", true]])).map(({ widget }) => widget.id)).toEqual(["lists.overview"]);
  });

  it("RF-NUC-159: un módulo activo que esta versión no tiene se ofrece en la web", () => {
    expect(webOnlyModules(registry, household([["lists", true], ["vehicles", true], ["maintenance", false], ["core", true]])).map((module) => module.id)).toEqual([
      "vehicles",
    ]);
    expect(webOnlyModules(registry, null)).toEqual([]);
  });
});
