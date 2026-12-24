import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Invite, InviteCreated } from "@fogarr/core/contract";
import type { HouseholdView } from "@/core/household";
import { renderWithApp } from "@/testing/render";
import { SettingsInvitesPage } from "./settings-invites-page";

const HOUSEHOLD: HouseholdView = {
  id: "h1",
  name: "Casa",
  type: "HOME",
  status: "ACTIVE",
  icon: null,
  timezone: "Europe/Madrid",
  member: { id: "m1", displayName: "Ana", role: "OWNER" },
  modules: [],
  permissions: ["core.member.invite"],
};
const GUEST = "leo@fogarr.test";
const TOKEN = "abcdefgh-secreto";
const INVITE = {
  id: "i1",
  tokenPrefix: "abcdefgh",
  kind: "MEMBER",
  role: "MEMBER",
  status: "VALID",
  maxUses: 1,
  usedCount: 0,
  expiresAt: "2026-12-30T10:00:00.000Z",
  createdBy: null,
  createdAt: "2026-12-23T10:00:00.000Z",
  revokedAt: null,
} as Invite;

async function show(mail: boolean, options: { items?: Invite[]; answer?: () => Response } = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  await renderWithApp(<SettingsInvitesPage household={HOUSEHOLD} />, {
    fetch: async (request) => {
      if (new URL(request.url).pathname === "/api/v1/meta") return Response.json({ features: { mail } });
      if (request.method === "GET") return Response.json({ items: options.items ?? [], nextCursor: null });
      bodies.push((await request.json()) as Record<string, unknown>);
      return options.answer?.() ?? Response.json({ ...INVITE, token: TOKEN } satisfies InviteCreated, { status: 201 });
    },
  });
  return bodies;
}
const created = (emailSent: boolean) => () => Response.json({ ...INVITE, token: TOKEN, emailSent } satisfies InviteCreated, { status: 201 });
const create = () => userEvent.click(screen.getByRole("button", { name: "Crear enlace" }));
const fillEmail = async () => userEvent.type(await screen.findByLabelText("Enviar por correo a (opcional)"), GUEST);
const link = async () => ((await screen.findByTestId("invite-link")) as HTMLInputElement).value;

describe("RF-NUC-49 (web): enviar la invitación por correo", () => {
  it("sin correo en la instancia no se ofrece ni se envía", async () => {
    const bodies = await show(false);
    await create();
    expect(await link()).toContain(`/i/${TOKEN}`);
    expect(bodies[0]).not.toHaveProperty("email");
    expect(screen.queryByLabelText(/correo/)).toBeNull();
    expect(screen.queryByTestId("invite-email")).toBeNull();
  });

  it("enviada: dice a quién, enseña el enlace y vacía el campo", async () => {
    const bodies = await show(true, { answer: created(true) });
    await fillEmail();
    await create();
    expect(await link()).toContain(`/i/${TOKEN}`);
    expect(screen.getByTestId("invite-email").textContent).toBe(`Enviada a ${GUEST}`);
    expect(bodies[0]).toMatchObject({ email: GUEST });
    expect((screen.getByLabelText("Enviar por correo a (opcional)") as HTMLInputElement).value).toBe("");
  });

  it("si el correo no sale, el enlace existe y se pide mandarlo a mano", async () => {
    await show(true, { answer: created(false) });
    await fillEmail();
    await create();
    expect(await link()).toContain(`/i/${TOKEN}`);
    expect(screen.getByRole("alert").textContent).toBe("No sabemos si el correo ha salido: copia el enlace y mándalo tú");
  });

  it("es opcional: sin escribirlo no se dice nada del envío", async () => {
    const bodies = await show(true);
    await screen.findByLabelText("Enviar por correo a (opcional)");
    await create();
    await link();
    expect(bodies[0]).not.toHaveProperty("email");
    expect(screen.queryByTestId("invite-email")).toBeNull();
  });

  it("al llegar al límite de envíos dice cuánto esperar", async () => {
    await show(true, { answer: () => Response.json({ defined: true, code: "RATE_LIMITED", status: 429, message: "Demasiadas", data: { retryAfterSeconds: 600 } }, { status: 429 }) });
    await fillEmail();
    await create();
    expect((await screen.findByRole("alert")).textContent).toContain("Vuelve a probar en 10 minutos, o crea el enlace sin correo");
  });

  it("la lista dice a quién se envió cada una", async () => {
    await show(true, { items: [{ ...INVITE, sentToEmail: GUEST }] });
    await waitFor(() => expect(screen.getByTestId("invites-list").textContent).toContain(`Enviada a ${GUEST}`));
  });
});
