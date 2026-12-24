import { describe, expect, it } from "vitest";
import { MAX_BAR_MODULES } from "@fogarr/core/kernel";
import { makeDescriptor } from "@fogarr/core/testing";
import { webRegistry } from "@/modules/registry";
import { moduleNavigation, navigationLayout, visibleNavigation, type HouseholdView, type ModuleNavItem } from ".";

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
const modulesOf = (items: readonly ModuleNavItem[]) => items.map((item) => item.moduleId);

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
    expect(modulesOf(layout.more)).toEqual(["vehicles", "maintenance"]);
    // Sin Gastos, los tres siguientes ocupan la barra.
    const without = navigationLayout(visibleNavigation(household({ modules: ["lists", "pets", "vehicles", "maintenance"] }), navigation));
    expect(modulesOf(without.bar)).toEqual(["lists", "pets", "vehicles"]);
    expect(modulesOf(without.more)).toEqual(["maintenance"]);
  });

  it("RF-NUC-65 (barra inferior): lleva los módulos que elige el miembro, en su orden; el resto va a «Más»", () => {
    const layout = navigationLayout(visibleNavigation(household(), navigation), ["maintenance", "lists", "vehicles"]);
    expect(modulesOf(layout.bar)).toEqual(["maintenance", "lists", "vehicles"]);
    expect(modulesOf(layout.more)).toEqual(["expenses", "pets"]);
    expect(modulesOf(layout.sidebar)).toEqual(["expenses", "lists", "pets", "vehicles", "maintenance"]);
  });

  it("con 3 o menos módulos caben todos en la barra y «Más» queda sin módulos", () => {
    const layout = navigationLayout(visibleNavigation(household({ modules: ["expenses", "lists"] }), navigation));
    expect(modulesOf(layout.bar)).toEqual(["expenses", "lists"]);
    expect(layout.more).toEqual([]);
  });

  it("en escritorio la barra lateral lleva todas las entradas, primarias y secundarias; en móvil las secundarias van a «Más»", () => {
    // Sin ruta en la web, una entrada secundaria no se pinta.
    expect(navigation.every((item) => item.placement === "primary")).toBe(true);
    // Las que tienen pantalla hoy: las de Gastos, los cuidados, los suministros, los seguros y los ajustes de Mascotas, los ajustes de Vehículos y, de Mantenimiento, inventario, incidencias, contratos, tareas y tareas del hogar.
    const real = moduleNavigation(webRegistry.descriptors);
    expect(real.filter((item) => item.placement === "secondary").map((item) => item.id)).toEqual([
      "expenses.balances",
      "expenses.budgets",
      "expenses.recurring",
      "expenses.categories",
      "expenses.settings",
      "pets.care",
      "pets.supplies",
      "pets.insurance",
      "pets.settings",
      "vehicles.settings",
      "maintenance.assets",
      "maintenance.issues",
      "maintenance.contracts",
      "maintenance.tasks",
      "maintenance.chores",
    ]);
    expect(navigationLayout(visibleNavigation(household(), real)).more.map((item) => item.id)).toEqual(["expenses.balances", "expenses.budgets", "expenses.recurring", "expenses.categories", "expenses.settings", "pets.care", "pets.supplies", "pets.insurance", "pets.settings", "vehicles.list", "vehicles.settings", "maintenance.home", "maintenance.assets", "maintenance.issues", "maintenance.contracts", "maintenance.tasks", "maintenance.chores"]);
    // Con su ruta, sale en su sitio por `order` (aquí se le presta una ruta existente).
    const withSecondary = moduleNavigation(webRegistry.descriptors, { "expenses.balances": "/h/$householdId/settings" });
    const layout = navigationLayout(visibleNavigation(household(), withSecondary));
    expect(layout.sidebar.map((item) => item.id).slice(0, 3)).toEqual(["expenses.home", "expenses.balances", "lists.index"]);
    expect(modulesOf(layout.bar)).toEqual(["expenses", "lists", "pets"]);
    expect(layout.more.map((item) => item.id)).toEqual(["expenses.balances", "vehicles.list", "maintenance.home"]);
    // Y sigue sujeta a su permiso.
    const noBalances = household({ permissions: allPermissions.filter((permission) => permission !== "expenses.balance.read") });
    expect(visibleNavigation(noBalances, withSecondary).map((item) => item.id)).not.toContain("expenses.balances");
  });
});
