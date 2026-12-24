import { describe, expect, it } from "vitest";
import { descriptors } from "@fogarr/api/descriptors";
import { LOCALES } from "@fogarr/core/i18n";
import { MODULE_IDS } from "@fogarr/core/kernel";
import { makeDescriptor } from "@fogarr/core/testing";
import {
  defineWebRegistry,
  MODULE_ROUTES,
  MODULE_SETTINGS_ROUTES,
  moduleNavigation,
  QUICK_ACTION_ROUTES,
  requireModule,
  validateWebManifests,
  visibleNavigation,
  webWidgetIds,
  widgetTitleKey,
  type HouseholdView,
  type WebModuleManifest,
} from "@/core/household";
import { loadAppMessages } from "@/core/i18n";
import { router } from "@/router";
import { routeTree } from "@/routeTree.gen";
import { ICON_NAMES } from "@/ui";
import { webRegistry } from "./registry";

const noMessages = { es: async () => ({ default: {} }), gl: async () => ({ default: {} }), en: async () => ({ default: {} }) };

describe("registro de módulos de la web", () => {
  it("contiene los mismos módulos que los descriptores compartidos", () => {
    expect(webRegistry.descriptors.map((descriptor) => descriptor.id)).toEqual([...MODULE_IDS]);
    expect(webRegistry.descriptors).toEqual(descriptors);
    expect(validateWebManifests(webRegistry.manifests)).toEqual([]);
  });

  it("cada widget web declarado tiene componente y título en todos los idiomas", async () => {
    for (const locale of LOCALES) {
      const messages = await loadAppMessages(
        locale,
        webRegistry.manifests.map((manifest) => manifest.messages),
      );
      for (const manifest of webRegistry.manifests) {
        const id = manifest.descriptor.id;
        for (const widgetId of webWidgetIds(manifest.descriptor)) {
          expect(typeof (await manifest.widgets[widgetId]?.()), widgetId).toBe("function");
          const key = widgetTitleKey(id, widgetId).split(".");
          const title = key.reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
          expect(typeof title, `${locale}: ${key.join(".")}`).toBe("string");
        }
      }
    }
  });

  it("la navegación sale de los descriptores, cada módulo tiene ruta y todos los iconos existen", () => {
    const navigation = moduleNavigation(webRegistry.descriptors);
    expect(navigation.filter((item) => item.placement === "primary").map((item) => item.moduleId)).toEqual([...MODULE_IDS]);
    const paths = JSON.stringify(Object.keys((routeTree as unknown as { children: Record<string, unknown> }).children ?? {}));
    expect(paths).not.toBe("[]");
    for (const item of navigation) {
      // La entrada principal lleva a la ruta del módulo; una secundaria, a una ruta que cuelga de ella.
      if (item.placement === "primary") expect(item.to).toBe(MODULE_ROUTES[item.moduleId]);
      else expect(item.to.startsWith(`${MODULE_ROUTES[item.moduleId]}/`), item.id).toBe(true);
      expect(ICON_NAMES, item.icon).toContain(item.icon);
    }
  });

  it("un módulo activo tiene rutas; uno inactivo no tiene rutas ni navegación", () => {
    const household: HouseholdView = {
      id: "h1",
      name: "Casa",
      type: "HOME",
      status: "ACTIVE",
      icon: null,
      timezone: "Europe/Madrid",
      member: { id: "m1", displayName: "Ana", role: "OWNER" },
      modules: webRegistry.descriptors.map((descriptor) => descriptor.id),
      permissions: [],
    };
    expect(() => requireModule(household, "pets")).not.toThrow();
    const withoutPets = { ...household, modules: household.modules.filter((id) => id !== "pets"), permissions: ["lists.list.read"] };
    expect(() => requireModule(withoutPets, "pets")).toThrow();
    const visible = visibleNavigation(withoutPets, moduleNavigation(webRegistry.descriptors));
    expect(visible.map((item) => item.moduleId)).not.toContain("pets");
    // Sin el permiso de la entrada, tampoco se muestra.
    expect(visible.every((item) => !item.permission || withoutPets.permissions.includes(item.permission))).toBe(true);
  });
});

describe("destinos declarados en los descriptores", () => {
  const inHousehold = (href: string) => `/h/$householdId${href}`;
  const routes = new Set(Object.keys(router.routesByPath));

  it("RF-NUC-66: cada acción rápida de la web tiene destino, el de su `href`, con su icono y su texto", async () => {
    const actions = webRegistry.descriptors.flatMap((descriptor) => descriptor.quickActions ?? []).filter((action) => !action.clients || action.clients.includes("web"));
    expect(Object.keys(QUICK_ACTION_ROUTES).toSorted()).toEqual(actions.map((action) => action.id).toSorted());
    const messages = await loadAppMessages("es", webRegistry.manifests.map((manifest) => manifest.messages));
    for (const action of actions) {
      const target = QUICK_ACTION_ROUTES[action.id];
      const query = new URLSearchParams(Object.entries(target?.search ?? {}).map(([key, value]) => [key, String(value)])).toString();
      expect(`${target?.to}${query ? `?${query}` : ""}`, action.id).toBe(inHousehold(action.href));
      expect(routes.has(String(target?.to)), action.id).toBe(true);
      expect(ICON_NAMES, action.id).toContain(action.icon);
      expect(typeof action.labelKey.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages), action.labelKey).toBe("string");
    }
  });

  it("RF-NUC-59: cada módulo con ajustes tiene su página en la web, y sus valores por defecto cumplen su esquema", () => {
    const configurable = webRegistry.descriptors.filter((descriptor) => descriptor.settings);
    expect(configurable.length).toBeGreaterThan(0);
    expect(Object.keys(MODULE_SETTINGS_ROUTES).toSorted()).toEqual(configurable.map((descriptor) => descriptor.id).toSorted());
    for (const { id, settings } of configurable) {
      expect(MODULE_SETTINGS_ROUTES[id], id).toBe(inHousehold(String(settings?.href)));
      expect(routes.has(String(MODULE_SETTINGS_ROUTES[id])), id).toBe(true);
      expect(settings?.schema.safeParse(settings.defaults).success, id).toBe(true);
    }
  });
});

describe("validateWebManifests", () => {
  const manifest = (overrides: Partial<WebModuleManifest> = {}): WebModuleManifest => ({
    descriptor: makeDescriptor("pets"),
    widgets: {},
    messages: noMessages,
    ...overrides,
  });

  it("acepta un manifiesto mínimo", () => {
    expect(validateWebManifests([manifest()])).toEqual([]);
  });

  it("detecta widgets que faltan y widgets no declarados", () => {
    const descriptor = makeDescriptor("pets", { dashboard: [{ id: "pets.upcoming", order: 1, size: "small" }] });
    expect(validateWebManifests([manifest({ descriptor })]).join("\n")).toContain("falta el componente del widget pets.upcoming");
    const extra = manifest({ widgets: { "pets.otro": async () => () => null } });
    expect(validateWebManifests([extra]).join("\n")).toContain("widget no declarado");
    expect(() => defineWebRegistry([extra])).toThrow();
  });
});

describe("mensajes bajo demanda", () => {
  it("al arrancar solo hay textos del núcleo; los de un módulo llegan al pedirlos y siguen al cambiar de idioma", async () => {
    const { ensureMessages, initMessages, messageStore } = await import("@/core/i18n");
    const lists = webRegistry.get("lists");
    if (!lists) throw new Error("falta el módulo lists");
    await initMessages("es");
    expect(Object.keys(messageStore.get().messages)).toContain("core");
    expect(messageStore.get().messages["lists"]).toBeUndefined();

    let notified = 0;
    const unsubscribe = messageStore.subscribe(() => (notified += 1));
    await ensureMessages([lists.messages]);
    await ensureMessages([lists.messages]);
    expect(notified).toBe(1);
    expect(messageStore.get().messages["lists"]).toBeDefined();
    expect(messageStore.get().messages["pets"]).toBeUndefined();

    await initMessages("en");
    expect(messageStore.get().locale).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(messageStore.get().messages["lists"]).toBeDefined();
    unsubscribe();
  });
});
