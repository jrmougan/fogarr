import { screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { SettingsModulesPage } from "./settings-modules-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children, ...rest }: { to: string; params: Record<string, string>; children: ReactNode }) => (
    <a href={to.replace(/\$(\w+)/g, (_, key: string) => params[key] ?? "")} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ invalidate: async () => undefined }),
}));

const SETTINGS = webRegistry.descriptors.flatMap((descriptor) => (descriptor.settings ? [descriptor.settings.permission] : []));

async function show(enabled: readonly string[], permissions: readonly string[] = SETTINGS) {
  const household: HouseholdView = {
    id: "h1",
    name: "Casa",
    type: "HOME",
    status: "ACTIVE",
    icon: null,
    timezone: "Europe/Madrid",
    member: { id: "m1", displayName: "Ana", role: "OWNER" },
    modules: enabled,
    permissions,
  };
  const items = webRegistry.descriptors.map(({ id }) => ({ id, enabled: enabled.includes(id), allowed: true }));
  await renderWithApp(<SettingsModulesPage household={household} registry={webRegistry} />, { fetch: () => Response.json({ items, nextCursor: null }) });
  await screen.findByRole("switch", { name: /Listas/ });
  return screen.queryAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]);
}

describe("RF-NUC-59 (web): enlace a los ajustes de cada módulo", () => {
  it("RF-NUC-59: lo llevan los módulos activos que tienen ajustes; Listas no tiene", async () => {
    expect(await show(["expenses", "lists", "vehicles", "maintenance"])).toEqual([
      ["Ajustes de Gastos", "/h/h1/expenses/settings"],
      ["Ajustes de Vehículos", "/h/h1/vehicles/settings"],
      ["Ajustes de Mantenimiento", "/h/h1/maintenance/settings"],
    ]);
  });

  it("RF-NUC-59: sin el permiso que pide el módulo, no hay enlace", async () => {
    expect(await show(["expenses", "pets"], ["pets.settings.manage"])).toEqual([["Ajustes de Mascotas", "/h/h1/pets/settings"]]);
  });
});
