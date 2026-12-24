import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemberPreferences } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { CustomizePage } from "./customize-page";
import { DashboardPage } from "./dashboard-page";

const router = vi.hoisted(() => ({ invalidate: vi.fn(async () => undefined) }));
vi.mock("@tanstack/react-router", async (original) => ({ ...(await original<typeof import("@tanstack/react-router")>()), useRouter: () => router, useBlocker: () => ({ status: "idle" }) }));

const allPermissions = [...webRegistry.descriptors.flatMap((descriptor) => descriptor.permissions.map((permission) => permission.key)), "core.calendar.read", "core.activity.read"];
const NONE: MemberPreferences = { dashboard: null, bar: null };
/** Con solo Gastos y Listas: el panel original de esta prueba. */
const ORIGINAL = ["core.upcoming", "expenses.balance", "expenses.pendingSettlements", "expenses.monthSummary", "expenses.recent", "lists.overview", "core.activity"];

const base: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "MEMBER" },
  modules: ["expenses", "lists"],
  permissions: allPermissions,
  preferences: NONE,
};

/** Pinta la página como la ruta: tras guardar, `router.invalidate()` trae el hogar con lo guardado. */
async function show(change: Partial<HouseholdView> = {}, respond: () => Response | null = () => null) {
  const sent: Array<Record<string, unknown>> = [];
  let stored: MemberPreferences = change.preferences ?? NONE;
  function Route() {
    const [preferences, setPreferences] = useState(stored);
    router.invalidate.mockImplementation(async () => {
      setPreferences(stored);
      return undefined;
    });
    return <CustomizePage household={{ ...base, ...change, preferences }} registry={webRegistry} />;
  }
  await renderWithApp(<Route />, {
    fetch: async (request) => {
      expect(`${request.method} ${new URL(request.url).pathname}`).toBe("PUT /api/v1/households/h1/members/m1/preferences");
      const input = (await request.json()) as Partial<MemberPreferences>;
      sent.push(input);
      const failure = respond();
      if (failure) return failure;
      stored = { ...stored, ...input };
      return Response.json(stored);
    },
  });
  return { sent, stored: () => stored };
}

const rows = () => screen.getAllByRole("listitem").map((row) => row.getAttribute("data-customize-widget"));
const button = (name: string) => screen.getByRole("button", { name });
const slot = (position: number) => screen.getByLabelText<HTMLSelectElement>(`Hueco ${position}`);
const slots = () => screen.getAllByRole<HTMLSelectElement>("combobox").map((select) => select.value);
const save = async () => {
  await userEvent.click(button("Guardar"));
  await waitFor(() => expect(screen.getByTestId("customize-saved").textContent).toBe("Panel guardado"));
};

beforeAll(() => {
  // jsdom no implementa `<dialog>`.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});
beforeEach(() => vi.clearAllMocks());

describe("bloques del panel", () => {
  it("RF-NUC-65 (web): sin nada guardado salen todos a la vista, en el orden original; ocultar uno envía solo el panel", async () => {
    const { sent } = await show();
    expect(rows()).toEqual(ORIGINAL);
    expect(screen.getAllByRole("switch").every((item) => (item as HTMLInputElement).checked)).toBe(true);
    await userEvent.click(screen.getByRole("switch", { name: "Mostrar «Resumen del mes»" }));
    await save();
    expect(sent).toEqual([{ dashboard: { order: ORIGINAL, hidden: ["expenses.monthSummary"] } }]);
    expect(router.invalidate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Mostrar «Resumen del mes»" }).checked).toBe(false);
  });

  it("RF-NUC-65 (web, teclado): el foco sigue en el bloque movido, también en los extremos, y se anuncia su puesto", async () => {
    await show();
    const up = button("Subir «Saldo»");
    act(() => up.focus());
    await userEvent.keyboard("{Enter}");
    expect(rows().slice(0, 2)).toEqual(["expenses.balance", "core.upcoming"]);
    // Ha llegado arriba: el botón lo dice, conserva el foco y ya no hace nada.
    expect(document.activeElement).toBe(button("Subir «Saldo»"));
    expect(button("Subir «Saldo»").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("customize-moved").textContent).toBe("«Saldo» está ahora en el puesto 1 de 7");
    await userEvent.keyboard("{Enter}");
    expect(rows()[0]).toBe("expenses.balance");

    act(() => button("Bajar «Saldo»").focus());
    for (let press = 0; press < 8; press += 1) await userEvent.keyboard(" ");
    expect(rows().at(-1)).toBe("expenses.balance");
    expect(document.activeElement).toBe(button("Bajar «Saldo»"));
    expect(button("Bajar «Saldo»").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("customize-moved").textContent).toBe("«Saldo» está ahora en el puesto 7 de 7");
  });

  it("RF-NUC-65 (web): lo guardado de un módulo que ahora no se ve no aparece, y al guardar conserva su sitio y su estado", async () => {
    const saved = { order: ["pets.today", "lists.overview", "vehicles.upcoming", "core.upcoming"], hidden: ["vehicles.upcoming"] };
    const { sent } = await show({ preferences: { dashboard: saved, bar: null } });
    expect(rows()).not.toContain("pets.today");
    expect(rows()).not.toContain("vehicles.upcoming");
    await userEvent.click(screen.getByRole("switch", { name: "Mostrar «Listas»" }));
    await save();
    const dashboard = sent[0]?.["dashboard"] as { order: string[]; hidden: string[] };
    expect(dashboard.order[0]).toBe("pets.today");
    expect(dashboard.order.indexOf("vehicles.upcoming")).toBe(dashboard.order.indexOf("lists.overview") + 1);
    expect([...dashboard.hidden].sort()).toEqual(["lists.overview", "vehicles.upcoming"]);
  });

  it("RF-NUC-65 (web): deshacer lo cambiado y guardar no envía nada", async () => {
    const { sent } = await show();
    await userEvent.click(button("Bajar «Saldo»"));
    await userEvent.click(button("Subir «Saldo»"));
    await save();
    expect(sent).toEqual([]);
  });

  it("RF-NUC-65 (web): también con el hogar archivado", async () => {
    const { sent } = await show({ status: "ARCHIVED" });
    await userEvent.click(button("Bajar «Saldo»"));
    await save();
    expect(sent).toHaveLength(1);
  });

  it("RF-NUC-65 (web): si falla, se explica y lo cambiado sigue ahí para reintentar", async () => {
    let failing = true;
    const { sent } = await show({}, () => (failing ? new Response(null, { status: 503 }) : null));
    await userEvent.click(button("Bajar «Saldo»"));
    await userEvent.click(button("Guardar"));
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
    expect(screen.getByTestId("customize-saved").textContent).toBe("");
    expect(rows().indexOf("expenses.balance")).toBe(2);
    failing = false;
    await save();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("barra inferior", () => {
  const all = webRegistry.descriptors.map((descriptor) => descriptor.id);

  it("RF-NUC-65 (web, barra): elegir uno que ya está en otro hueco los intercambia; uno nuevo sustituye; envía solo la barra", async () => {
    const { sent } = await show({ modules: all });
    expect(slots()).toEqual(["expenses", "lists", "pets"]);
    await userEvent.selectOptions(slot(1), "pets");
    expect(slots()).toEqual(["pets", "lists", "expenses"]);
    await userEvent.selectOptions(slot(2), "Vehículos");
    expect(slots()).toEqual(["pets", "vehicles", "expenses"]);
    await save();
    expect(sent).toEqual([{ bar: ["pets", "vehicles", "expenses"] }]);
    expect(slots()).toEqual(["pets", "vehicles", "expenses"]);
  });

  it("RF-NUC-65 (web, barra): con menos de tres módulos hay menos huecos, y lo elegido que no se ve no se pierde; sin módulos no sale", async () => {
    const { sent } = await show({ preferences: { dashboard: null, bar: ["vehicles", "expenses", "lists"] } });
    expect(slots()).toEqual(["expenses", "lists"]);
    await userEvent.selectOptions(slot(1), "lists");
    expect(slots()).toEqual(["lists", "expenses"]);
    await save();
    expect(sent).toEqual([{ bar: ["vehicles", "lists", "expenses"] }]);
  });

  it("RF-NUC-65 (web, barra): sin ningún módulo no hay huecos que elegir", async () => {
    await show({ modules: [] });
    expect(rows()).toEqual(["core.upcoming", "core.activity"]);
    expect(screen.queryAllByRole("combobox")).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Barra inferior" })).toBeNull();
  });
});

describe("volver al original", () => {
  const preferences: MemberPreferences = { dashboard: { order: ["core.activity", "core.upcoming"], hidden: ["expenses.balance"] }, bar: ["lists", "expenses"] };

  it("RF-NUC-65 (web, volver): se confirma, envía los dos a null y descarta lo que estaba a medias", async () => {
    const { sent } = await show({ preferences });
    expect(rows()[0]).toBe("core.activity");
    await userEvent.click(screen.getByRole("switch", { name: "Mostrar «Listas»" }));
    await userEvent.click(button("Volver al panel original"));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(sent).toEqual([]);
    await userEvent.click(button("Volver al panel original"));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Volver al panel original" }));
    await waitFor(() => expect(screen.getByTestId("customize-saved").textContent).toBe("Panel guardado"));
    expect(sent).toEqual([{ dashboard: null, bar: null }]);
    expect(rows()).toEqual(ORIGINAL);
    expect(screen.getAllByRole("switch").every((item) => (item as HTMLInputElement).checked)).toBe(true);
    expect(slots()).toEqual(["expenses", "lists"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("el panel con lo elegido", () => {
  const coreWidgets = ["upcoming", "activity"].map((name, order) => ({ id: `core.${name}`, order, size: "small" as const, load: async () => () => <p>contenido</p> }));
  const painted = () => [...screen.getByTestId("dashboard").querySelectorAll("[data-widget]")].map((item) => item.getAttribute("data-widget"));

  it("RF-NUC-65 (web, panel): pinta en el orden elegido y sin lo oculto, con un enlace a personalizar", async () => {
    const view = (dashboard: MemberPreferences["dashboard"]) => ({ ...base, modules: [], preferences: { dashboard, bar: null } });
    await renderWithApp(<DashboardPage household={view({ order: ["core.activity", "core.upcoming"], hidden: [] })} registry={webRegistry} coreWidgets={coreWidgets} />);
    expect(painted()).toEqual(["core.activity", "core.upcoming"]);
    expect(await screen.findAllByText("contenido")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Personalizar" }).getAttribute("href")).toBe("/h/h1/customize");
    expect(screen.queryByTestId("dashboard-all-hidden")).toBeNull();
  });

  it("RF-NUC-65 (web, panel): con todo oculto lo dice y enlaza a personalizar", async () => {
    const preferences: MemberPreferences = { dashboard: { order: [], hidden: ["core.activity", "core.upcoming"] }, bar: null };
    await renderWithApp(<DashboardPage household={{ ...base, modules: [], preferences }} registry={webRegistry} coreWidgets={coreWidgets} />);
    expect(painted()).toEqual([]);
    expect(screen.getByTestId("dashboard-all-hidden").textContent).toBe("Has ocultado todos los bloques del panel");
    expect(screen.getAllByRole("link", { name: "Personalizar" })).toHaveLength(1);
  });
});
