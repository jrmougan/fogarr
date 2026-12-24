import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leaveWithFreshPage } from "@/core/auth";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { SettingsDangerPage } from "./settings-danger-page";

const router = vi.hoisted(() => ({ invalidate: vi.fn(async () => undefined) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, params, children }: { to: string; params?: { householdId: string }; children: ReactNode }) => <a href={to.replace("$householdId", params?.householdId ?? "")}>{children}</a>,
  useNavigate: () => vi.fn(),
  useRouter: () => router,
}));
vi.mock("@/core/auth/client", () => ({ startSso: vi.fn(async () => ({ ok: true })), signOut: vi.fn(async () => true) }));
vi.mock("@/core/auth/leave", () => ({ leaveWithFreshPage: vi.fn() }));

const PASSWORD = "una-contraseña-larga";
const OWNER = ["core.household.archive", "core.household.delete", "core.household.export", "core.household.transferOwnership"];
const base: HouseholdView = {
  id: "h1",
  name: "Piso",
  type: "GROUP",
  status: "ACTIVE",
  timezone: "Europe/Madrid",
  icon: null,
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: [],
  permissions: OWNER,
};
const member = (id: string, displayName: string, change: object = {}) => ({
  id,
  displayName,
  role: "MEMBER",
  status: "ACTIVE",
  avatar: null,
  color: null,
  isSelf: false,
  hasAccount: true,
  joinedAt: "2026-12-01T00:00:00.000Z",
  leftAt: null,
  ...change,
});
const MEMBERS = [member("m1", "Ana", { isSelf: true, role: "OWNER" }), member("m2", "Leo"), member("m3", "Abuela", { hasAccount: false })];

async function show(change: Partial<HouseholdView> = {}, members: object[] = MEMBERS) {
  const sent: Array<{ route: string; input: Record<string, unknown> }> = [];
  await renderWithApp(<SettingsDangerPage household={{ ...base, ...change }} />, {
    fetch: async (request) => {
      const path = new URL(request.url).pathname.replace("/api/v1", "");
      if (path === "/me/removal-check") return Response.json({ method: "password", recentlySignedIn: false, blockers: [], lastAdmin: false, sharedHouseholds: [], personalHouseholdId: null });
      if (path === "/households/h1/members") return Response.json({ items: members, nextCursor: null });
      if (request.method === "GET") return new Response(null, { status: 404 });
      const input = (await request.json()) as Record<string, unknown>;
      sent.push({ route: `${request.method} ${path}`, input });
      if (request.method === "DELETE") {
        if (input["password"] !== PASSWORD) return Response.json({ defined: true, code: "PASSWORD_INCORRECT", status: 403, message: "La contraseña actual no es correcta" }, { status: 403 });
        return Response.json({ id: "h1", removed: true });
      }
      return new Response(null, { status: 503 });
    },
  });
  return { sent };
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
beforeEach(() => vi.clearAllMocks());

describe("borrar el hogar", () => {
  it("RF-NUC-28 (web): dice cuántas personas lo pierden, exige el nombre y la contraseña, y sale a /households", async () => {
    const { sent } = await show();
    await waitFor(() => expect(screen.getByTestId("household-delete-people").textContent).toBe("1 persona más perderá el acceso y sus datos de este hogar"));
    expect(screen.getByRole("link", { name: "Exportar el hogar" }).getAttribute("href")).toBe("/h/h1/settings/export");
    await userEvent.click(screen.getByTestId("household-delete"));
    const dialog = within(screen.getByRole("dialog"));
    const confirm = dialog.getByRole("button", { name: "Cerrar y borrar en 7 días" }) as HTMLButtonElement;
    await userEvent.type(dialog.getByLabelText("Tu contraseña"), "otra-cosa");
    await userEvent.type(dialog.getByLabelText("Escribe el nombre del hogar"), "piso");
    expect(confirm.disabled).toBe(true);
    await userEvent.clear(dialog.getByLabelText("Escribe el nombre del hogar"));
    await userEvent.type(dialog.getByLabelText("Escribe el nombre del hogar"), " Piso ");
    await userEvent.click(confirm);
    expect((await dialog.findByTestId("household-delete-error")).textContent).toBe("La contraseña actual no es correcta");
    expect((dialog.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
    expect(leaveWithFreshPage).not.toHaveBeenCalled();

    await userEvent.type(dialog.getByLabelText("Tu contraseña"), PASSWORD);
    await userEvent.click(confirm);
    await waitFor(() => expect(leaveWithFreshPage).toHaveBeenCalledWith("/households", expect.anything()));
    expect(sent.at(-1)).toEqual({ route: "DELETE /households/h1", input: { confirmName: "Piso", password: PASSWORD } });
  });

  it("RF-NUC-28 (web): cancelar olvida lo escrito", async () => {
    await show();
    await userEvent.click(screen.getByTestId("household-delete"));
    await userEvent.type(await screen.findByLabelText("Tu contraseña"), PASSWORD);
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await userEvent.click(screen.getByTestId("household-delete"));
    expect((screen.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
  });

  it("RF-NUC-28 (web): también archivado; en el personal o sin ser propietario, no se ofrece", async () => {
    await show({ status: "ARCHIVED", permissions: OWNER.filter((permission) => permission !== "core.household.transferOwnership") });
    expect(screen.getByTestId("household-delete")).toBeDefined();
    expect(screen.getByText(/Reabre el hogar para poder pasar la propiedad/)).toBeDefined();
    expect(screen.queryByTestId("household-convert")).toBeNull();
  });

  it("RF-NUC-28 (web): en el hogar personal no se ofrece", async () => {
    await show({ type: "PERSONAL" });
    expect(screen.queryByTestId("household-delete")).toBeNull();
  });

  it("RF-NUC-28 (web): sin ser propietario no se ofrece nada de lo que decide quien lo es", async () => {
    await show({ permissions: [] });
    for (const id of ["household-delete", "household-transfer", "household-convert"]) expect(screen.queryByTestId(id)).toBeNull();
  });
});

describe("tipo y propiedad", () => {
  it("RF-NUC-26 (web): solo un grupo se puede convertir, y se confirma", async () => {
    const { sent } = await show();
    await userEvent.click(screen.getByTestId("household-convert"));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Convertir en hogar" }));
    await waitFor(() => expect(sent).toEqual([{ route: "POST /households/h1/type", input: { type: "HOME" } }]));
  });

  it("RF-NUC-35 (transferir, web): solo a miembros con cuenta; el diálogo dice en qué quedo", async () => {
    const { sent } = await show({ type: "HOME" });
    expect(screen.queryByTestId("household-convert")).toBeNull();
    const select = await screen.findByLabelText("Nueva persona propietaria");
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Elige a una persona", "Leo"]);
    expect((screen.getByTestId("household-transfer") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(select, "m2");
    await userEvent.click(screen.getByTestId("household-transfer"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("solo Leo podrá devolverte la propiedad");
    // Como borrar el hogar: sin la contraseña no se puede enviar, y tras un fallo no se queda escrita.
    const submit = within(dialog).getByRole("button", { name: "Pasar la propiedad" }) as HTMLButtonElement;
    const password = (await within(dialog).findByLabelText("Tu contraseña")) as HTMLInputElement;
    expect(submit.disabled).toBe(true);
    await userEvent.type(password, PASSWORD);
    await userEvent.click(submit);
    await waitFor(() => expect(sent).toEqual([{ route: "POST /households/h1/transfer-ownership", input: { memberId: "m2", password: PASSWORD } }]));
    await screen.findByTestId("household-transfer-error");
    expect(password.value).toBe("");
  });

  it("RF-NUC-35 (transferir, web): sin nadie más con cuenta, lleva a invitar", async () => {
    await show({}, [MEMBERS[0] as object, MEMBERS[2] as object]);
    expect((await screen.findByRole("link", { name: "Invitaciones" })).getAttribute("href")).toBe("/h/h1/settings/invites");
  });
});
