import { describe, expect, it } from "vitest";
import { makeDescriptor } from "../testing";
import { validateDescriptor, type QuickActionDef } from "./module";
import { arrangeWidgets, barModules, mergeArrangement, mergeBar, quickActionsFor } from "./personalization";

const items = (...ids: string[]) => ids.map((id) => ({ id }));
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((item) => item.id);

describe("RF-NUC-65 (panel): orden y widgets ocultos de un miembro", () => {
  it("sin nada guardado, el panel original", () => {
    expect(arrangeWidgets(items("a", "b"), null)).toEqual([{ id: "a", hidden: false }, { id: "b", hidden: false }]);
  });

  it("aplica el orden y marca los ocultos", () => {
    expect(arrangeWidgets(items("a", "b", "c"), { order: ["c", "a", "b"], hidden: ["a"] })).toEqual([{ id: "c", hidden: false }, { id: "a", hidden: true }, { id: "b", hidden: false }]);
  });

  it("un widget nuevo sale aunque la preferencia sea anterior, detrás del que lo precede de siempre", () => {
    expect(ids(arrangeWidgets(items("a", "nuevo", "b"), { order: ["b", "a"], hidden: [] }))).toEqual(["b", "a", "nuevo"]);
    expect(ids(arrangeWidgets(items("primero", "segundo", "a"), { order: ["a"], hidden: [] }))).toEqual(["primero", "segundo", "a"]);
  });

  it("uno que no se puede ver no sale aunque esté guardado", () => {
    expect(ids(arrangeWidgets(items("a", "b"), { order: ["b", "x", "a"], hidden: ["x"] }))).toEqual(["b", "a"]);
  });

  it("lo que ahora no se ve conserva su sitio y su estado al guardar otro orden, y vuelve a ellos", () => {
    const saved = { order: ["x", "a", "y", "z", "b"], hidden: ["y"] };
    const merged = mergeArrangement(saved, { order: ["b", "a"], hidden: ["b"] });
    expect(merged).toEqual({ order: ["x", "b", "a", "y", "z"], hidden: ["b", "y"] });
    expect(arrangeWidgets(items("a", "b", "x", "y", "z"), merged)).toEqual([
      { id: "x", hidden: false },
      { id: "b", hidden: true },
      { id: "a", hidden: false },
      { id: "y", hidden: true },
      { id: "z", hidden: false },
    ]);
  });

  it("volver a enseñar un widget lo quita de los ocultos", () => {
    expect(mergeArrangement({ order: ["a"], hidden: ["a"] }, { order: ["a"], hidden: [] })).toEqual({ order: ["a"], hidden: [] });
  });
});

describe("RF-NUC-65 (barra inferior): qué tres módulos lleva", () => {
  const all = ["expenses", "lists", "pets", "vehicles", "maintenance"];
  it("los elegidos, en su orden; sin elegir, los tres primeros", () => {
    expect(barModules(all, null)).toEqual(["expenses", "lists", "pets"]);
    expect(barModules(all, ["maintenance", "expenses", "vehicles"])).toEqual(["maintenance", "expenses", "vehicles"]);
  });
  it("el hueco de un módulo que no se puede ver lo ocupa el siguiente, y al recuperarlo vuelve a su sitio", () => {
    const chosen = ["vehicles", "maintenance", "lists"];
    expect(barModules(["expenses", "lists", "maintenance"], chosen)).toEqual(["maintenance", "lists", "expenses"]);
    expect(barModules(all, chosen)).toEqual(chosen);
  });
  it("con menos de tres módulos, los que haya", () => {
    expect(barModules(["lists"], ["pets", "lists", "lists"])).toEqual(["lists"]);
  });
});

describe("RF-NUC-66: acciones rápidas de un miembro", () => {
  const action = (id: string, order: number, extra: Partial<QuickActionDef> = {}): QuickActionDef => ({ id: `pets.${id}`, labelKey: `pets.quickAction.${id}`, icon: "Plus", href: "/pets/new", order, permission: "pets.item.read", ...extra });
  const descriptor = makeDescriptor("pets", {
    quickActions: [action("second", 2), action("first", 1), action("onlyActive", 3, { statuses: ["ACTIVE"] }), action("scan", 4, { feature: "ocr" }), action("app", 5, { clients: ["app"] })],
  });
  const view = { modules: ["pets"], permissions: ["pets.item.read"], status: "ACTIVE", features: { ocr: true } };
  const shown = (overrides: Partial<typeof view> = {}) => quickActionsFor([descriptor], "web", { ...view, ...overrides }).map((item) => item.id);

  it("por orden, solo las de este cliente", () => {
    expect(shown()).toEqual(["pets.first", "pets.second", "pets.onlyActive", "pets.scan"]);
  });
  it("ninguna de un módulo inactivo, sin permiso o con el hogar archivado", () => {
    expect(shown({ modules: [] })).toEqual([]);
    expect(shown({ permissions: [] })).toEqual([]);
    expect(shown({ status: "ARCHIVED" })).toEqual([]);
  });
  it("saldando cuentas quita las que solo valen con el hogar activo; sin OCR, las que lo necesitan", () => {
    expect(shown({ status: "SETTLING" })).toEqual(["pets.first", "pets.second", "pets.scan"]);
    expect(shown({ features: { ocr: false } })).toEqual(["pets.first", "pets.second", "pets.onlyActive"]);
  });
  it("el registro rechaza una acción repetida, fuera del módulo, con un permiso sin declarar o para un hogar archivado", () => {
    expect(validateDescriptor(descriptor)).toEqual([]);
    const problems = validateDescriptor(
      makeDescriptor("pets", {
        quickActions: [action("a", 1), action("a", 2), action("b", 3, { href: "/lists" }), action("c", 4, { permission: "pets.otro" }), action("d", 5, { statuses: ["ARCHIVED"] }), { ...action("e", 6), id: "lists.e" }],
      }),
    );
    expect(problems).toHaveLength(5);
  });
});

describe("RF-NUC-65: guardar la barra", () => {
  it("RF-NUC-65 (c): al cambiarla con un módulo elegido desactivado, este conserva su hueco y vuelve a él", () => {
    const saved = ["vehicles", "lists", "pets"];
    const available = ["expenses", "lists", "pets"];
    const next = mergeBar(saved, ["pets", "lists", "expenses"], available);
    expect(next).toEqual(["vehicles", "pets", "lists", "expenses"]);
    expect(barModules(available, next)).toEqual(["pets", "lists", "expenses"]);
    expect(barModules([...available, "vehicles"], next)).toEqual(["vehicles", "pets", "lists"]);
  });

  it("RF-NUC-65 (c): lo que se ve y se ha quitado de la barra no vuelve, y el del medio sigue en medio", () => {
    expect(mergeBar(["lists", "vehicles", "pets"], ["expenses", "pets"], ["expenses", "lists", "pets"])).toEqual(["expenses", "vehicles", "pets"]);
    expect(mergeBar(null, ["lists"], ["lists"])).toEqual(["lists"]);
  });
});
