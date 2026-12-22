import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@fogarr/core/contract";
import { webRegistry } from "@/modules/registry";

// La guarda de `/admin` con el árbol de rutas REAL y un `fetch` de prueba.
const server = vi.hoisted(() => {
  const state = { admin: true, requests: [] as string[] };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL((input instanceof Request ? input : new Request(input, init)).url).pathname.replace("/api/v1", "");
    state.requests.push(path);
    if (path === "/setup") return reply({ required: false });
    if (path === "/me") return reply({ id: "u1", name: "Ana", email: "ana@fogarr.test", image: null, locale: null, isInstanceAdmin: state.admin, households: [] } satisfies Me);
    if (!state.admin) return reply({ defined: true, code: "NOT_FOUND", status: 404, message: "No se ha encontrado" }, 404);
    if (path === "/admin/users") return reply({ items: [], nextCursor: null });
    if (path === "/admin/users/nadie") return reply({ defined: true, code: "NOT_FOUND", status: 404, message: "No se ha encontrado" }, 404);
    return reply({ checkedAt: "2026-12-22T10:00:00.000Z", checks: [], storage: { freeBytes: null, totalBytes: null, attachmentBytes: 0, backupBytes: null, databaseBytes: 0 } });
  });
  return state;
});

import { api, queryClient } from "@/core/api";
import { initMessages } from "@/core/i18n";
import { routeTree } from "../../routeTree.gen";
import { AppProviders } from "./app-providers";

async function open(path: string) {
  const router = createRouter({ routeTree, context: { queryClient, api, registry: webRegistry }, history: createMemoryHistory({ initialEntries: [path] }) });
  render(
    <AppProviders queryClient={queryClient} api={api}>
      <RouterProvider router={router as never} />
    </AppProviders>,
  );
  return router;
}

beforeEach(async () => {
  vi.stubGlobal("scrollTo", () => undefined);
  queryClient.clear();
  server.admin = true;
  server.requests.length = 0;
  await initMessages("es");
});
afterEach(() => cleanup());

describe("RF-NUC-67 (guarda de /admin)", () => {
  it("quien no administra ve lo mismo que en una ruta inexistente, sin pedir nada a /admin", async () => {
    server.admin = false;
    await open("/no-existe");
    await screen.findByTestId("not-found");
    const missing = document.body.innerHTML;
    cleanup();
    for (const path of ["/admin", "/admin/status", "/admin/users/u2", "/admin/no-existe"]) {
      await open(path);
      await screen.findByTestId("not-found");
      expect(document.body.innerHTML, path).toBe(missing);
      cleanup();
    }
    expect(server.requests.filter((path) => path.startsWith("/admin"))).toEqual([]);
  });

  it("solo quien administra tiene el enlace, en la cabecera y en «Mi cuenta»", async () => {
    await open("/account/api-keys");
    expect(await screen.findByTestId("nav-admin")).toBeDefined();
    expect(screen.getByTestId("account-admin").textContent).toBe("Administración");
    cleanup();
    queryClient.clear();
    server.admin = false;
    await open("/account/api-keys");
    await screen.findByTestId("account");
    expect(screen.queryByTestId("nav-admin")).toBeNull();
    expect(screen.queryByTestId("account-admin")).toBeNull();
  });

  it("/admin abre el estado; si deja de administrar con la página abierta, el primer 404 lleva a «no encontrado»", async () => {
    const router = await open("/admin");
    await screen.findByTestId("admin-status");
    expect(router.state.location.pathname).toBe("/admin/status");
    server.admin = false;
    await act(() => router.navigate({ to: "/admin/users" }));
    await screen.findByTestId("not-found");
    expect(screen.queryByTestId("admin")).toBeNull();
  });

  it("una cuenta que no existe es un error de la pantalla, no la pérdida de la administración", async () => {
    await open("/admin/users/nadie");
    expect((await screen.findByRole("alert")).textContent).toBe("No se ha encontrado");
    await waitFor(() => expect(server.requests.filter((path) => path === "/me").length).toBe(2));
    expect(screen.getByTestId("admin")).toBeDefined();
    expect(server.requests.filter((path) => path === "/admin/users/nadie").length).toBe(1);
  });
});
