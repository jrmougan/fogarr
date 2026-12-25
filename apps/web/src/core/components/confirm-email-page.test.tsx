import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { ConfirmEmailPage } from "./confirm-email-page";

const router = vi.hoisted(() => ({ hash: "", navigate: vi.fn(async () => undefined) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children }: { to: string; search?: object; children: ReactNode }) => (
    <a href={to} data-search={search ? JSON.stringify(search) : undefined}>
      {children}
    </a>
  ),
  useNavigate: () => router.navigate,
  useLocation: () => router.hash,
}));

const TOKEN = "token-largo-y-único-de-esta-prueba-0123456789";
beforeEach(() => {
  router.hash = `#token=${TOKEN}`;
  router.navigate.mockClear();
});

const EMAIL = "ana-nueva@fogarr.test";
const failed = (status: number, code: string, data?: object) => () => Response.json({ defined: true, code, status, message: "Texto del servidor", data }, { status });

async function show(answer: () => Response = () => Response.json({ email: EMAIL, changed: true }), signedIn = true) {
  const bodies: unknown[] = [];
  const view = await renderWithApp(<ConfirmEmailPage signedIn={signedIn} />, {
    fetch: async (request) => {
      bodies.push(await request.json());
      return answer();
    },
  });
  return { bodies, view };
}
const submit = () => userEvent.click(screen.getByTestId("confirm-email-submit"));
const done = () => screen.getByTestId("confirm-email-done").textContent;

describe("la página que confirma el correo", () => {
  it("RF-NUC-176: abrir el enlace no confirma nada: quita el token de la dirección y espera al botón", async () => {
    const { bodies, view } = await show(() => Response.json({ email: EMAIL, changed: false }));
    expect(router.navigate).toHaveBeenCalledWith({ to: "/confirm-email", replace: true });
    expect(view.container.innerHTML).not.toContain(TOKEN);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(bodies).toEqual([]);
    await submit();
    await waitFor(() => expect(done()).toBe(`Listo: ${EMAIL} está verificado`));
    expect(bodies).toEqual([{ token: TOKEN }]);
    expect(screen.queryByTestId("confirm-email-submit")).toBeNull();
    expect(screen.getByRole("link", { name: "Ir a Seguridad" }).getAttribute("href")).toBe("/account/security");
  });

  it("RF-NUC-177: al completar un cambio dice cuál es ahora el correo de la cuenta", async () => {
    await show();
    await submit();
    await waitFor(() => expect(done()).toContain(`el correo de tu cuenta es ahora ${EMAIL}`));
  });

  it("RF-NUC-176: sin sesión pide entrar y volver a abrir el enlace, sin pasar el token a ningún sitio", async () => {
    const { bodies, view } = await show(undefined, false);
    expect(screen.getByTestId("confirm-email-sign-in").textContent).toContain("Entra y vuelve a abrir el enlace del mensaje: sigue valiendo");
    const link = screen.getByRole("link", { name: "Iniciar sesión" });
    expect(link.getAttribute("href")).toBe("/login");
    expect(link.dataset["search"]).toBeUndefined();
    expect(view.container.innerHTML).not.toContain(TOKEN);
    expect(screen.queryByTestId("confirm-email-submit")).toBeNull();
    expect(bodies).toEqual([]);
  });

  it("RF-NUC-176: con la sesión caducada al pulsar, también", async () => {
    await show(failed(401, "UNAUTHORIZED"));
    await submit();
    expect((await screen.findByTestId("confirm-email-sign-in")).textContent).toContain("vuelve a abrir el enlace");
    expect(screen.queryByTestId("confirm-email-submit")).toBeNull();
  });

  it.each([
    ["que no vale", failed(403, "EMAIL_LINK_INVALID")],
    ["recortado", failed(400, "BAD_REQUEST")],
  ])("RF-NUC-176: un enlace %s lo explica y lleva a pedir otro", async (_name, answer) => {
    await show(answer);
    await submit();
    expect((await screen.findByTestId("confirm-email-invalid")).textContent).toContain("ha caducado, ya se ha usado, es de otra cuenta");
    expect(screen.getByRole("link", { name: "Ir a Seguridad" })).toBeDefined();
    expect(done()).toBe("");
  });

  it("RF-NUC-176: tras un fallo pasajero o demasiados intentos se puede repetir", async () => {
    let answer = failed(429, "RATE_LIMITED", { retryAfterSeconds: 120 });
    await show(() => answer());
    await submit();
    expect((await screen.findByTestId("confirm-email-error")).textContent).toBe("Demasiados intentos. Vuelve a probar en 2 minutos");
    answer = () => Response.json({ email: EMAIL, changed: false });
    await submit();
    await waitFor(() => expect(done()).toContain("está verificado"));
  });

  it("RF-NUC-176: sin token dice para qué es la página", async () => {
    router.hash = "";
    await show();
    expect(screen.getByTestId("confirm-email").textContent).toContain("comprueba que está completo");
    expect(screen.queryByTestId("confirm-email-submit")).toBeNull();
    expect(router.navigate).not.toHaveBeenCalled();
  });
});
