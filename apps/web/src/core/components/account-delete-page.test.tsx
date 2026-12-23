import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRemovalCheck } from "@fogarr/core/contract";
import { leaveWithFreshPage, startSso } from "@/core/auth";
import { renderWithApp } from "@/testing/render";
import { AccountDeletePage } from "./account-delete-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children }: { to: string; params?: { householdId: string }; children: ReactNode }) => <a href={to.replace("$householdId", params?.householdId ?? "")}>{children}</a>,
}));
vi.mock("@/core/auth/client", () => ({ startSso: vi.fn(async () => ({ ok: true })), signOut: vi.fn(async () => true) }));
vi.mock("@/core/auth/leave", () => ({ leaveWithFreshPage: vi.fn() }));

const PASSWORD = "una-contraseña-larga";
const CHECK: AccountRemovalCheck = {
  method: "password",
  recentlySignedIn: false,
  blockers: [],
  lastAdmin: false,
  sharedHouseholds: [
    { id: "h2", name: "Piso" },
    { id: "h3", name: "Viaje" },
  ],
  personalHouseholdId: "h1",
};

let queryClient: QueryClient;
function Page() {
  const client = useQueryClient();
  useEffect(() => {
    queryClient = client;
  }, [client]);
  return <AccountDeletePage />;
}

/** Servidor de mentira: la situación de la cuenta y qué responde al borrado. */
async function show(change: Partial<AccountRemovalCheck> = {}, onRemove?: (state: AccountRemovalCheck) => Response | undefined) {
  const state = { ...CHECK, ...change };
  const sent: Array<Record<string, unknown>> = [];
  await renderWithApp(<Page />, {
    fetch: async (request) => {
      if (request.method === "GET") return Response.json(state);
      const input = (await request.json()) as Record<string, unknown>;
      sent.push(input);
      const custom = onRemove?.(state);
      if (custom) return custom;
      if (input["password"] !== undefined && input["password"] !== PASSWORD) return fail("PASSWORD_INCORRECT", 403, "La contraseña actual no es correcta");
      return Response.json({ removed: true });
    },
  });
  await screen.findByTestId("account-delete-kept");
  return { state, sent };
}

const fail = (code: string, status: number, message: string, data?: object) => Response.json({ defined: true, code, status, message, ...(data ? { data } : {}) }, { status });
const submitButton = () => screen.getByRole("button", { name: "Borrar mi cuenta para siempre" }) as HTMLButtonElement;
const understood = () => userEvent.click(screen.getByRole("checkbox", { name: "Entiendo que no se puede deshacer" }));

beforeEach(() => vi.clearAllMocks());

describe("RF-NUC-17 (web): borrar mi cuenta", () => {
  it("RF-NUC-17 (web): dice qué se borra y qué queda, nombra los hogares y ofrece exportar antes el personal", async () => {
    await show();
    expect(screen.getByTestId("account-delete-deleted").textContent).toContain("Tu hogar personal");
    expect(screen.getByTestId("account-delete-kept").textContent).toContain("En «Piso» y «Viaje»: tu ficha, ya sin cuenta");
    expect(screen.getByText(/Descárgalo ANTES/)).toBeDefined();
    expect(screen.getByRole("link", { name: "Exportar mi hogar personal" }).getAttribute("href")).toBe("/h/h1/settings/export");
  });

  it("RF-NUC-17 (web): exige contraseña y casilla; por defecto conserva el nombre; al terminar sale a /login sin dejar la contraseña", async () => {
    const { sent } = await show();
    expect((screen.getByRole("radio", { name: "Conservar mi nombre" }) as HTMLInputElement).checked).toBe(true);
    expect(submitButton().disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Tu contraseña"), "otra-cosa");
    expect(submitButton().disabled).toBe(true);
    await understood();
    await userEvent.click(submitButton());
    expect((await screen.findByTestId("account-delete-error")).textContent).toBe("La contraseña actual no es correcta");
    expect((screen.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
    expect(leaveWithFreshPage).not.toHaveBeenCalled();

    await userEvent.type(screen.getByLabelText("Tu contraseña"), PASSWORD);
    await userEvent.click(submitButton());
    await waitFor(() => expect(leaveWithFreshPage).toHaveBeenCalledWith("/login?accountDeleted=1", expect.anything()));
    expect(sent).toEqual([
      { password: "otra-cosa", memberName: "keep" },
      { password: PASSWORD, memberName: "keep" },
    ]);
    expect((screen.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map((entry) => entry.state))).not.toContain(PASSWORD);
    // Mientras se va, no se puede pedir otra vez.
    expect((screen.getByRole("button", { name: "Borrando la cuenta…" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("RF-NUC-17 (nombre): se puede elegir «Antiguo miembro»", async () => {
    const { sent } = await show();
    await userEvent.click(screen.getByRole("radio", { name: "Aparecer como «Antiguo miembro»" }));
    await userEvent.type(screen.getByLabelText("Tu contraseña"), PASSWORD);
    await understood();
    await userEvent.click(submitButton());
    await waitFor(() => expect(sent).toEqual([{ password: PASSWORD, memberName: "anonymize" }]));
  });

  it("RF-NUC-17 (sin hogares compartidos): no pregunta con qué nombre quedar", async () => {
    await show({ sharedHouseholds: [] });
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByTestId("account-delete-kept").textContent).toContain("No compartes ningún hogar");
  });

  it("RF-NUC-17 (bloqueos): único propietario o única administración: explica qué hacer y no ofrece borrar", async () => {
    await show({
      lastAdmin: true,
      blockers: [
        { id: "h4", name: "Casa", canTransfer: true },
        { id: "h5", name: "Garaje", canTransfer: false },
      ],
    });
    const blocked = screen.getByTestId("account-delete-blocked");
    expect(blocked.querySelector('[data-blocker="h4"]')?.textContent).toContain("Pásale la propiedad");
    expect(blocked.querySelector('[data-blocker="h5"]')?.textContent).toContain("No hay nadie más con cuenta");
    expect(screen.getByRole("link", { name: "Decidir qué hacer con Casa" }).getAttribute("href")).toBe("/h/h4/settings/danger");
    expect(screen.getByTestId("account-delete-last-admin").textContent).toContain("única persona que administra");
    expect(screen.queryByTestId("account-delete-form")).toBeNull();
  });

  it("RF-NUC-17 (bloqueo de última hora): si el servidor lo impide, enseña el motivo y lo que hay que resolver", async () => {
    await show({}, (state) => {
      state.blockers = [{ id: "h2", name: "Piso", canTransfer: true }];
      return fail("SOLE_OWNER", 409, "Eres la única persona propietaria de algún hogar", { households: [{ id: "h2", name: "Piso" }] });
    });
    await userEvent.type(screen.getByLabelText("Tu contraseña"), PASSWORD);
    await understood();
    await userEvent.click(submitButton());
    expect(await screen.findByTestId("account-delete-blocked")).toBeDefined();
    expect(screen.getByTestId("account-delete-error").textContent).toContain("única persona propietaria");
  });

  it("RF-NUC-17 (cuenta sin contraseña): hay que volver a entrar, y se regresa a esta página", async () => {
    window.history.replaceState(null, "", "/account/delete");
    await show({ method: "signIn" });
    await understood();
    expect(screen.queryByLabelText("Tu contraseña")).toBeNull();
    expect(submitButton().disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Volver a entrar" }));
    expect(vi.mocked(startSso).mock.calls[0]?.[0]).toBe("/account/delete");
  });

  it("RF-NUC-17 (cuenta sin contraseña, recién entrada): no se pide nada más; si ha pasado el plazo, vuelve a pedirlo", async () => {
    const { sent } = await show({ method: "signIn", recentlySignedIn: true }, (state) => {
      state.recentlySignedIn = false;
      return fail("CONFIRMATION_REQUIRED", 403, "Hay que confirmar quién eres", { method: "signIn" });
    });
    expect(screen.getByTestId("identity-recent")).toBeDefined();
    await understood();
    await userEvent.click(submitButton());
    expect(await screen.findByTestId("identity-sign-in")).toBeDefined();
    expect(sent).toEqual([{ memberName: "keep" }]);
  });
});
