import { describe, expect, it } from "vitest";
import { MAX_BAR_MODULES } from "@fogarr/core/kernel";
import { makeDescriptor } from "@fogarr/core/testing";
import { webRegistry } from "@/modules/registry";
import { currentNavItem, moduleNavigation, navigationLayout, visibleNavigation, type HouseholdView, type ModuleNavItem, type MoreGroup } from ".";

const allPermissions = webRegistry.descriptors.flatMap((descriptor) => descriptor.permissions.map((permission) => permission.key));

function household(overrides: Partial<HouseholdView> = {}): HouseholdView {
  return {
    id: "h1",
    name: "Casa",
    type: "HOME",
    status: "ACTIVE",
    icon: null,
    timezone: "Europe/Madrid",
    member: { id: "m1", displayName: "Ana", role: "OWNER" },
    modules: webRegistry.descriptors.map((descriptor) => descriptor.id),
    permissions: allPermissions,
    ...overrides,
  };
}

/** Solo las entradas principales (sin rutas secundarias): las secundarias se prueban aparte. */
const navigation = moduleNavigation(webRegistry.descriptors, {});
const real = moduleNavigation(webRegistry.descriptors);

/** Los apartados con pantalla en la web, por módulo y en su orden. */
const SECTIONS = {
  expenses: ["expenses.balances", "expenses.budgets", "expenses.recurring", "expenses.categories", "expenses.settings"],
  pets: ["pets.care", "pets.supplies", "pets.insurance", "pets.settings"],
  vehicles: ["vehicles.settings"],
  maintenance: ["maintenance.assets", "maintenance.issues", "maintenance.contracts", "maintenance.tasks", "maintenance.chores"],
};
const secondaryOf = (items: readonly ModuleNavItem[]) => items.filter((item) => item.placement === "secondary").map((item) => item.id);
const modulesOf = (items: readonly ModuleNavItem[]) => items.map((item) => item.moduleId);
/** «Más» en una línea por módulo: su enlace (o `null`) y sus apartados. */
const moreOf = (groups: readonly MoreGroup[]) => groups.map((group) => [group.moduleId, group.link?.id ?? null, group.sections.map((item) => item.id)]);

describe("RF-NUC-62 (web): navegación construida desde los módulos activos", () => {
  it("sale de `navigation` de los descriptores, por `order`", () => {
    const visible = visibleNavigation(household(), navigation);
    expect(modulesOf(visible)).toEqual(["expenses", "lists", "pets", "vehicles", "maintenance"]);
    for (const item of visible) {
      const descriptor = webRegistry.get(item.moduleId)?.descriptor;
      const entry = descriptor?.navigation.find((candidate) => candidate.id === item.id);
      expect(entry, item.id).toMatchObject({ labelKey: item.labelKey, icon: item.icon, placement: item.placement });
    }
  });

  it("un módulo inactivo no tiene entrada: cambiar la activación cambia la navegación", () => {
    const without = household({ modules: ["expenses", "lists", "vehicles", "maintenance"] });
    expect(modulesOf(visibleNavigation(without, navigation))).toEqual(["expenses", "lists", "vehicles", "maintenance"]);
    expect(modulesOf(visibleNavigation(household({ modules: [] }), navigation))).toEqual([]);
  });

  it("una entrada con `permission` que el miembro no tiene no se pinta", () => {
    const limited = household({ permissions: allPermissions.filter((permission) => !permission.startsWith("pets.")) });
    expect(modulesOf(visibleNavigation(limited, navigation))).toEqual(["expenses", "lists", "vehicles", "maintenance"]);
  });

  it("una entrada cuyo `clients` no incluye la web no se pinta", () => {
    const appOnly = makeDescriptor("pets", {
      navigation: [{ id: "pets.home", labelKey: "pets.nav.home", icon: "PawPrint", href: "/pets", placement: "primary", order: 30, clients: ["app"] }],
    });
    expect(moduleNavigation([appOnly])).toEqual([]);
  });

  it("en móvil la barra lleva hasta 3 módulos por `order` y el resto va a «Más»", () => {
    const layout = navigationLayout(visibleNavigation(household(), navigation));
    expect(MAX_BAR_MODULES).toBe(3);
    expect(modulesOf(layout.bar)).toEqual(["expenses", "lists", "pets"]);
    expect(layout.more.map((group) => group.moduleId)).toEqual(["vehicles", "maintenance"]);
    // Sin Gastos, los tres siguientes ocupan la barra.
    const without = navigationLayout(visibleNavigation(household({ modules: ["lists", "pets", "vehicles", "maintenance"] }), navigation));
    expect(modulesOf(without.bar)).toEqual(["lists", "pets", "vehicles"]);
    expect(without.more.map((group) => group.moduleId)).toEqual(["maintenance"]);
  });

  it("RF-NUC-65 (barra inferior): lleva los módulos que elige el miembro, en su orden; el resto va a «Más»", () => {
    const layout = navigationLayout(visibleNavigation(household(), navigation), { chosen: ["maintenance", "lists", "vehicles"] });
    expect(modulesOf(layout.bar)).toEqual(["maintenance", "lists", "vehicles"]);
    expect(layout.more.map((group) => group.moduleId)).toEqual(["expenses", "pets"]);
    expect(modulesOf(layout.sidebar)).toEqual(["expenses", "lists", "pets", "vehicles", "maintenance"]);
  });

  it("con 3 o menos módulos caben todos en la barra y «Más» queda sin módulos", () => {
    const layout = navigationLayout(visibleNavigation(household({ modules: ["expenses", "lists"] }), navigation));
    expect(modulesOf(layout.bar)).toEqual(["expenses", "lists"]);
    expect(layout.more).toEqual([]);
  });

  it("una entrada secundaria sin ruta en la web no se pinta; las que tienen pantalla hoy", () => {
    expect(navigation.every((item) => item.placement === "primary")).toBe(true);
    expect(secondaryOf(real)).toEqual(Object.values(SECTIONS).flat());
  });

  it("en la barra lateral, los apartados de un módulo solo salen con ese módulo abierto, debajo de él; sin ninguno abierto, solo los módulos", () => {
    const items = visibleNavigation(household(), real);
    const closed = navigationLayout(items);
    expect(modulesOf(closed.sidebar)).toEqual(["expenses", "lists", "pets", "vehicles", "maintenance"]);
    expect(secondaryOf(closed.sidebar)).toEqual([]);
    
    const expenses = navigationLayout(items, { openModule: "expenses" });
    expect(expenses.sidebar.map((item) => item.id)).toEqual(["expenses.home", ...SECTIONS.expenses, "lists.index", "pets.home", "vehicles.list", "maintenance.home"]);
    expect(modulesOf(expenses.bar)).toEqual(["expenses", "lists", "pets"]);
  });

  it("«Más» lleva los apartados de todos los módulos, bajo el suyo, esté abierto o no", () => {
    const items = visibleNavigation(household(), real);
    const everything = [
      // En la barra: sin enlace, solo sus apartados. «Listas» no tiene ninguno y no sale.
      ["expenses", null, SECTIONS.expenses],
      ["pets", null, SECTIONS.pets],
      ["vehicles", "vehicles.list", SECTIONS.vehicles],
      ["maintenance", "maintenance.home", SECTIONS.maintenance],
    ];
    expect(moreOf(navigationLayout(items).more)).toEqual(everything);
    expect(moreOf(navigationLayout(items, { openModule: "vehicles" }).more)).toEqual(everything);
    // Un módulo desactivado se lleva sus apartados.
    const without = visibleNavigation(household({ modules: ["lists", "vehicles"] }), real);
    expect(moreOf(navigationLayout(without).more)).toEqual([["vehicles", null, SECTIONS.vehicles]]);
  });

  it("toda entrada secundaria se alcanza desde su módulo, en escritorio y en móvil, y sigue sujeta a su permiso", () => {
    const items = visibleNavigation(household(), real);
    for (const item of items.filter((entry) => entry.placement === "secondary")) {
      const layout = navigationLayout(items, { openModule: item.moduleId });
      expect(layout.sidebar, item.id).toContain(item);
      expect(layout.more.flatMap((group) => group.sections), item.id).toContain(item);
    }
    const noBalances = household({ permissions: allPermissions.filter((permission) => permission !== "expenses.balance.read") });
    const limited = navigationLayout(visibleNavigation(noBalances, real), { openModule: "expenses" });
    const allowed = SECTIONS.expenses.filter((id) => id !== "expenses.balances");
    expect(secondaryOf(limited.sidebar)).toEqual(allowed);
    expect(moreOf(limited.more)[0]).toEqual(["expenses", null, allowed]);
  });

  it("sin la entrada principal de un módulo, sus apartados salen siempre: no habría otra forma de llegar", () => {
    const orphan = visibleNavigation(household(), real).filter((item) => item.id !== "vehicles.list");
    expect(secondaryOf(navigationLayout(orphan).sidebar)).toEqual(SECTIONS.vehicles);
    expect(moreOf(navigationLayout(orphan).more)).toContainEqual(["vehicles", null, SECTIONS.vehicles]);
  });

  it("la entrada actual es la más concreta de las que contienen la ruta", () => {
    const items = visibleNavigation(household(), real);
    const at = (path: string) => currentNavItem(items, "h1", `/h/h1${path}`)?.id ?? null;
    expect(at("/expenses")).toBe("expenses.home");
    expect(at("/expenses/balances")).toBe("expenses.balances");
    expect(at("/expenses/recurring/r1/edit")).toBe("expenses.recurring");
    // Una pantalla sin entrada propia cuenta como su módulo.
    expect(at("/expenses/settlements")).toBe("expenses.home");
    expect(at("/maintenance/tasks/new")).toBe("maintenance.tasks");
    expect(at("")).toBeNull();
    expect(at("/settings")).toBeNull();
    // Un prefijo que no acaba en `/` es otra ruta, y otro hogar no cuenta.
    expect(at("/expensesx")).toBeNull();
    expect(currentNavItem(items, "h1", "/h/h2/expenses")).toBeNull();
  });
});
