import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithApp } from "@/testing/render";
import { LoginPage } from "./login-page";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async () => undefined),
  /** Respuesta de `GET /api/v1/me` tras iniciar sesión. */
  me: { status: 401 },
}));

// Sin enrutador: `Link` como enlace y `navigate` espiado.
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => mocks.navigate,
}));

// El servidor acepta las credenciales (Better Auth responde 200).
vi.mock("@/core/auth/client", () => ({
  signIn: vi.fn(async () => ({ ok: true })),
  signOut: vi.fn(async () => true),
}));

// La API del contrato de la web, sin red: `me` responde lo que diga la prueba.
vi.mock("@/core/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/core/api")>();
  const { createApiClient, createApiQueryUtils } = await import("@fogarr/api/client");
  const client = createApiClient({
    baseUrl: "http://fogarr.test/api/v1",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      if (new URL(request.url).pathname === "/api/v1/me" && mocks.me.status === 401) {
        return Response.json({ defined: true, code: "UNAUTHORIZED", status: 401, message: "Sin sesión" }, { status: 401 });
      }
      return Response.json(
        { id: "u1", name: "Ana", email: "ana@fogarr.test", image: null, locale: null, isInstanceAdmin: true, households: [] },
        { status: 200 },
      );
    },
  });
  return { ...original, api: createApiQueryUtils(client) };
});

beforeEach(() => {
  mocks.navigate.mockClear();
  mocks.me.status = 401;
});

async function submit() {
  await userEvent.type(screen.getByLabelText("Correo electrónico"), "ana@fogarr.test");
  await userEvent.type(screen.getByLabelText("Contraseña"), "una-contraseña-larga");
  await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
}

describe("RF-NUC-11 (cookie descartada): inicio de sesión correcto sin sesión guardada", () => {
  it("si `me` responde 401 tras entrar, explica el problema y vuelve a habilitar el botón", async () => {
    await renderWithApp(<LoginPage redirectTo={null} />);
    await submit();
    const alert = await screen.findByTestId("sign-in-error");
    expect(alert.textContent).toContain("el navegador no ha guardado la sesión");
    expect((screen.getByRole("button", { name: "Entrar" }) as HTMLButtonElement).disabled).toBe(false);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("con la sesión guardada, entra y navega al destino", async () => {
    mocks.me.status = 200;
    await renderWithApp(<LoginPage redirectTo="/h/h1" />);
    await submit();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ href: "/h/h1", replace: true }));
    expect(screen.queryByTestId("sign-in-error")).toBeNull();
  });
});
