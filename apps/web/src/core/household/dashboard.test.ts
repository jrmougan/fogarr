import { describe, expect, it } from "vitest";
import { makeDescriptor } from "@fogarr/core/testing";
import { webRegistry } from "@/modules/registry";
import { dashboardWidgets, defineWebRegistry, personalDashboard, type CoreWidget, type HouseholdView } from ".";

const allPermissions = webRegistry.descriptors.flatMap((descriptor) => descriptor.permissions.map((permission) => permission.key));
const widget = async () => () => null;
const core: CoreWidget[] = [{ id: "core.activity", order: 900, size: "wide", permission: "core.activity.read", load: widget }];
const noMessages = { es: async () => ({ default: {} }), gl: async () => ({ default: {} }), en: async () => ({ default: {} }) };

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
    permissions: [...allPermissions, "core.activity.read"],
    ...overrides,
  };
}

const ids = (view: HouseholdView) => dashboardWidgets(view, webRegistry, core).map((item) => item.id);

describe("RF-NUC-64 (c), RF-NUC-64 (d): qué widgets pinta el panel y en qué orden", () => {
  it("pinta los widgets declarados por los módulos activos más los del núcleo, por `order`", () => {
    const widgets = dashboardWidgets(household(), webRegistry, core);
    const declared = webRegistry.descriptors.flatMap((descriptor) => (descriptor.dashboard ?? []).map((item) => item.id));
    expect(widgets.map((item) => item.id)).toEqual([...declared, "core.activity"]);
    expect(widgets.map((item) => item.order)).toEqual([...widgets.map((item) => item.order)].sort((a, b) => a - b));
    expect(widgets.find((item) => item.id === "expenses.recent")).toMatchObject({ owner: "expenses", size: "wide", titleKey: "expenses.widget.recent" });
    expect(widgets.at(-1)).toMatchObject({ owner: "core", size: "wide", titleKey: "core.widget.activity" });
  });

  it("un módulo desactivado no aporta widgets; con todos desactivados solo quedan los del núcleo", () => {
    expect(ids(household({ modules: ["lists"] }))).toEqual(["lists.overview", "core.activity"]);
    expect(ids(household({ modules: [] }))).toEqual(["core.activity"]);
  });

  it("un widget cuyo `permission` no tiene el miembro no se pinta, sea de un módulo o del núcleo", () => {
    const noPets = household({ permissions: allPermissions.filter((permission) => !permission.startsWith("pets.")) });
    const visible = ids(noPets);
    expect(visible.some((id) => id.startsWith("pets."))).toBe(false);
    expect(visible).not.toContain("core.activity");
    expect(visible).toContain("expenses.balance");
    // Basta con que falte el permiso de UN widget: el resto del módulo sigue.
    const noSettlements = ids(household({ permissions: allPermissions.filter((permission) => permission !== "expenses.settlement.read") }));
    expect(noSettlements).not.toContain("expenses.pendingSettlements");
    expect(noSettlements).toContain("expenses.balance");
  });

  it("un widget cuyo `clients` no incluye la web no se pinta", () => {
    const descriptor = makeDescriptor("pets", {
      dashboard: [
        { id: "pets.app", order: 1, size: "small", clients: ["app"] },
        { id: "pets.web", order: 2, size: "small", clients: ["web"] },
        { id: "pets.both", order: 3, size: "wide" },
      ],
    });
    const registry = defineWebRegistry([{ descriptor, widgets: { "pets.web": widget, "pets.both": widget }, messages: noMessages }]);
    const view = household({ modules: ["pets"] });
    expect(dashboardWidgets(view, registry, [{ ...core[0]!, clients: ["app"] }]).map((item) => item.id)).toEqual(["pets.web", "pets.both"]);
  });
});

describe("RF-NUC-65 (web, panel): el orden y lo oculto de cada miembro", () => {
  const shown = (view: HouseholdView) => personalDashboard(view, webRegistry, core).filter((item) => !item.hidden).map((item) => item.id);
  const saved = (order: string[], hidden: string[] = []) => ({ preferences: { dashboard: { order, hidden }, bar: null } });
  const small: Partial<HouseholdView> = { modules: ["lists", "vehicles"] };

  it("RF-NUC-65 (web, panel): sin preferencias, el panel de siempre", () => {
    expect(shown(household())).toEqual(ids(household()));
    expect(shown(household({ preferences: { dashboard: null, bar: null } }))).toEqual(ids(household()));
  });

  it("RF-NUC-65 (web, panel): aplica el orden y quita lo oculto", () => {
    const view = household({ ...small, ...saved(["core.activity", "vehicles.upcoming", "lists.overview"], ["vehicles.upcoming"]) });
    expect(shown(view)).toEqual(["core.activity", "lists.overview"]);
  });

  it("RF-NUC-65 (web, panel): lo que no se puede ver no sale aunque esté guardado, y vuelve a su sitio", () => {
    const mine = saved(["vehicles.upcoming", "core.activity", "lists.overview"]);
    expect(shown(household({ ...small, ...mine, modules: ["lists"] }))).toEqual(["core.activity", "lists.overview"]);
    const noVehicles = household().permissions.filter((permission) => !permission.startsWith("vehicles."));
    expect(shown(household({ ...small, ...mine, permissions: noVehicles }))).toEqual(["core.activity", "lists.overview"]);
    expect(personalDashboard(household({ ...small, ...mine }), webRegistry, [{ ...core[0]!, visible: () => false }]).map((item) => item.id)).toEqual(["vehicles.upcoming", "lists.overview"]);
    expect(shown(household({ ...small, ...mine }))).toEqual(["vehicles.upcoming", "core.activity", "lists.overview"]);
  });

  it("RF-NUC-65 (web, panel): un widget que no estaba al personalizar sale en su sitio de siempre", () => {
    // Se activa Vehículos después de haber puesto la actividad delante.
    expect(shown(household({ ...small, ...saved(["core.activity", "lists.overview"]) }))).toEqual(["core.activity", "lists.overview", "vehicles.upcoming"]);
  });
});
