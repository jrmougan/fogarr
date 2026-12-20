import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { HouseholdExport } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { SettingsExportPage } from "./settings-export-page";

const household: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ARCHIVED",
  timezone: "Europe/Madrid",
  icon: null,
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: [],
  permissions: ["core.household.export"],
};

const READY: HouseholdExport = {
  id: "e1",
  status: "READY",
  failureCode: null,
  requestedBy: { memberId: "m1", displayName: "Ana" },
  canDownload: true,
  missingModules: [],
  sizeBytes: 2_500_000,
  createdAt: "2026-12-20T10:00:00.000Z",
  readyAt: "2026-12-20T10:01:00.000Z",
  expiresAt: "2026-12-27T10:01:00.000Z",
};
const PENDING: HouseholdExport = { ...READY, id: "e2", status: "PENDING", canDownload: false, sizeBytes: null, readyAt: null, expiresAt: null };

const orpcError = (status: number, code: string, message: string, data?: object) => Response.json({ defined: true, code, status, message, ...(data ? { data } : {}) }, { status });

/** Pinta la pantalla con un servidor de mentira; `create` responde a la petición y cambia el estado. */
async function show(initial: HouseholdExport | null, create?: (set: (next: HouseholdExport) => void) => Response): Promise<{ posts: () => number }> {
  let current = initial;
  let posts = 0;
  await renderWithApp(<SettingsExportPage household={household} registry={webRegistry} />, {
    fetch: (request) => {
      if (request.method === "GET") return Response.json({ export: current });
      posts += 1;
      return create?.((next) => (current = next)) ?? new Response(null, { status: 500 });
    },
  });
  await waitFor(() => expect(screen.getByTestId("export-status").textContent).not.toBe("Cargando…"));
  return { posts: () => posts };
}

describe("RF-NUC-134 (web): pantalla «Exportación»", () => {
  it("sin ninguna, la pide sin confirmar y enseña que se está preparando", async () => {
    const { posts } = await show(null, (set) => {
      set(PENDING);
      return Response.json(PENDING, { status: 202 });
    });
    await userEvent.click(screen.getByRole("button", { name: "Preparar exportación" }));
    await waitFor(() => expect(screen.getByTestId("export-status").textContent).toBe("Preparando la exportación…"));
    expect(posts()).toBe(1);
    expect(screen.queryByTestId("export-request")).toBeNull();
  });

  it("lista y mía: tamaño, caducidad y enlace de descarga; pedir otra se confirma antes", async () => {
    const { posts } = await show(READY);
    const link = screen.getByTestId("export-download");
    expect(link.getAttribute("href")).toBe("/api/v1/households/h1/exports/e1/download");
    expect(link.hasAttribute("download")).toBe(true);
    expect(screen.getByText(/2,5\sMB.*Caduca el 27 de diciembre de 2026/)).toBeDefined();
    expect(screen.queryByTestId("export-incomplete")).toBeNull();
    await userEvent.click(screen.getByTestId("export-request"));
    expect(screen.getByText("La exportación actual se borrará y ya no se podrá descargar")).toBeDefined();
    expect(posts()).toBe(0);
  });

  it("lista y de otra persona: dice de quién es y no ofrece la descarga", async () => {
    await show({ ...READY, canDownload: false, requestedBy: { memberId: "m2", displayName: "Leo" } });
    expect(screen.queryByTestId("export-download")).toBeNull();
    expect(screen.getByTestId("export-other").textContent).toContain("La pidió Leo y solo esa persona puede descargarla");
  });

  it("incompleta: nombra los módulos que faltan, también los que esta web no conoce", async () => {
    await show({ ...READY, missingModules: ["pets", "garden"] });
    expect(screen.getByTestId("export-incomplete").textContent).toContain("Mascotas y garden");
  });

  it("fallida, caducada o con un valor desconocido: lo dice y deja pedir otra", async () => {
    for (const [change, text] of [
      [{ status: "FAILED", failureCode: "NO_SPACE" }, "El servidor no tiene espacio suficiente"],
      [{ status: "FAILED", failureCode: "NOT_ALLOWED" }, "ya no tiene permiso"],
      [{ status: "FAILED", failureCode: "OTRO" }, "Ha fallado algo en el servidor"],
      [{ status: "EXPIRED" }, "La última exportación ha caducado"],
      [{ status: "PAUSED" }, "No se puede mostrar el estado"],
    ] as const) {
      await show({ ...READY, canDownload: false, ...change });
      expect(screen.getByTestId("settings-export").textContent).toContain(text);
      expect(screen.getByTestId("export-request")).toHaveProperty("disabled", false);
      cleanup();
    }
  });

  it("409: ya había otra en preparación; lo dice y pasa a enseñarla", async () => {
    await show(null, (set) => {
      set(PENDING);
      return orpcError(409, "EXPORT_IN_PROGRESS", "Ya se está preparando una exportación de este hogar");
    });
    await userEvent.click(screen.getByTestId("export-request"));
    expect((await screen.findByTestId("export-request-error")).textContent).toBe("Ya se está preparando una exportación de este hogar");
    expect(screen.getByTestId("export-status").getAttribute("data-status")).toBe("PENDING");
  });

  it("429: dice cuánto hay que esperar", async () => {
    await show(null, () => orpcError(429, "RATE_LIMITED", "Demasiadas peticiones. Espera un momento", { retryAfterSeconds: 1_500 }));
    await userEvent.click(screen.getByTestId("export-request"));
    expect((await screen.findByTestId("export-request-error")).textContent).toContain("dentro de 25 minutos");
  });
});
