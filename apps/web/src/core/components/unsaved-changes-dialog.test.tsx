import { createBrowserHistory, createRootRoute, createRoute, createRouter, Link, Outlet, RouterProvider } from "@tanstack/react-router";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import type { MemberPreferences } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { CustomizePage } from "./customize-page";

// La página de personalizar con un enrutador de verdad: lo que se prueba es si deja salir.

const base: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "MEMBER" },
  modules: ["expenses", "lists"],
  permissions: webRegistry.descriptors.flatMap((descriptor) => descriptor.permissions.map((permission) => permission.key)),
  preferences: { dashboard: null, bar: null },
};

async function show(respond?: () => Promise<Response>) {
  function Customize() {
    const [preferences, setPreferences] = useState<MemberPreferences>({ dashboard: null, bar: null });
    keep = setPreferences;
    return <CustomizePage household={{ ...base, preferences }} registry={webRegistry} />;
  }
  let keep: (preferences: MemberPreferences) => void = () => undefined;
  const root = createRootRoute({
    component: () => (
      <>
        <Link to={"/other" as never}>Otra pantalla</Link>
        <Outlet />
      </>
    ),
  });
  const routes = [
    createRoute({ getParentRoute: () => root, path: "/customize", component: Customize }),
    createRoute({ getParentRoute: () => root, path: "/other", component: () => <p>destino</p> }),
  ];
  // El historial del navegador, no el de memoria: es el que atiende a `beforeunload`.
  window.history.replaceState(null, "", "/customize");
  const history = createBrowserHistory();
  const router = createRouter({ routeTree: root.addChildren(routes), history });
  await renderWithApp(<RouterProvider router={router as never} />, {
    fetch: async (request) => {
      const stored = { dashboard: null, bar: null, ...((await request.json()) as Partial<MemberPreferences>) };
      const failure = await respond?.();
      if (failure && !failure.ok) return failure;
      keep(stored);
      return Response.json(stored);
    },
  });
  await screen.findByTestId("customize");
  return { router, path: () => router.state.location.pathname };
}

const toggle = () => userEvent.click(screen.getByRole("switch", { name: "Mostrar «Saldo»" }));
const leave = () => userEvent.click(screen.getByRole("link", { name: "Otra pantalla", hidden: true }));
const question = () => screen.findByRole("dialog", { name: "¿Salir sin guardar?" });
/** Si al cerrar o recargar la pestaña el navegador preguntaría. */
function asksOnUnload(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeAll(() => {
  // jsdom no implementa `<dialog>`.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

describe("salir de personalizar con cambios sin guardar", () => {
  it("RF-NUC-65 (g): sin cambios, o deshechos a mano, se sale sin preguntar", async () => {
    const { path } = await show();
    expect(asksOnUnload()).toBe(false);
    await toggle();
    expect(asksOnUnload()).toBe(true);
    await toggle();
    expect(asksOnUnload()).toBe(false);
    await leave();
    expect(await screen.findByText("destino")).toBeTruthy();
    expect(path()).toBe("/other");
  });

  it("RF-NUC-65 (g): con cambios pregunta; «Seguir aquí» los conserva y «Salir sin guardar» lleva a donde se iba", async () => {
    const { path } = await show();
    await toggle();
    await leave();
    await question();
    await userEvent.click(screen.getByRole("button", { name: "Seguir aquí" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(path()).toBe("/customize");
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Mostrar «Saldo»" }).checked).toBe(false);
    await leave();
    await question();
    await userEvent.click(screen.getByRole("button", { name: "Salir sin guardar" }));
    expect(await screen.findByText("destino")).toBeTruthy();
    expect(asksOnUnload()).toBe(false);
  });

  it("RF-NUC-65 (g): guardado, se sale sin preguntar; si guardar falla, sigue preguntando", async () => {
    let fail = true;
    await show(async () => new Response(null, { status: fail ? 503 : 200 }));
    await toggle();
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await screen.findByRole("alert");
    expect(asksOnUnload()).toBe(true);
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(screen.getByTestId("customize-saved").textContent).toBe("Panel guardado"));
    expect(asksOnUnload()).toBe(false);
    await leave();
    expect(await screen.findByText("destino")).toBeTruthy();
  });

  it("RF-NUC-65 (g): si termina de guardarse con la pregunta abierta, sale sin esperar respuesta", async () => {
    let finish: (response: Response) => void = () => undefined;
    await show(() => new Promise((resolve) => (finish = resolve)));
    await toggle();
    await userEvent.click(screen.getByRole("button", { name: "Guardar" }));
    await leave();
    await question();
    await act(async () => finish(new Response(null, { status: 200 })));
    expect(await screen.findByText("destino")).toBeTruthy();
  });

  it("RF-NUC-65 (g): una sesión que se cierra no espera a la respuesta", async () => {
    const { router, path } = await show();
    await toggle();
    await act(async () => router.navigate({ to: "/other" as never, ignoreBlocker: true }));
    expect(path()).toBe("/other");
  });
});
