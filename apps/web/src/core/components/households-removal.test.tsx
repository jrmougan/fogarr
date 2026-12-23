import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { AccountDeletePage } from "./account-delete-page";
import { HouseholdsPage } from "./households-page";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>, useNavigate: () => vi.fn() }));
vi.mock("./app-header", () => ({ AppHeader: () => null }));

const DUE = { id: "h9", name: "Piso viejo", icon: null, dueAt: "2026-12-30T10:00:00.000Z" };

/** `answers`: lo que responde cada recuperación, en orden. */
async function show(answers: Response[] = []) {
  const restored: string[] = [];
  let items = [DUE];
  await renderWithApp(<HouseholdsPage canCreate={false} />, {
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "POST") {
        restored.push(path.replace("/api/v1", ""));
        const answer = answers.shift() ?? Response.json({ id: "h9", restored: true });
        if (answer.ok) items = [];
        return answer;
      }
      return Response.json({ items: path.endsWith("/household-removals") ? items : [], nextCursor: null });
    },
  });
  await screen.findByTestId("households-removal");
  return restored;
}

describe("hogares a la espera de borrarse", () => {
  it("RF-NUC-28 (web): se ven aparte, con su fecha, y se recuperan con un botón", async () => {
    const restored = await show();
    expect(screen.getByTestId("households-removal").textContent).toMatch(/Piso viejo.*Se borrará el 30 de diciembre de 2026/);
    await userEvent.click(screen.getByRole("button", { name: "Recuperar Piso viejo" }));
    await waitFor(() => expect(screen.getByTestId("household-restored").textContent).toBe("«Piso viejo» se ha recuperado"));
    await waitFor(() => expect(screen.queryByTestId("households-removal")).toBeNull());
    expect(restored).toEqual(["/household-removals/h9/restore"]);
  });

  it("RF-NUC-28 (web): si ya no se puede recuperar, lo dice y sigue en la lista", async () => {
    await show([Response.json({ defined: false, code: "NOT_FOUND", status: 404, message: "Hogar no encontrado" }, { status: 404 })]);
    await userEvent.click(screen.getByRole("button", { name: "Recuperar Piso viejo" }));
    expect((await screen.findByRole("alert")).textContent).not.toBe("");
    expect(screen.getByTestId("household-restored").textContent).toBe("");
  });

  it("RF-NUC-17 y RF-NUC-28 (web): al borrar la cuenta avisa de los que nadie podrá recuperar", async () => {
    await renderWithApp(<AccountDeletePage />, {
      fetch: () =>
        Response.json({ method: "password", recentlySignedIn: false, blockers: [], lastAdmin: false, sharedHouseholds: [], personalHouseholdId: "h1", pendingRemovals: [{ id: "h9", name: "Piso viejo", recoverable: false }] }),
    });
    expect((await screen.findByTestId("account-delete-pending")).textContent).toContain("Sin tu cuenta, nadie podrá recuperarlo");
  });
});
