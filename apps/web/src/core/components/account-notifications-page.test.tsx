import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { HouseholdNotificationPreferences, NotificationPreferences, NotificationPreferencesSetInput } from "@fogarr/core/contract";
import { renderWithApp } from "@/testing/render";
import { AccountNotificationsPage } from "./account-notifications-page";

vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a> }));

const household = (householdId: string, name: string, muted = false): HouseholdNotificationPreferences => ({
  householdId,
  name,
  type: "HOME",
  icon: null,
  muted,
  rows: [
    { scope: "reminders", name: "Recordatorios", icon: "Bell", push: true, email: true, chat: true },
    { scope: "expenses", name: "Gastos", icon: "Receipt", push: true, email: false, chat: true },
  ],
});

/** Servidor de mentira: guarda como el de verdad y deja retener o rechazar cada escritura. */
async function show(change: Partial<NotificationPreferences> = {}, onSet?: (index: number) => Promise<Response | undefined>) {
  const state: NotificationPreferences = { channels: { push: true, email: true, chat: false }, pushDeviceCount: 1, households: [household("h1", "Casa"), household("h2", "Playa")], ...change };
  const saved: NotificationPreferencesSetInput[] = [];
  await renderWithApp(<AccountNotificationsPage />, {
    fetch: async (request) => {
      if (request.method === "GET") return Response.json(state);
      const input = (await request.json()) as NotificationPreferencesSetInput;
      const index = saved.push(input) - 1;
      const answer = await onSet?.(index);
      if (answer) return answer;
      const target = state.households.find((candidate) => candidate.householdId === input.householdId) as HouseholdNotificationPreferences;
      if (input.muted !== undefined) target.muted = input.muted;
      for (const row of input.rows ?? []) Object.assign(target.rows.find((candidate) => candidate.scope === row.scope) as object, row);
      return Response.json(target);
    },
  });
  await screen.findByText(/La bandeja de cada hogar guarda siempre/);
  await waitFor(() => expect(screen.queryByText("Cargando…")).toBeNull());
  return saved;
}
const control = (name: string) => screen.getByRole("switch", { name }) as HTMLInputElement;
const failed = () => Response.json({ defined: true, code: "INTERNAL_SERVER_ERROR", status: 500, message: "Ha fallado" }, { status: 500 });

describe("RF-NUC-94 (web): preferencias de avisos", () => {
  it("cada control tiene su nombre completo y se guarda solo lo que se pulsa, en su hogar", async () => {
    const saved = await show();
    expect(control("Correo: Recordatorios, en Casa").checked).toBe(true);
    await userEvent.click(control("Correo: Gastos, en Casa"));
    expect(control("Correo: Gastos, en Casa").checked).toBe(true);
    await waitFor(() => expect(saved).toEqual([{ householdId: "h1", rows: [{ scope: "expenses", email: true }] }]));
    expect(control("Correo: Gastos, en Playa").checked).toBe(false);
    expect(control("Aplicación: Gastos, en Casa").checked).toBe(true);
  });

  it("silenciar deshabilita los controles sin perder lo elegido", async () => {
    await show();
    await userEvent.click(control("Silenciar este hogar: Casa"));
    expect(control("Aplicación: Gastos, en Casa").disabled).toBe(true);
    expect(control("Aplicación: Gastos, en Casa").checked).toBe(true);
    expect(control("Correo: Gastos, en Casa").checked).toBe(false);
    expect(control("Aplicación: Gastos, en Playa").disabled).toBe(false);
    await userEvent.click(control("Silenciar este hogar: Casa"));
    expect(control("Aplicación: Gastos, en Casa").disabled).toBe(false);
  });

  it("varios cambios seguidos se envían en orden, y si uno falla solo se deshace ese", async () => {
    const release: Array<(answer?: Response) => void> = [];
    const saved = await show({}, () => new Promise((resolve) => release.push(resolve)));
    await userEvent.click(control("Correo: Gastos, en Casa"));
    await userEvent.click(control("Aplicación: Gastos, en Casa"));
    await userEvent.click(control("Aplicación: Recordatorios, en Casa"));
    // Se ven los tres, pero el segundo no sale hasta que acaba el primero.
    expect(control("Correo: Gastos, en Casa").checked).toBe(true);
    expect(control("Aplicación: Gastos, en Casa").checked).toBe(false);
    expect(control("Aplicación: Recordatorios, en Casa").checked).toBe(false);
    await waitFor(() => expect(saved).toHaveLength(1));
    release[0]?.(failed());
    await waitFor(() => expect(saved).toHaveLength(2));
    release[1]?.();
    await waitFor(() => expect(saved).toHaveLength(3));
    release[2]?.();
    await waitFor(() => expect(control("Correo: Gastos, en Casa").checked).toBe(false));
    expect(control("Aplicación: Gastos, en Casa").checked).toBe(false);
    expect(control("Aplicación: Recordatorios, en Casa").checked).toBe(false);
    // El aviso del que falló sigue a la vista aunque los siguientes se hayan guardado.
    expect(screen.getByRole("alert").textContent).toBe("No se ha guardado el cambio. Ha fallado");
  });

  it("la columna de un canal que la instancia no tiene no se enseña, ni se menciona el correo", async () => {
    await show({ channels: { push: true, email: false, chat: false } });
    const table = within(screen.getByRole("table", { name: "Avisos de Casa" }));
    expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Avisos de", "Aplicación"]);
    expect(screen.getByTestId("account-notifications").textContent).not.toMatch(/correo/i);
  });

  it("RF-NUC-178: la columna de Telegram sale con un perfil asignado y se guarda sola", async () => {
    const saved = await show({ channels: { push: false, email: false, chat: true } });
    await userEvent.click(control("Telegram: Gastos, en Casa"));
    expect(control("Telegram: Gastos, en Casa").checked).toBe(false);
    await waitFor(() => expect(saved).toEqual([{ householdId: "h1", rows: [{ scope: "expenses", chat: false }] }]));
  });

  it("sin ningún canal lo explica y no ofrece controles", async () => {
    await show({ channels: { push: false, email: false, chat: false } });
    expect(screen.getByTestId("preferences-no-channels").textContent).toContain("solo llegan a la bandeja");
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("sin un móvil con avisos, dice que hace falta y lleva a los dispositivos", async () => {
    await show({ pushDeviceCount: 0 });
    expect(screen.getByTestId("preferences-no-devices")).toBeDefined();
    expect(screen.getByRole("link", { name: "Ver mis dispositivos" }).getAttribute("href")).toBe("/account/devices");
  });
});
