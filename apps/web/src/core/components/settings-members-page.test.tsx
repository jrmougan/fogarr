import { screen, within } from "@testing-library/react";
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

async function showMembers(change: Partial<HouseholdView> = {}): Promise<Array<Record<string, unknown>>> {
  const sent: Array<Record<string, unknown>> = [];
  await renderWithApp(<SettingsMembersPage household={{ ...base, ...change }} />, {
    fetch: async (request) => {
      if (request.method === "GET") return Response.json({ items: members, nextCursor: null });
      sent.push((await request.json()) as Record<string, unknown>);
      return Response.json({ ...invite, token: "TOKEN" }, { status: 201 });
    },
  });
  await screen.findByText("Abuela");
  return sent;
}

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
