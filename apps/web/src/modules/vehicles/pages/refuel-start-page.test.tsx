import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { fakeServer, household, page, vehicle } from "../testing/fixtures";
import { RefuelStartPage } from "./refuel-start-page";

vi.mock("@tanstack/react-router", async () => (await import("../testing/fixtures")).routerMock);

async function show(vehicles: unknown[], home = household()) {
  const onOnly = vi.fn<(vehicleId: string) => void>();
  const server = fakeServer({ "GET /vehicles/vehicles": () => page(vehicles) });
  await renderWithApp(<RefuelStartPage household={home} onOnly={onOnly} />, { fetch: server.fetch });
  return onOnly;
}
const bike = vehicle({ id: "v2", name: "Bici", type: "BICYCLE", tracksEnergy: false });

describe("RF-NUC-66 (Vehículos): nuevo repostaje sin saber de qué vehículo", () => {
  it("RF-NUC-66: con uno solo que lleve repostajes va directamente a su alta, una vez", async () => {
    const onOnly = await show([vehicle(), bike]);
    await waitFor(() => expect(onOnly).toHaveBeenCalledWith("v1"));
    expect(onOnly).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("refuel-vehicles")).toBeNull();
  });

  it("RF-NUC-66, RF-VEH-33: con varios se elige, primero los que conduzco; ni los que no reponen energía ni los archivados", async () => {
    const onOnly = await show([
      vehicle({ name: "Berlingo", plate: "5678FGH" }),
      vehicle({ id: "v3", name: "Zoe", isMine: true }),
      vehicle({ id: "v4", name: "Vendido", archivedAt: "2026-01-01T00:00:00.000Z" }),
      bike,
    ]);
    const list = await screen.findByTestId("refuel-vehicles");
    expect([...list.querySelectorAll("a")].map((link) => [link.dataset["vehicle"], link.getAttribute("href")])).toEqual([
      ["Zoe", "/h/h1/vehicles/v3/refuels/new"],
      ["Berlingo", "/h/h1/vehicles/v1/refuels/new"],
    ]);
    expect(list.textContent).toContain("5678FGH");
    expect(onOnly).not.toHaveBeenCalled();
  });

  it("RF-NUC-66: sin ninguno lo dice y enlaza a añadir uno, a quien puede", async () => {
    await show([]);
    expect((await screen.findByTestId("refuel-no-vehicle")).textContent).toContain("Añade el primer vehículo");
    expect(screen.getByTestId("refuel-add-vehicle").getAttribute("href")).toBe("/h/h1/vehicles/new");
  });

  it("RF-NUC-66: si los que hay no llevan repostajes lo explica; sin permiso para dar de alta, no ofrece añadir otro", async () => {
    await show([bike], household({ permissions: household().permissions.filter((key) => key !== "vehicles.vehicle.create") }));
    expect((await screen.findByTestId("refuel-no-vehicle")).textContent).toContain("Ningún vehículo del garaje lleva repostajes");
    expect(screen.queryByTestId("refuel-add-vehicle")).toBeNull();
  });

  it("RF-NUC-66: con el hogar archivado no lleva a ningún alta", async () => {
    const onOnly = await show([vehicle()], household({ status: "ARCHIVED" }));
    expect(await screen.findByText(/No puedes hacer cambios aquí/)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onOnly).not.toHaveBeenCalled();
  });
});
