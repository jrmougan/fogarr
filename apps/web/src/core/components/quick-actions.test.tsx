import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useQuickActionRepeat, type HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { HouseholdShell } from "./household-shell";

// El botón «+» en la carcasa de verdad, con los descriptores y los textos de verdad. jsdom no
// implementa `showModal`: lo de dentro de la hoja se busca con `hidden`; el foco, Escape y las
// medidas se prueban en `e2e/core/quick-actions.spec.ts`.

const location = vi.hoisted(() => ({ pathname: "/h/h1" }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, search, children, onClick, activeOptions: _active, ...rest }: { to: string; params?: Record<string, string>; search?: Record<string, unknown>; children: ReactNode; onClick?: () => void; activeOptions?: unknown }) => (
    <a
      href={to.replace(/\$(\w+)/g, (_, key: string) => params?.[key] ?? "") + (search && Object.keys(search).length > 0 ? `?${new URLSearchParams(search as Record<string, string>).toString()}` : "")}
      onClick={(event) => {
        event.preventDefault();
        onClick?.();
      }}
      {...rest}
    >
      {children}
    </a>
  ),
  useLocation: ({ select }: { select(value: typeof location): string }) => select(location),
  useMatches: () => false,
  useNavigate: () => () => undefined,
  useRouteContext: () => false,
  useRouter: () => ({ history: { push: () => undefined }, invalidate: async () => undefined }),
}));

const PERMISSIONS = webRegistry.descriptors.flatMap((descriptor) => descriptor.permissions.map((permission) => permission.key));
const household = (overrides: Partial<HouseholdView> = {}): HouseholdView => ({
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: webRegistry.descriptors.map((descriptor) => descriptor.id),
  permissions: PERMISSIONS,
  ...overrides,
});

const repeated = vi.fn();
/** La pantalla abierta: atiende su acción cuando se elige otra vez. */
function Screen() {
  useQuickActionRepeat("lists.addItem", () => repeated("lists.addItem"));
  useQuickActionRepeat("maintenance.newTask", () => repeated("maintenance.newTask"));
  return "contenido";
}

/** `meta`: lo que contesta el servidor sobre la lectura de tickets; `null`, todavía nada. */
async function show(view: HouseholdView, meta: { ocr: boolean } | null = { ocr: true }) {
  const reads: string[] = [];
  function Stage() {
    const [, repaint] = useState(0);
    return (
      <>
        <button type="button" onClick={() => repaint((count) => count + 1)}>
          repintar
        </button>
        <HouseholdShell household={view} registry={webRegistry}>
          <Screen />
        </HouseholdShell>
      </>
    );
  }
  const result = await renderWithApp(
    <Stage />,
    {
      fetch: (request) => {
        const { pathname } = new URL(request.url);
        reads.push(pathname);
        if (pathname !== "/api/v1/meta") return new Response(null, { status: 503 });
        return meta ? Response.json({ features: meta }) : new Promise<Response>(() => undefined);
      },
    },
  );
  await waitFor(() => expect(reads).toContain("/api/v1/meta"));
  return result;
}
const open = async (testId = "nav-quick") => userEvent.click(screen.getByTestId(testId));
const actions = () => [...screen.getByTestId("quick-actions-sheet").querySelectorAll("[data-action]")].map((link) => link.getAttribute("data-action"));

beforeEach(() => {
  location.pathname = "/h/h1";
  repeated.mockClear();
});

describe("RF-NUC-66: botón «+» de la web", () => {
  it("RF-NUC-66: abre una hoja con las acciones de los módulos, cada una con su nombre y su destino", async () => {
    await show(household());
    expect(actions()).toEqual([]);
    await open();
    expect(screen.getByRole("heading", { name: "¿Qué quieres añadir?", hidden: true })).toBeTruthy();
    await waitFor(() => expect(actions()).toHaveLength(5));
    const links = [...screen.getByTestId("quick-actions-sheet").querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")]);
    expect(links).toEqual([
      ["Nuevo gasto", "/h/h1/expenses/new"],
      ["Escanear ticket", "/h/h1/expenses/new?scan=1"],
      ["Añadir a la lista", "/h/h1/lists/add"],
      ["Nuevo repostaje", "/h/h1/vehicles/refuel"],
      ["Nueva tarea", "/h/h1/maintenance/tasks/new"],
    ]);
  });

  it("RF-NUC-66: está en la barra inferior, justo antes de «Más», y al principio de la barra lateral, con nombre para un lector de pantalla", async () => {
    await show(household());
    const bar = [...screen.getByTestId("nav-bottom").querySelectorAll("a, button")];
    expect(bar.slice(-2).map((control) => control.getAttribute("data-testid"))).toEqual(["nav-quick", "nav-more"]);
    expect(screen.getByTestId("nav-quick").getAttribute("aria-label")).toBe("Añadir");
    expect(screen.getByTestId("nav-sidebar").querySelector("a, button")).toBe(screen.getByTestId("nav-quick-sidebar"));
    await open("nav-quick-sidebar");
    expect(screen.getByTestId("nav-quick-sidebar").getAttribute("aria-expanded")).toBe("true");
    expect(actions()).toContain("lists.addItem");
  });

  it("RF-NUC-66 (b): «Escanear ticket» no sale si la instancia no lee tickets, ni mientras no se sabe", async () => {
    const view = await show(household(), null);
    await open();
    expect(actions()).toEqual(["expenses.newExpense", "lists.addItem", "vehicles.newRefuel", "maintenance.newTask"]);
    view.unmount();
    await show(household(), { ocr: false });
    await open();
    expect(actions()).not.toContain("expenses.scanReceipt");
  });

  it("RF-NUC-66 (a): solo lo de módulos activos y con permiso; saldando cuentas, sin gastos", async () => {
    await show(household({ modules: ["expenses", "lists", "maintenance"], permissions: PERMISSIONS.filter((key) => key !== "maintenance.task.create"), status: "SETTLING" }));
    await open();
    expect(actions()).toEqual(["lists.addItem"]);
  });

  it("RF-NUC-66 (c): sin ninguna acción no hay botón: hogar archivado o sin módulos que ofrezcan algo", async () => {
    for (const overrides of [{ status: "ARCHIVED" }, { modules: ["pets"] }, { permissions: [] }]) {
      const view = await show(household(overrides));
      expect(screen.queryByTestId("nav-quick")).toBeNull();
      expect(screen.queryByTestId("nav-quick-sidebar")).toBeNull();
      // «Más» sigue en su sitio.
      expect(screen.getByTestId("nav-more")).toBeTruthy();
      view.unmount();
    }
  });

  it("RF-NUC-66 (e): elegir la acción de la pantalla ya abierta avisa a esa pantalla; las demás solo navegan", async () => {
    location.pathname = "/h/h1/lists/add";
    await show(household());
    await open();
    await userEvent.click(screen.getByText("Nueva tarea"));
    expect(repeated).not.toHaveBeenCalled();
    await open();
    await userEvent.click(screen.getByText("Añadir a la lista"));
    expect(repeated.mock.calls).toEqual([["lists.addItem"]]);
    expect(actions()).toEqual([]);
  });

  it("RF-NUC-66: la hoja se cierra al elegir y al cambiar de ruta, y no se mezcla con «Más»", async () => {
    await show(household());
    await open();
    await userEvent.click(screen.getByText("Nueva tarea"));
    expect(actions()).toEqual([]);
    await open();
    expect(actions()).not.toEqual([]);
    expect(screen.queryByTestId("more-settings")).toBeNull();
    // «Atrás» cambia la ruta sin pasar por la hoja.
    location.pathname = "/h/h1/lists";
    await userEvent.click(screen.getByText("repintar"));
    expect(actions()).toEqual([]);
  });
});
