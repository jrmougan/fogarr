import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { API_REVISION } from "@fogarr/api/revision";
import type { ServerMeta } from "@fogarr/core/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { ForgotPasswordPage } from "./forgot-password-page";
import { LoginPage } from "./login-page";
import { ResetPasswordPage } from "./reset-password-page";

const location = vi.hoisted(() => ({ hash: "" }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(async () => undefined),
  useLocation: () => location.hash,
}));
beforeEach(() => {
  location.hash = "";
});

const error = (status: number, code: string, message: string, data?: object) => Response.json({ defined: true, code, status, message, data }, { status });

/** Servidor de mentira: `meta` con o sin correo y, para lo demás, la respuesta de la prueba. */
async function show(page: ReactNode, mail: boolean, answer: () => Response = () => new Response(null, { status: 500 })) {
  const bodies: unknown[] = [];
  await renderWithApp(<>{page}</>, {
    fetch: async (request) => {
      if (new URL(request.url).pathname === "/api/v1/meta") {
        return Response.json({
          app: "fogarr",
          instanceName: "Casa de pruebas",
          serverVersion: "1.2.3",
          api: { version: 1, revision: API_REVISION, minClientRevision: 1 },
          features: { push: "off", ocr: false, ephemeral: false, oidc: false, mail },
        } satisfies ServerMeta);
      }
      bodies.push(await request.json());
      return answer();
    },
  });
  return bodies;
}
const forgotLink = () => screen.getByRole("link", { name: "¿Has olvidado la contraseña?" }).getAttribute("href");
async function ask(email = "ana@fogarr.test") {
  await userEvent.type(await screen.findByLabelText("Correo electrónico"), email);
  await userEvent.click(screen.getByRole("button", { name: "Enviar el enlace" }));
}

describe("RF-NUC-13 (web): «he olvidado la contraseña»", () => {
  it("el enlace del inicio de sesión lleva a pedirlo por correo solo si la instancia lo envía", async () => {
    await show(<LoginPage redirectTo={null} />, true);
    await waitFor(() => expect(forgotLink()).toBe("/forgot-password"));
  });

  it("sin correo todo queda como estaba: el enlace lleva a la explicación, y la página directa la enseña", async () => {
    const { unmount } = await renderWithApp(<LoginPage redirectTo={null} />);
    expect(forgotLink()).toBe("/reset-password");
    unmount();
    await show(<ForgotPasswordPage />, false);
    expect((await screen.findByTestId("reset-help")).textContent).toContain("Este servidor no envía correos");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("tras enviarlo dice lo mismo haya cuenta o no", async () => {
    const bodies = await show(<ForgotPasswordPage />, true, () => Response.json({ accepted: true }, { status: 202 }));
    await ask();
    await waitFor(() => expect(screen.getByTestId("forgot-password-done").textContent).toContain("Si hay una cuenta con contraseña con ese correo"));
    expect(bodies).toEqual([{ email: "ana@fogarr.test" }]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("con demasiados intentos dice cuánto esperar y conserva lo escrito", async () => {
    await show(<ForgotPasswordPage />, true, () => error(429, "RATE_LIMITED", "Demasiadas peticiones", { retryAfterSeconds: 61 }));
    await ask();
    expect((await screen.findByRole("alert")).textContent).toBe("Demasiados intentos. Vuelve a probar en 2 minutos");
    expect((screen.getByLabelText("Correo electrónico") as HTMLInputElement).value).toBe("ana@fogarr.test");
    expect(screen.getByTestId("forgot-password-done").textContent).toBe("");
  });

  const openExpiredLink = async (mail: boolean) => {
    location.hash = "#token=abc";
    await show(<ResetPasswordPage />, mail, () => error(403, "RESET_LINK_INVALID", "El enlace no es válido o ha caducado. Pide uno nuevo a quien administra el servidor"));
    await userEvent.type(screen.getByLabelText("Contraseña nueva"), "una-contraseña-larga");
    await userEvent.type(screen.getByLabelText("Repite la contraseña nueva"), "una-contraseña-larga");
    await userEvent.click(screen.getByRole("button", { name: "Guardar la contraseña" }));
    return (await screen.findByTestId("reset-error")).textContent;
  };

  it("un enlace caducado ofrece pedir otro si hay correo", async () => {
    expect(await openExpiredLink(true)).toBe("El enlace no es válido o ha caducado. Puedes pedir otro");
    expect(screen.getByRole("link", { name: "Pedir un enlace por correo" }).getAttribute("href")).toBe("/forgot-password");
  });

  it("sin correo, un enlace caducado remite a quien administra", async () => {
    expect(await openExpiredLink(false)).toContain("Pide uno nuevo a quien administra el servidor");
    expect(screen.queryByRole("link", { name: "Pedir un enlace por correo" })).toBeNull();
  });
});
