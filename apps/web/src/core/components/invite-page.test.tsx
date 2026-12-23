import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvitePreview } from "@fogarr/core/contract";
import { renderWithApp } from "@/testing/render";
import { InvitePage } from "./invite-page";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => navigate,
  useRouter: () => ({ invalidate: vi.fn() }),
}));

const NAMED: InvitePreview = { status: "valid", claim: true, claimMember: { displayName: "Abuela" }, kind: "MEMBER", household: { name: "Casa", type: "HOME" }, invitedBy: "Ana", role: "MEMBER", alreadyMember: false };

async function show(preview: InvitePreview, signedIn: boolean, claim?: () => Response) {
  await renderWithApp(<InvitePage token="t" signedIn={signedIn} />, {
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/invites/preview")) return Response.json(preview);
      if (path.endsWith("/invites/claim")) return claim?.() ?? Response.json({ householdId: "h1", memberId: "m3", role: "MEMBER" });
      return new Response(null, { status: 503 });
    },
  });
}
const conflict = (code: string, message: string) => () => Response.json({ defined: true, code, status: 409, message }, { status: 409 });

beforeEach(() => vi.clearAllMocks());

describe("invitación para ocupar la ficha de un miembro", () => {
  it("RF-NUC-33 (web): con sesión, dice de quién es la ficha y qué se hereda antes de aceptar", async () => {
    await show(NAMED, true);
    expect((await screen.findByTestId("invite-claim")).textContent).toBe("Vas a ocupar la ficha de Abuela: su saldo, sus gastos y sus tareas pasarán a ser tuyos. Si no eres Abuela, no sigas");
    expect(screen.queryByRole("button", { name: "Unirme al hogar" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Soy Abuela, unirme" }));
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: "/h/$householdId", params: { householdId: "h1" } })));
  });

  it("RF-NUC-33 (web): sin sesión avisa sin decir el nombre, también antes de crear la cuenta", async () => {
    await show({ status: "valid", claim: true }, false);
    expect((await screen.findByTestId("invite-claim")).textContent).toContain("Quien lo use ocupará su ficha");
    expect(screen.getByText(/Al crear la cuenta ocupas la ficha/)).toBeDefined();
    expect(screen.getByTestId("register-form")).toBeDefined();
  });

  it("RF-NUC-33 (web): un enlace normal no avisa de nada", async () => {
    const { claim: _claim, claimMember: _member, ...plain } = NAMED;
    await show(plain, true);
    expect(await screen.findByRole("button", { name: "Unirme al hogar" })).toBeDefined();
    expect(screen.queryByTestId("invite-claim")).toBeNull();
  });

  it("RF-NUC-33 (web): si esa persona ya tiene cuenta, lo dice, al abrirlo", async () => {
    await show({ status: "claimed", claim: true }, true);
    expect((await screen.findByTestId("invite-invalid")).dataset["reason"]).toBe("claimed");
  });

  it("RF-NUC-33 (web): si alguien se adelanta al aceptar, lo dice", async () => {
    await show(NAMED, true, conflict("MEMBER_ALREADY_CLAIMED", "Ese miembro ya tiene una cuenta"));
    await userEvent.click(await screen.findByRole("button", { name: "Soy Abuela, unirme" }));
    expect((await screen.findByTestId("invite-claim-error")).textContent).toContain("ya tiene cuenta o que ya no está en el hogar");
  });

  it("RF-NUC-33 (web): quien ya tuvo ficha propia recibe la explicación del servidor", async () => {
    await show(NAMED, true, conflict("CLAIM_HAS_MEMBERSHIP", "Ya tuviste tu propia ficha en este hogar"));
    await userEvent.click(await screen.findByRole("button", { name: "Soy Abuela, unirme" }));
    expect((await screen.findByTestId("invite-claim-error")).textContent).toBe("Ya tuviste tu propia ficha en este hogar");
  });
});
