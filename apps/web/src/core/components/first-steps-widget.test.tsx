import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HouseholdDetail } from "@fogarr/core/contract";
import { defineWebRegistry, toHouseholdView, type HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { CORE_WIDGETS } from "./core-widgets";
import { DashboardPage } from "./dashboard-page";
import { FirstStepsWidget } from "./first-steps-widget";

const mocks = vi.hoisted(() => ({ invalidate: vi.fn(async () => undefined) }));

// Sin enrutador: `Link` como enlace e `invalidate` espiado.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ to, params, children }: { to: string; params?: { householdId?: string }; children: ReactNode }) => (
    <a href={to.replace("$householdId", params?.householdId ?? "")}>{children}</a>
  ),
  useRouter: () => mocks,
}));

beforeEach(() => vi.clearAllMocks());

interface Step {
  id: string;
  done: boolean;
}

/** Servidor de mentira: guarda si la tarjeta está abierta y cuenta los cierres. */
function server(steps: Step[], { closeStatus = 200, open = true } = {}) {
  const state = { open, closeStatus, closes: 0 };
  const fetch = async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/api/v1/households/h1/first-steps/close") {
      state.closes += 1;
      if (state.closeStatus !== 200) return new Response(null, { status: state.closeStatus });
      state.open = false;
    } else if (pathname !== "/api/v1/households/h1/first-steps") {
      return new Response(null, { status: 503 });
    }
    return Response.json({ open: state.open, steps });
  };
  return { state, fetch };
}

const widget = <FirstStepsWidget householdId="h1" widgetId="core.firstSteps" title="Primeros pasos" />;
const pending: Step[] = [
  { id: "invite", done: false },
  { id: "pairDevice", done: false },
];

describe("RF-NUC-04 (sin notificaciones): tarjeta «Primeros pasos»", () => {
  it("enseña los pasos en el orden de la API, con su enlace, e ignora uno que no conoce", async () => {
    const { fetch } = server([{ id: "pairDevice", done: false }, { id: "notifications", done: false }, { id: "invite", done: false }]);
    await renderWithApp(widget, { fetch });
    const links = await screen.findAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Empareja tu móvil", "/account/devices"],
      ["Invita a quien vive contigo", "/h/h1/settings/invites"],
    ]);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText(/todavía no está en las tiendas/)).toBeDefined();
  });

  it("un paso hecho lo dice con texto y pierde el enlace; la tarjeta sigue abierta", async () => {
    const { fetch, state } = server([{ id: "invite", done: true }, { id: "pairDevice", done: false }]);
    await renderWithApp(widget, { fetch });
    const [invite, pair] = await screen.findAllByRole("listitem");
    expect(invite?.textContent).toBe("Invita a quien vive contigo· Hecho");
    expect(within(invite as HTMLElement).queryByRole("link")).toBeNull();
    expect(within(pair as HTMLElement).getByRole("link")).toBeDefined();
    expect(pair?.textContent).not.toContain("Hecho");
    expect(state.closes).toBe(0);
  });

  it("«No volver a mostrar» la cierra en el servidor y vuelve a cargar la vista del hogar", async () => {
    const { fetch, state } = server(pending);
    await renderWithApp(widget, { fetch });
    await userEvent.click(await screen.findByRole("button", { name: "No volver a mostrar" }));
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalledTimes(1));
    expect(state).toMatchObject({ open: false, closes: 1 });
    expect(screen.queryByRole("heading", { name: "Primeros pasos" })).toBeNull();
  });

  it("si descartarla falla, lo dice, la tarjeta sigue y se puede repetir", async () => {
    const { fetch, state } = server(pending, { closeStatus: 500 });
    await renderWithApp(widget, { fetch });
    await userEvent.click(await screen.findByRole("button", { name: "No volver a mostrar" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No se ha podido quitar esta tarjeta. Inténtalo de nuevo");
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(mocks.invalidate).not.toHaveBeenCalled();
    state.closeStatus = 200;
    await userEvent.click(screen.getByRole("button", { name: "No volver a mostrar" }));
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["todos los pasos conocidos hechos", [{ id: "invite", done: true }, { id: "pairDevice", done: true }, { id: "notifications", done: false }]],
    ["ningún paso", []],
  ])("con %s se cierra sola una vez, sin pintar nada", async (_case, steps) => {
    const { fetch, state } = server(steps);
    // El modo estricto ejecuta dos veces los efectos: aun así, un solo cierre.
    await renderWithApp(<StrictMode>{widget}</StrictMode>, { fetch });
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalledTimes(1));
    expect(state.closes).toBe(1);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("si el cierre automático falla, no lo repite ni enseña un error", async () => {
    const { fetch, state } = server([{ id: "invite", done: true }], { closeStatus: 500 });
    await renderWithApp(widget, { fetch });
    await waitFor(() => expect(state.closes).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.closes).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  it("si ya se cerró en otra pestaña, no se pinta ni se vuelve a cerrar", async () => {
    const { fetch, state } = server(pending, { open: false });
    await renderWithApp(widget, { fetch });
    await waitFor(() => expect(screen.queryByTestId("widget-loading")).toBeNull());
    expect(screen.queryByRole("heading")).toBeNull();
    expect(state.closes).toBe(0);
  });
});

describe("RF-NUC-04 (sin notificaciones), RF-NUC-64 (a): cuándo sale en el panel", () => {
  const detail: HouseholdDetail = {
    id: "h1",
    name: "Casa",
    type: "HOME",
    status: "ACTIVE",
    currency: "EUR",
    timezone: "Europe/Madrid",
    locale: "es",
    icon: null,
    member: { id: "m1", displayName: "Ana", role: "OWNER" },
    modules: [],
    permissions: ["core.household.read"],
  };
  const slots = () => [...screen.getByTestId("dashboard").querySelectorAll("[data-widget]")].map((slot) => slot.getAttribute("data-widget"));
  const panel = (household: HouseholdView) => <DashboardPage household={household} registry={defineWebRegistry([])} coreWidgets={CORE_WIDGETS} />;

  it("abierta, va la primera y a lo ancho", async () => {
    const { fetch } = server(pending);
    const view = toHouseholdView({ ...detail, permissions: ["core.household.read", "core.calendar.read"], firstSteps: true });
    await renderWithApp(panel(view), { fetch });
    expect(slots()).toEqual(["core.firstSteps", "core.upcoming"]);
    expect(screen.getByTestId("dashboard").firstElementChild?.getAttribute("data-size")).toBe("wide");
    expect(await screen.findByRole("heading", { name: "Primeros pasos" })).toBeDefined();
  });

  it.each([[false], [undefined]])("cerrada (%s), no deja ni el hueco ni pide sus datos", async (firstSteps) => {
    const requests: string[] = [];
    await renderWithApp(panel(toHouseholdView({ ...detail, ...(firstSteps === undefined ? {} : { firstSteps }) })), {
      fetch: (request) => {
        requests.push(request.url);
        return new Response(null, { status: 503 });
      },
    });
    expect(slots()).toEqual([]);
    expect(screen.queryByText("Primeros pasos")).toBeNull();
    expect(requests).toEqual([]);
  });
});
