import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { conflict, daysFromToday, fakeServer, household, overview, page, task } from "../testing/fixtures";
import { MaintenanceHomePage } from "../pages/maintenance-home-page";
import { MaintenancePendingWidget } from "./pending-widget";

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

const HOUSEHOLD = { id: "h1", name: "Casa", type: "HOME", status: "ACTIVE", icon: null, timezone: "Europe/Madrid", currency: "EUR", member: { id: "m1", displayName: "Ana", role: "OWNER" }, modules: [], permissions: household().permissions };

async function show(byDate: unknown[], urgent: unknown[] | null) {
  const server = fakeServer({
    "GET ": () => Response.json(HOUSEHOLD),
    "GET /maintenance/tasks": (url) => (url.searchParams.get("priority") !== "HIGH" ? page(byDate) : urgent ? page(urgent) : conflict("INTERNAL_SERVER_ERROR", undefined, 500)),
  });
  await renderWithApp(<MaintenancePendingWidget householdId="h1" widgetId="maintenance.pending" title="Tareas pendientes" />, { fetch: server.fetch });
  return server;
}
const rows = async () => [...(await screen.findByTestId("widget-maintenance-pending")).querySelectorAll("li")];
const late = (days: number) => task({ id: `n${days}`, title: `Atrasada ${days}`, nextDueDate: daysFromToday(-days), overdue: true });

describe("RF-MAN-27 (a) (web): lo urgente vencido, en el panel", () => {
  it("RF-MAN-27: va delante y señalado con texto aunque haya otras cinco vencidas antes y no quepa en la primera página", async () => {
    const urgent = task({ id: "u1", title: "Fuga de gas", priority: "HIGH", nextDueDate: daysFromToday(-1), overdue: true, estimatedMinutes: 90 });
    const server = await show([9, 8, 7, 6, 5].map(late), [urgent]);
    const shown = await rows();
    expect(shown.map((row) => row.querySelector("a")?.textContent)).toEqual(["Fuga de gas", "Atrasada 9", "Atrasada 8", "Atrasada 7", "Atrasada 6"]);
    expect(shown[0]?.textContent).toContain("Urgente y vencida");
    expect(shown.map((row) => row.dataset["urgent"] ?? null)).toEqual(["true", null, null, null, null]);
    // RF-MAN-27 (b): la duración, legible.
    expect(shown[0]?.textContent?.replace(/\s/gu, " ")).toContain("1 h 30 min");
    expect(server.reads.some((read) => read.includes("priority=HIGH") && read.includes(`dueBefore=${daysFromToday(-1)}`))).toBe(true);
  });

  it("RF-MAN-27: una urgente que llega por los dos lados sale una vez, y una de prioridad alta sin vencer no se destaca", async () => {
    const urgent = task({ id: "u1", title: "Fuga de gas", priority: "HIGH", nextDueDate: daysFromToday(-1), overdue: true });
    const soon = task({ id: "u2", title: "Caldera", priority: "HIGH", nextDueDate: daysFromToday(2) });
    await show([late(3), urgent, soon], [urgent]);
    const shown = await rows();
    expect(shown.map((row) => row.querySelector("a")?.textContent)).toEqual(["Fuga de gas", "Atrasada 3", "Caldera"]);
    expect(shown[2]?.textContent).toContain("Prioridad alta");
    expect(shown[2]?.dataset["urgent"]).toBeUndefined();
  });

  it("RF-MAN-27: si no se pueden leer las urgentes no da por buena una lista a medias", async () => {
    await show([late(3)], null);
    await waitFor(() => expect(screen.getByTestId("widget-error")).toBeTruthy());
    expect(screen.queryByTestId("widget-maintenance-pending")).toBeNull();
  });

  it("RF-MAN-27: la página de inicio del módulo también las señala, con su duración", async () => {
    const urgent = task({ title: "Fuga de gas", priority: "HIGH", nextDueDate: daysFromToday(-1), overdue: true, estimatedMinutes: 45 });
    const server = fakeServer({ "GET /maintenance/overview": () => Response.json(overview({ overdueTasks: { items: [urgent], total: 1 } })) });
    await renderWithApp(<MaintenanceHomePage household={household()} search={{}} onSearch={() => undefined} />, { fetch: server.fetch });
    const block = await screen.findByTestId("home-overdue");
    expect(block.textContent).toContain("Urgente y vencida");
    expect(block.textContent?.replace(/\s/gu, " ")).toContain("45 min");
  });
});
