import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ActivityEntry } from "@fogarr/core/contract";
import { makeDescriptor } from "@fogarr/core/testing";
import { defineWebRegistry, type CoreWidget, type HouseholdView, type WidgetProps } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { Card } from "@/ui";
import { ActivityWidget } from "./activity-widget";
import { DashboardPage } from "./dashboard-page";

const noMessages = { es: async () => ({ default: {} }), gl: async () => ({ default: {} }), en: async () => ({ default: {} }) };
const emptyRegistry = defineWebRegistry([]);

const household: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "MEMBER" },
  modules: [],
  permissions: ["core.activity.read"],
};

function Fine({ title }: WidgetProps) {
  return <Card title={title}>todo bien</Card>;
}

const coreWidget = (name: string, order: number, load: CoreWidget["load"], size: CoreWidget["size"] = "small"): CoreWidget => ({ id: `core.${name}`, order, size, load });

function entry(n: number, ref: ActivityEntry["ref"] = null): ActivityEntry {
  return {
    id: `a${n}`,
    event: "core.member.joined",
    module: "core",
    actorKind: "user",
    actor: { memberId: "m1", displayName: "Ana" },
    summary: `Entrada ${n}`,
    ref,
    changes: null,
    createdAt: `2026-12-0${n}T10:00:00.000Z`,
  };
}

describe("RF-NUC-64 (b): cada widget, dentro de su propio límite de error y estado de carga", () => {
  it("si un widget falla al pintarse, el resto del panel se ve y el fallido ofrece reintentar", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let broken = true;
    function Flaky({ title }: WidgetProps) {
      if (broken) throw new Error("widget roto");
      return <Card title={title}>recuperado</Card>;
    }
    await renderWithApp(
      <DashboardPage
        household={household}
        registry={emptyRegistry}
        coreWidgets={[coreWidget("activity", 1, async () => Flaky), coreWidget("other", 2, async () => Fine)]}
      />,
    );
    const failed = await screen.findByRole("alert");
    expect(failed.textContent).toBe("No se ha podido cargar");
    const slots = screen.getByTestId("dashboard").querySelectorAll("[data-widget]");
    expect([...slots].map((slot) => slot.getAttribute("data-widget"))).toEqual(["core.activity", "core.other"]);
    expect(within(slots[1] as HTMLElement).getByText("todo bien")).toBeDefined();
    // El fallido conserva su título.
    expect(within(slots[0] as HTMLElement).getByRole("heading").textContent).toBe("Actividad reciente");

    broken = false;
    await userEvent.click(within(slots[0] as HTMLElement).getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText("recuperado")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    errors.mockRestore();
  });

  it("si falla la descarga del fragmento de un widget, reintentar la vuelve a pedir", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let attempts = 0;
    const load = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("fragmento no disponible");
      return Fine;
    };
    await renderWithApp(<DashboardPage household={household} registry={emptyRegistry} coreWidgets={[coreWidget("activity", 1, load)]} />);
    await userEvent.click(await screen.findByRole("button", { name: "Reintentar" }));
    expect(await screen.findByText("todo bien")).toBeDefined();
    expect(attempts).toBe(2);
    errors.mockRestore();
  });

  it("mientras un widget tarda muestra «Cargando…» en su hueco y los demás ya se ven", async () => {
    let finish: (component: typeof Fine) => void = () => undefined;
    const slow = () => new Promise<typeof Fine>((resolve) => (finish = resolve));
    await renderWithApp(
      <DashboardPage household={household} registry={emptyRegistry} coreWidgets={[coreWidget("activity", 1, slow), coreWidget("other", 2, async () => Fine)]} />,
    );
    expect(await screen.findByText("todo bien")).toBeDefined();
    expect(screen.getByTestId("widget-loading").textContent).toBe("Cargando…");
    finish(Fine);
    await waitFor(() => expect(screen.getAllByText("todo bien")).toHaveLength(2));
    expect(screen.queryByTestId("widget-loading")).toBeNull();
  });
});

describe("RF-NUC-64 (d): tamaños de los widgets", () => {
  it("`small` ocupa media anchura y `wide` la anchura completa", async () => {
    const descriptor = makeDescriptor("pets", {
      dashboard: [
        { id: "pets.a", order: 1, size: "small" },
        { id: "pets.b", order: 2, size: "wide" },
      ],
    });
    const registry = defineWebRegistry([{ descriptor, widgets: { "pets.a": async () => Fine, "pets.b": async () => Fine }, messages: noMessages }]);
    await renderWithApp(<DashboardPage household={{ ...household, modules: ["pets"] }} registry={registry} coreWidgets={[]} />);
    await screen.findAllByText("todo bien");
    const grid = screen.getByTestId("dashboard");
    expect(grid.className).toContain("grid-cols-2");
    expect(grid.querySelector('[data-widget="pets.a"]')?.className).toBe("col-span-1");
    expect(grid.querySelector('[data-widget="pets.b"]')?.className).toBe("col-span-2");
    expect(screen.queryByTestId("dashboard-empty")).toBeNull();
  });
});

describe("RF-NUC-64 (e): con todos los módulos desactivados", () => {
  it("el panel explica que no hay módulos activos y sigue pintando los widgets del núcleo", async () => {
    await renderWithApp(<DashboardPage household={household} registry={emptyRegistry} coreWidgets={[coreWidget("activity", 1, async () => Fine)]} />);
    expect(screen.getByRole("heading", { name: "Este hogar no tiene ningún módulo activo" })).toBeDefined();
    // Sin permiso para gestionar módulos no hay enlace a «Módulos» (con él, lo cubre la prueba e2e).
    expect(screen.getByTestId("dashboard-empty").textContent).toContain("Pide a quien administra el hogar");
    expect(screen.queryByRole("link", { name: "Módulos" })).toBeNull();
    expect(await screen.findByText("todo bien")).toBeDefined();
  });
});

describe("RF-NUC-64 (a) (solo «Actividad reciente»): widget del núcleo", () => {
  const props: WidgetProps = { householdId: "h1", widgetId: "core.activity", title: "Actividad reciente" };

  it("muestra las 5 últimas entradas de la actividad del hogar", async () => {
    const requests: string[] = [];
    await renderWithApp(<ActivityWidget {...props} />, {
      fetch: async (request) => {
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.pathname}${url.search}`);
        return Response.json({ items: [1, 2, 3, 4, 5, 6].map((n) => entry(n)), nextCursor: null });
      },
    });
    const items = within(await screen.findByTestId("activity-list")).getAllByRole("listitem");
    expect(items.map((item) => item.querySelector("p")?.textContent)).toEqual(["Entrada 1", "Entrada 2", "Entrada 3", "Entrada 4", "Entrada 5"]);
    expect(items[0]?.textContent).toContain("Ana");
    expect(requests).toEqual(["GET /api/v1/households/h1/activity?limit=5"]);
  });

  it("sin actividad lo dice; si la consulta falla, «No se ha podido cargar» con reintento", async () => {
    let calls = 0;
    await renderWithApp(<ActivityWidget {...props} />, {
      fetch: async () => {
        calls += 1;
        return calls === 1 ? new Response(null, { status: 500 }) : Response.json({ items: [], nextCursor: null });
      },
    });
    expect((await screen.findByRole("alert")).textContent).toBe("No se ha podido cargar");
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect((await screen.findByTestId("activity-empty")).textContent).toBe("Todavía no hay actividad");
  });

  it("RF-NUC-164 (uso en la web): enlaza la entrada a su entidad solo si el servidor la resuelve", async () => {
    const member = { moduleId: "core", entityType: "member", entityId: "m2" };
    const gone = { moduleId: "pets", entityType: "pet", entityId: "p9" };
    const bodies: unknown[] = [];
    await renderWithApp(<ActivityWidget {...props} />, {
      fetch: async (request) => {
        if (request.method === "POST") {
          bodies.push(await request.json());
          return Response.json({ items: [{ ref: member, title: "Berta", icon: "User", href: "/h/h1/settings/members" }], nextCursor: null });
        }
        return Response.json({ items: [entry(1, member), entry(2, gone), entry(3, member), entry(4)], nextCursor: null });
      },
    });
    const list = await screen.findByTestId("activity-list");
    const link = await within(list).findAllByRole("link");
    expect(screen.getByRole("link", { name: "Ver toda la actividad" }).getAttribute("href")).toBe("/h/h1/activity");
    expect(link.map((item) => [item.textContent, item.getAttribute("href")])).toEqual([
      ["Entrada 1", "/h/h1/settings/members"],
      ["Entrada 3", "/h/h1/settings/members"],
    ]);
    // Una sola petición, sin referencias repetidas; lo que no vuelve se queda sin enlace.
    expect(bodies).toEqual([{ refs: [member, gone] }]);
    expect(screen.getByText("Entrada 2").closest("a")).toBeNull();
  });
});
