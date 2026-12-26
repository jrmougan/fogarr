import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { AccountSecurity } from "@fogarr/core/contract";
import { renderWithApp } from "@/testing/render";
import { AccountSecurityPage } from "./account-security-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const ADDRESS = "ana-actual@fogarr.test";
const NEXT = "ana-nueva@fogarr.test";
const PASSWORD = "una-contraseña-larga-y-única";
type Email = NonNullable<AccountSecurity["email"]>;

interface Options {
  mail?: boolean;
  email?: Partial<Email> | null;
  hasPassword?: boolean;
  recentlySignedIn?: boolean;
  /** Respuesta a pedir un enlace; por defecto se acepta. */
  answer?: () => Response;
}

const failed = (status: number, code: string, message: string, data?: object) => () => Response.json({ defined: true, code, status, message, data }, { status });

let queryClient: QueryClient;
function Page() {
  const client = useQueryClient();
  useEffect(() => {
    queryClient = client;
  }, [client]);
  return <AccountSecurityPage ssoError={null} />;
}

async function show({ mail = true, email = {}, hasPassword = true, recentlySignedIn = false, answer }: Options = {}) {
  const state: Email = { address: ADDRESS, verified: false, pendingAddress: null, ...email };
  const sent: Array<{ path: string; body: unknown }> = [];
  await renderWithApp(<Page />, {
    fetch: async (request) => {
      const path = new URL(request.url).pathname.replace("/api/v1/", "");
      if (path === "meta") return Response.json({ features: { mail } });
      if (path === "me/security") {
        return Response.json({
          hasPassword,
          twoFactor: { enabled: false, recoveryCodesLeft: 0 },
          sso: { available: false, linked: false },
          ...(email === null ? {} : { email: state }),
        } satisfies AccountSecurity);
      }
      if (path === "me/removal-check") {
        return Response.json({ method: hasPassword ? "password" : "signIn", recentlySignedIn, blockers: [], lastAdmin: false, sharedHouseholds: [], personalHouseholdId: null });
      }
      if (!path.startsWith("me/email")) return Response.json({ items: [], nextCursor: null });
      const body = (await request.json()) as { email?: string };
      sent.push({ path, body });
      const response = answer?.() ?? Response.json({ accepted: true }, { status: 202 });
      if (response.ok && body.email) state.pendingAddress = body.email;
      return response;
    },
  });
  await screen.findByTestId("two-factor-status");
  return sent;
}

const openForm = async () => userEvent.click(await screen.findByTestId("email-change-open"));
async function fillForm(email = NEXT, password = PASSWORD): Promise<void> {
  await userEvent.type(await screen.findByLabelText("Correo nuevo"), email);
  await userEvent.type(screen.getByLabelText("Tu contraseña"), password);
  await userEvent.click(screen.getByRole("button", { name: "Enviar el enlace" }));
}

describe("el correo en «Seguridad»: verificarlo", () => {
  it("RF-NUC-176: es la primera tarjeta; sin verificar lo indica, explica que no se pierde nada y envía el enlace solo al pedirlo", async () => {
    const sent = await show();
    expect((await screen.findByTestId("email-status")).textContent).toBe("Sin verificar");
    expect(screen.getAllByRole("heading", { level: 2 })[0]?.textContent).toBe("Correo electrónico");
    expect(screen.getByTestId("account-email").textContent).toContain("Puedes seguir usando todo igual");
    expect(sent).toEqual([]);
    await userEvent.click(screen.getByTestId("email-verify"));
    await waitFor(() => expect(screen.getByTestId("email-verify-sent").textContent).toContain(`Enlace enviado a ${ADDRESS}`));
    expect(sent).toEqual([{ path: "me/email/verification", body: {} }]);
  });

  it("RF-NUC-176: ya verificado no ofrece verificarlo", async () => {
    await show({ email: { verified: true } });
    expect((await screen.findByTestId("email-status")).textContent).toBe("Verificado");
    expect(screen.queryByTestId("email-verify")).toBeNull();
  });

  it("RF-NUC-176: con demasiados enlaces dice cuánto esperar", async () => {
    await show({ answer: failed(429, "RATE_LIMITED", "Demasiadas peticiones", { retryAfterSeconds: 601 }) });
    await userEvent.click(await screen.findByTestId("email-verify"));
    expect((await screen.findByTestId("email-error")).textContent).toBe("Demasiados intentos. Vuelve a probar en 11 minutos");
    expect(screen.getByTestId("email-verify-sent").textContent).toBe("");
  });

  it("RF-NUC-176, RF-NUC-177: sin correo en la instancia solo se ve la dirección y por qué no se puede cambiar", async () => {
    await show({ mail: false });
    const card = screen.getByTestId("account-email");
    await waitFor(() => expect(card.textContent).toContain("este servidor tiene que poder enviar mensajes"));
    expect(card.textContent).toContain(ADDRESS);
    expect(card.querySelector("button")).toBeNull();
    expect(screen.queryByTestId("email-status")).toBeNull();
  });

  it("RF-NUC-176: con un servidor anterior, que no dice el correo, no hay tarjeta", async () => {
    await show({ email: null });
    expect(screen.queryByTestId("account-email")).toBeNull();
  });
});

describe("el correo en «Seguridad»: cambiarlo", () => {
  it("RF-NUC-177: pide el correo nuevo y la contraseña, dice que falta abrir el enlace y no deja la contraseña en ningún sitio", async () => {
    const sent = await show();
    await openForm();
    await fillForm();
    await waitFor(() => expect(screen.getByTestId("email-change-sent").textContent).toContain(`Si ${NEXT} se puede usar, le llegará un enlace`));
    expect(sent).toEqual([{ path: "me/email", body: { email: NEXT, password: PASSWORD } }]);
    expect(screen.queryByTestId("email-change-form")).toBeNull();
    expect(screen.getByTestId("account-email").textContent).toContain(ADDRESS);
    expect(document.activeElement).toBe(screen.getByTestId("email-change-open"));
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map((entry) => entry.state))).not.toContain(PASSWORD);
    await openForm();
    expect(((await screen.findByLabelText("Tu contraseña")) as HTMLInputElement).value).toBe("");
  });

  it("RF-NUC-177: un cambio a medias se ve al volver, y el correo sigue siendo el de antes", async () => {
    await show({ email: { pendingAddress: NEXT } });
    expect((await screen.findByTestId("email-pending")).textContent).toBe(`Falta abrir el enlace enviado a ${NEXT}. Hasta entonces, tu correo no cambia`);
    expect(screen.getByTestId("account-email").textContent).toContain(ADDRESS);
  });

  it.each([
    ["la contraseña mala", failed(403, "PASSWORD_INCORRECT", "La contraseña actual no es correcta"), "La contraseña actual no es correcta"],
    ["el mismo correo", failed(409, "EMAIL_UNCHANGED", "Ese ya es el correo de tu cuenta"), "Ese ya es el correo de tu cuenta"],
    ["demasiados intentos", failed(429, "RATE_LIMITED", "Demasiadas", { retryAfterSeconds: 60 }), "Demasiados intentos. Vuelve a probar en 1 minuto"],
  ])("RF-NUC-177: con %s lo dice, conserva el correo escrito y vacía la contraseña", async (_name, answer, message) => {
    await show({ answer });
    await openForm();
    await fillForm();
    expect((await screen.findByTestId("email-error")).textContent).toBe(message);
    expect((screen.getByLabelText("Correo nuevo") as HTMLInputElement).value).toBe(NEXT);
    expect((screen.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
    expect(screen.getByTestId("email-change-sent").textContent).toBe("");
  });

  it("RF-NUC-177: una cuenta sin contraseña vuelve a entrar antes de escribir nada", async () => {
    await show({ hasPassword: false });
    await openForm();
    expect(await screen.findByRole("button", { name: "Volver a entrar" })).toBeDefined();
    expect(screen.queryByLabelText("Correo nuevo")).toBeNull();
    expect(screen.queryByRole("button", { name: "Enviar el enlace" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByTestId("email-change-form")).toBeNull();
  });

  it("RF-NUC-177: una cuenta sin contraseña que acaba de entrar solo escribe el correo", async () => {
    const sent = await show({ hasPassword: false, recentlySignedIn: true });
    await openForm();
    await userEvent.type(await screen.findByLabelText("Correo nuevo"), `${NEXT}{Enter}`);
    await waitFor(() => expect(sent).toEqual([{ path: "me/email", body: { email: NEXT } }]));
  });
});
