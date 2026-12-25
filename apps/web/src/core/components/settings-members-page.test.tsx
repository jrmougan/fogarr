import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { SettingsInvitesPage } from "./settings-invites-page";
import { SettingsMembersPage } from "./settings-members-page";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));

beforeAll(() => {
  // jsdom no implementa `<dialog>`.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

const base: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  timezone: "Europe/Madrid",
  icon: null,
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: [],
  permissions: ["core.member.invite"],
};
const person = (id: string, displayName: string, change: object = {}) => ({ id, displayName, role: "MEMBER", status: "ACTIVE", avatar: null, color: null, isSelf: false, hasAccount: false, joinedAt: "2026-12-01T00:00:00.000Z", leftAt: null, ...change });
const members = [person("m1", "Ana", { isSelf: true, hasAccount: true, role: "OWNER" }), person("m2", "Leo", { hasAccount: true }), person("m3", "Abuela"), person("m4", "Tío", { status: "LEFT" })];
const invite = { id: "i1", tokenPrefix: "abcdefgh", kind: "MEMBER", role: "MEMBER", maxUses: 1, usedCount: 0, expiresAt: "2026-12-30T00:00:00.000Z", status: "VALID", createdBy: null, createdAt: "2026-12-23T00:00:00.000Z", revokedAt: null, claimMember: { memberId: "m3", displayName: "Abuela" } };

async function showMembers(change: Partial<HouseholdView> = {}, mail = false, answer: () => Response = () => Response.json({ ...invite, token: "TOKEN" }, { status: 201 })): Promise<Array<Record<string, unknown>>> {
  const sent: Array<Record<string, unknown>> = [];
  await renderWithApp(<SettingsMembersPage household={{ ...base, ...change }} />, {
    fetch: async (request) => {
      if (new URL(request.url).pathname === "/api/v1/meta") return Response.json({ features: { mail } });
      if (request.method === "GET") return Response.json({ items: members, nextCursor: null });
      sent.push((await request.json()) as Record<string, unknown>);
      return answer();
    },
  });
  await screen.findByText("Abuela");
  return sent;
}

describe("la propiedad desde «Miembros»", () => {
  const PASSWORD = "una-contraseña-larga";
  const people = [members[0], person("m2", "Leo", { hasAccount: true }), person("m5", "Eva", { hasAccount: true, role: "OWNER" })];

  async function show() {
    const sent: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
    await renderWithApp(<SettingsMembersPage household={{ ...base, permissions: ["core.member.manage"] }} />, {
      fetch: async (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/me/removal-check")) return Response.json({ method: "password", recentlySignedIn: false, blockers: [], lastAdmin: false, sharedHouseholds: [], personalHouseholdId: null });
        if (request.method === "GET") return Response.json({ items: people, nextCursor: null });
        const body = (await request.json()) as Record<string, unknown>;
        sent.push({ method: request.method, path: path.split("/").at(-1) ?? "", body });
        if (body["password"] !== undefined && body["password"] !== PASSWORD) {
          return Response.json({ defined: true, code: "PASSWORD_INCORRECT", status: 403, message: "La contraseña actual no es correcta" }, { status: 403 });
        }
        return Response.json(request.method === "DELETE" ? { id: "m5", status: "REMOVED", anonymized: false } : people[1]);
      },
    });
    await screen.findByText("Leo");
    return sent;
  }

  it("RF-NUC-35 (web): hacer propietaria a otra persona avisa de lo que podrá hacer y pide la contraseña; cancelar no cambia nada", async () => {
    const sent = await show();
    await userEvent.selectOptions(screen.getByLabelText("Rol de Leo"), "OWNER");
    expect(screen.getByRole("dialog").textContent).toContain("quitarte la propiedad o expulsarte");
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(sent).toEqual([]);
    expect((screen.getByLabelText("Rol de Leo") as HTMLSelectElement).value).toBe("MEMBER");

    await userEvent.selectOptions(screen.getByLabelText("Rol de Leo"), "OWNER");
    const dialog = within(screen.getByRole("dialog"));
    const confirm = dialog.getByRole("button", { name: "Hacer propietario" }) as HTMLButtonElement;
    await userEvent.type(await dialog.findByLabelText("Tu contraseña"), "otra-cosa");
    await userEvent.click(confirm);
    expect((await dialog.findByTestId("ownership-error")).textContent).toBe("La contraseña actual no es correcta");
    expect((dialog.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
    expect(confirm.disabled).toBe(true);
    await userEvent.type(dialog.getByLabelText("Tu contraseña"), PASSWORD);
    await userEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.at(-1)).toEqual({ method: "PATCH", path: "m2", body: { role: "OWNER", password: PASSWORD } });
  });

  it("RF-NUC-35 (web): quitar la propiedad a otra persona y expulsarla también la piden; los demás roles, no", async () => {
    const sent = await show();
    await userEvent.selectOptions(screen.getByLabelText("Rol de Eva"), "ADMIN");
    await userEvent.type(await within(screen.getByRole("dialog")).findByLabelText("Tu contraseña"), PASSWORD);
    await userEvent.click(screen.getByRole("button", { name: "Quitar la propiedad" }));
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "PATCH", path: "m5", body: { role: "ADMIN", password: PASSWORD } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.click(screen.getByRole("button", { name: /^Expulsar a Eva/ }));
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.type(await dialog.findByLabelText("Tu contraseña"), `${PASSWORD}{Enter}`);
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "DELETE", path: "m5", body: { password: PASSWORD } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await userEvent.selectOptions(screen.getByLabelText("Rol de Leo"), "LIMITED");
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: "PATCH", path: "m2", body: { role: "LIMITED" } }));
  });
});

describe("dar una cuenta a un miembro que no la tiene", () => {
  it("RF-NUC-33 (web): solo a miembros activos sin cuenta; avisa de que quien acepte será esa persona y enseña el enlace una vez", async () => {
    const sent = await showMembers();
    expect(screen.getAllByRole("button", { name: /^Dar acceso con una cuenta/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Dar acceso con una cuenta a Abuela" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog").textContent).toContain("pasará a SER Abuela en este hogar: verá sus gastos y saldos");
    expect(screen.getByRole("dialog").textContent).toContain("Envíaselo solo a Abuela");
    await userEvent.selectOptions(dialog.getByLabelText("Caduca en"), "1");
    await userEvent.click(dialog.getByRole("button", { name: "Crear enlace" }));
    expect(((await dialog.findByTestId("invite-link")) as HTMLInputElement).value).toBe(`${window.location.origin}/i/TOKEN`);
    // El rol y el número de usos los pone el servidor.
    expect(sent).toEqual([{ claimMemberId: "m3", expiresAt: expect.any(String) }]);
    await userEvent.click(dialog.getByRole("button", { name: "Ya lo he copiado" }));
    await userEvent.click(screen.getByRole("button", { name: "Dar acceso con una cuenta a Abuela" }));
    expect(screen.queryByTestId("invite-link")).toBeNull();
  });

  const openClaim = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Dar acceso con una cuenta a Abuela" }));
    return within(screen.getByRole("dialog"));
  };
  const EMAIL_LABEL = "Enviar por correo a (opcional)";
  const answered = (emailSent: boolean) => () => Response.json({ ...invite, token: "TOKEN", emailSent }, { status: 201 });

  it("RF-NUC-33, RF-NUC-49: con correo se puede enviar el enlace, que se enseña igualmente, y al volver a abrir no queda nada", async () => {
    const sent = await showMembers({}, true, answered(true));
    const dialog = await openClaim();
    await userEvent.type(await dialog.findByLabelText(EMAIL_LABEL), "abuela@fogarr.test");
    await userEvent.click(dialog.getByRole("button", { name: "Crear enlace" }));
    expect((await dialog.findByTestId("invite-email")).textContent).toBe("Enviada a abuela@fogarr.test");
    expect((dialog.getByTestId("invite-link") as HTMLInputElement).value).toContain("/i/TOKEN");
    expect(sent).toEqual([{ claimMemberId: "m3", expiresAt: expect.any(String), email: "abuela@fogarr.test" }]);
    await userEvent.click(dialog.getByRole("button", { name: "Ya lo he copiado" }));
    expect(((await openClaim()).getByLabelText(EMAIL_LABEL) as HTMLInputElement).value).toBe("");
  });

  it("RF-NUC-33, RF-NUC-49: si el correo no sale, lo dice y el enlace sigue ahí para copiarlo", async () => {
    await showMembers({}, true, answered(false));
    const dialog = await openClaim();
    await userEvent.type(await dialog.findByLabelText(EMAIL_LABEL), "abuela@fogarr.test");
    await userEvent.click(dialog.getByRole("button", { name: "Crear enlace" }));
    expect((await dialog.findByRole("alert")).textContent).toBe("No sabemos si el correo ha salido: copia el enlace y mándalo tú");
    expect(dialog.getByTestId("invite-link")).toBeDefined();
  });

  it("RF-NUC-33, RF-NUC-49: el correo es opcional, uno mal escrito no se envía y el límite de envíos dice cuánto esperar", async () => {
    const sent = await showMembers({}, true, () => Response.json({ defined: true, code: "RATE_LIMITED", status: 429, message: "Demasiadas", data: { retryAfterSeconds: 600 } }, { status: 429 }));
    const dialog = await openClaim();
    const field = await dialog.findByLabelText(EMAIL_LABEL);
    await userEvent.type(field, "esto-no-es-un-correo");
    await userEvent.click(dialog.getByRole("button", { name: "Crear enlace" }));
    expect(sent).toEqual([]);
    await userEvent.clear(field);
    await userEvent.type(field, "abuela@fogarr.test");
    await userEvent.click(dialog.getByRole("button", { name: "Crear enlace" }));
    expect((await dialog.findByTestId("claim-member-error")).textContent).toContain("Vuelve a probar en 10 minutos, o crea el enlace sin correo");
    await userEvent.clear(field);
    await userEvent.click(dialog.getByRole("button", { name: "Crear enlace" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).not.toHaveProperty("email");
  });

  it("RF-NUC-33, RF-NUC-49: sin correo en la instancia no se ofrece", async () => {
    await showMembers();
    const dialog = await openClaim();
    expect(dialog.queryByLabelText(EMAIL_LABEL)).toBeNull();
  });

  it("RF-NUC-33 (web): sin permiso para invitar no se ofrece", async () => {
    await showMembers({ permissions: [] });
    expect(screen.queryByRole("button", { name: /^Dar acceso/ })).toBeNull();
  });

  it("RF-NUC-33 (web): con el hogar saldando cuentas, que no admite invitaciones, tampoco", async () => {
    await showMembers({ status: "SETTLING" });
    expect(screen.queryByRole("button", { name: /^Dar acceso/ })).toBeNull();
  });

  it("RF-NUC-33 (web): en «Invitaciones» se distingue para quién es", async () => {
    await renderWithApp(<SettingsInvitesPage household={base} />, { fetch: (request) => Response.json(new URL(request.url).pathname === "/api/v1/meta" ? { features: {} } : { items: [invite], nextCursor: null }) });
    expect((await screen.findByTestId("invite-claim-for")).textContent).toBe("Para vincular a Abuela");
  });
});
