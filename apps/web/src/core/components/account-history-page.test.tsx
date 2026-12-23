import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { SecurityEvent, Session } from "@fogarr/core/contract";
import { SECURITY_EVENT_KINDS } from "@fogarr/core/kernel";
import { messageStore } from "@/core/i18n";
import { renderWithApp } from "@/testing/render";
import { AccountHistoryPage, historyKindKey } from "./account-history-page";
import { SessionsCard } from "./sessions-card";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

beforeAll(() => {
  // jsdom no implementa `<dialog>`.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

const event = (id: string, kind: string, change: Partial<SecurityEvent> = {}): SecurityEvent => ({ id, kind, createdAt: "2026-12-20T10:00:00.000Z", ip: null, byAdmin: false, subject: null, reason: null, ...change });

describe("historial de seguridad", () => {
  it("RF-NUC-156 (historial, web): toda clase conocida tiene su texto en español", async () => {
    await renderWithApp(<p />);
    const textAt = (key: string) => key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messageStore.get().messages);
    for (const kind of SECURITY_EVENT_KINDS) expect(textAt(historyKindKey(kind)), kind).toEqual(expect.any(String));
    expect(historyKindKey("garden.watered")).toBe("core.account.history.unknown");
  });

  it("RF-NUC-156 (historial, web): qué pasó, desde dónde, si fue la administración, y «Ver más»", async () => {
    await renderWithApp(<AccountHistoryPage />, {
      fetch: (request) =>
        new URL(request.url).searchParams.get("cursor") === null
          ? Response.json({ items: [event("e1", "device.revoked", { subject: "Pixel", reason: "PASSWORD_CHANGED", ip: "192.0.2.1" }), event("e2", "admin.userDisabled", { byAdmin: true })], nextCursor: "e2" })
          : Response.json({ items: [event("e3", "garden.watered", { reason: "OTRO" })], nextCursor: null }),
    });
    const list = await screen.findByTestId("account-history-list");
    await waitFor(() => expect(list.querySelectorAll("li")).toHaveLength(2));
    expect(list.textContent).toContain("Dispositivo desvinculado: Pixel");
    expect(list.textContent).toContain("Al cambiar la contraseña");
    expect(list.textContent).toContain("Desde la dirección 192.0.2.1");
    expect(list.querySelector('[data-kind="admin.userDisabled"]')?.textContent).toContain("Lo hizo quien administra la instalación");
    await userEvent.click(screen.getByRole("button", { name: "Ver más" }));
    await waitFor(() => expect(list.querySelector('[data-kind="garden.watered"]')?.textContent).toContain("Cambio en la seguridad de tu cuenta"));
    expect(screen.queryByRole("button", { name: "Ver más" })).toBeNull();
  });
});

describe("sesiones abiertas", () => {
  it("RF-NUC-14 (web): marca la actual, que no se cierra desde aquí; cierra una y todas las demás, con confirmación", async () => {
    const session = (id: string, change: Partial<Session> = {}): Session => ({ id, browser: "Firefox", os: "Linux", createdAt: "2026-12-20T10:00:00.000Z", lastSeenAt: "2026-12-21T10:00:00.000Z", current: false, ...change });
    let items = [session("s1", { current: true }), session("s2", { browser: "Safari", os: "macOS" }), session("s3", { browser: null, os: null }), session("s4")];
    await renderWithApp(<SessionsCard />, {
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        if (request.method === "DELETE") {
          items = items.filter((item) => !path.endsWith(item.id));
          return Response.json({ id: path.split("/").at(-1), revoked: true });
        }
        if (request.method === "POST") {
          const revoked = items.length - 1;
          items = items.filter((item) => item.current);
          return Response.json({ revoked });
        }
        return Response.json({ items, nextCursor: null });
      },
    });
    const list = await screen.findByTestId("sessions-list");
    await waitFor(() => expect(list.querySelectorAll("li")).toHaveLength(4));
    const current = list.querySelector<HTMLElement>('[data-current="true"]') as HTMLElement;
    expect(current.textContent).toContain("Esta sesión");
    expect(within(current).queryByRole("button")).toBeNull();
    expect(list.textContent).toContain("Navegador desconocido");

    await userEvent.click(screen.getByRole("button", { name: /^Cerrar la sesión de Safari en macOS/ }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cerrar" }));
    await waitFor(() => expect(screen.getByTestId("sessions-message").textContent).toBe("Sesión cerrada"));
    expect(list.querySelectorAll("li")).toHaveLength(3);

    await userEvent.click(screen.getByRole("button", { name: "Cerrar todas las demás" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cerrar todas las demás" }));
    await waitFor(() => expect(screen.getByTestId("sessions-message").textContent).toBe("Se han cerrado 2 sesiones"));
    expect(list.querySelectorAll("li")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Cerrar todas las demás" })).toBeNull();
  });
});
