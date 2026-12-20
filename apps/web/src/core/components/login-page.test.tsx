import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { API_REVISION } from "@fogarr/api/revision";
import type { ServerMeta } from "@fogarr/core/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signIn, startSso, verifySecondFactor } from "@/core/auth";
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

// El servidor acepta las credenciales (Better Auth responde 200) salvo que la prueba diga otra cosa.
vi.mock("@/core/auth/client", () => ({
  signIn: vi.fn(async () => ({ ok: true })),
  signOut: vi.fn(async () => true),
  startSso: vi.fn(async () => ({ ok: true })),
  startSsoLink: vi.fn(async () => ({ ok: true })),
  verifySecondFactor: vi.fn(async () => ({ ok: true })),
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
  vi.clearAllMocks();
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

/** `GET /api/v1/meta` con o sin proveedor de SSO. */
const metaWith = (oidc: boolean) => () =>
  Response.json({
    app: "fogarr",
    instanceName: "Casa de pruebas",
    serverVersion: "1.2.3",
    api: { version: 1, revision: API_REVISION, minClientRevision: 1 },
    features: { push: "off", ocr: false, ephemeral: false, oidc },
  } satisfies ServerMeta);

describe("segundo paso del inicio de sesión", () => {
  it("RF-NUC-15 (segundo paso): tras la contraseña pide el código en la misma página y, al acertar, va al destino", async () => {
    mocks.me.status = 200;
    vi.mocked(signIn).mockResolvedValueOnce({ ok: false, reason: "twoFactor" });
    await renderWithApp(<LoginPage redirectTo="/h/h1" />);
    await submit();
    const code = (await screen.findByLabelText("Código")) as HTMLInputElement;
    expect(document.activeElement).toBe(code);
    expect(code.inputMode).toBe("numeric");
    expect(code.autocomplete).toBe("one-time-code");
    expect(screen.queryByLabelText("Contraseña")).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
    await userEvent.type(code, "123456{Enter}");
    expect(verifySecondFactor).toHaveBeenCalledWith("123456", "totp");
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ href: "/h/h1", replace: true }));
  });

  it("RF-NUC-15 (código incorrecto): lo dice, vacía el campo y deja el cursor en él", async () => {
    vi.mocked(verifySecondFactor).mockResolvedValueOnce({ ok: false, reason: "invalidCode" });
    await renderWithApp(<LoginPage redirectTo={null} secondStep />);
    await userEvent.type(screen.getByLabelText("Código"), "000000{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("El código no es correcto");
    const code = screen.getByLabelText("Código") as HTMLInputElement;
    expect(code.value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(code));
  });

  it("RF-NUC-15 (reto caducado o agotado): vuelve a la contraseña y lo explica", async () => {
    vi.mocked(verifySecondFactor).mockResolvedValueOnce({ ok: false, reason: "expired" });
    await renderWithApp(<LoginPage redirectTo={null} secondStep />);
    await userEvent.type(screen.getByLabelText("Código"), "123456{Enter}");
    expect((await screen.findByTestId("sign-in-error")).textContent).toContain("Vuelve a entrar");
    expect(screen.getByLabelText("Contraseña")).toBeDefined();
  });

  it("RF-NUC-15 (código de recuperación): se puede usar en lugar del código, y volver a empezar", async () => {
    vi.mocked(verifySecondFactor).mockResolvedValueOnce({ ok: false, reason: "invalidCode" });
    await renderWithApp(<LoginPage redirectTo={null} secondStep />);
    await userEvent.click(screen.getByRole("button", { name: "Usar un código de recuperación" }));
    await userEvent.type(screen.getByLabelText("Código de recuperación"), "ABCD-EFGH-JKMN-PQRS{Enter}");
    expect(verifySecondFactor).toHaveBeenCalledWith("ABCD-EFGH-JKMN-PQRS", "recovery");
    expect((await screen.findByRole("alert")).textContent).toContain("código de recuperación no es correcto");
    await userEvent.click(screen.getByRole("button", { name: "Volver a empezar" }));
    expect(screen.getByLabelText("Contraseña")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("RF-NUC-15 (cookie descartada tras el código): vuelve al primer paso con la explicación", async () => {
    await renderWithApp(<LoginPage redirectTo={null} secondStep />);
    await userEvent.type(screen.getByLabelText("Código"), "123456{Enter}");
    expect((await screen.findByTestId("sign-in-error")).textContent).toContain("el navegador no ha guardado la sesión");
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});

describe("inicio de sesión con SSO", () => {
  it("RF-NUC-16 (botón): sin proveedor configurado no aparece «Entrar con SSO»", async () => {
    await renderWithApp(<LoginPage redirectTo={null} />, { fetch: metaWith(false) });
    await screen.findByTestId("instance-name");
    expect(screen.queryByTestId("sign-in-sso")).toBeNull();
  });

  it("RF-NUC-16 (botón y destino): conserva el destino completo, también el de vincular un dispositivo", async () => {
    const target = "/pair?code_challenge=abc&state=x%2By&redirect_uri=fogarr%3A%2F%2Fpair";
    await renderWithApp(<LoginPage redirectTo={target} />, { fetch: metaWith(true) });
    await userEvent.click(await screen.findByRole("button", { name: "Entrar con SSO" }));
    expect(startSso).toHaveBeenCalledWith(target);
  });

  it("RF-NUC-16 (proveedor caído): lo dice y sigue ofreciendo la contraseña", async () => {
    vi.mocked(startSso).mockResolvedValueOnce({ ok: false, reason: "ssoUnavailable" });
    await renderWithApp(<LoginPage redirectTo={null} />, { fetch: metaWith(true) });
    await userEvent.click(await screen.findByRole("button", { name: "Entrar con SSO" }));
    expect((await screen.findByTestId("sign-in-error")).textContent).toContain("El proveedor de inicio de sesión no responde");
    expect((screen.getByRole("button", { name: "Entrar" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("RF-NUC-16 (rechazo con mensaje claro): sin cuenta previa, explica a quién pedirla; sin vincular, dónde vincularla", async () => {
    const { unmount } = await renderWithApp(<LoginPage redirectTo={null} ssoError="not_allowed" />);
    expect(screen.getByRole("alert").textContent).toContain("Pide a quien administra el servidor una invitación");
    unmount();
    await renderWithApp(<LoginPage redirectTo={null} ssoError="not_linked" />);
    expect(screen.getByRole("alert").textContent).toContain("Entra con tu contraseña y vincúlala en Mi cuenta → Seguridad");
  });
});
