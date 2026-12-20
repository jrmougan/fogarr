import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSecurity, SsoError } from "@fogarr/core/contract";
import { startSsoLink } from "@/core/auth";
import { renderWithApp } from "@/testing/render";
import { AccountSecurityPage } from "./account-security-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));
vi.mock("@/core/auth/client", () => ({ startSsoLink: vi.fn(async () => ({ ok: true })) }));

const SECRET = "JBSWY3DPEHPK3PXP";
const CODES = ["AAAA-BBBB-CCCC-DDDD", "EEEE-FFFF-GGGG-HHHH"];
const PASSWORD = "una-contraseña-larga";

/** Servidor de mentira: guarda el estado de la cuenta y acepta `123456` y los códigos de recuperación. */
function account(initial: Partial<{ hasPassword: boolean; enabled: boolean; left: number; available: boolean; linked: boolean }> = {}) {
  const state = { hasPassword: true, enabled: false, left: 0, available: false, linked: false, notStarted: false, ...initial };
  const fail = (code: string, status: number, message: string) => Response.json({ defined: true, code, status, message }, { status });
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname.replace("/api/v1/me/", "");
    if (path === "security") {
      return Response.json({
        hasPassword: state.hasPassword,
        twoFactor: { enabled: state.enabled, recoveryCodesLeft: state.left },
        sso: { available: state.available, linked: state.linked },
      } satisfies AccountSecurity);
    }
    const input = (await request.json()) as { password?: string; code?: string };
    if (input.password !== undefined && input.password !== PASSWORD) return fail("PASSWORD_INCORRECT", 403, "La contraseña actual no es correcta");
    if (input.code !== undefined && input.code !== "123456") return fail("TWO_FACTOR_CODE_INVALID", 403, "El código no es correcto o ya se ha usado");
    switch (path) {
      case "two-factor":
        return Response.json({ secret: SECRET, otpauthUri: `otpauth://totp/fogarr:ana?secret=${SECRET}` }, { status: 201 });
      case "two-factor/confirm":
        if (state.notStarted) return fail("TWO_FACTOR_NOT_STARTED", 409, "La activación ha caducado. Empieza de nuevo");
        Object.assign(state, { enabled: true, left: 10 });
        return Response.json({ recoveryCodes: CODES, revokedSessions: 1 });
      case "two-factor/recovery-codes":
        state.left = 10;
        return Response.json({ recoveryCodes: CODES });
      case "two-factor/disable":
        Object.assign(state, { enabled: false, left: 0 });
        return Response.json({ disabled: true });
      case "sso/unlink":
        state.linked = false;
        return Response.json({ unlinked: true });
      default:
        return new Response(null, { status: 404 });
    }
  };
  return { state, fetch };
}

let queryClient: QueryClient;
function Page({ ssoError = null }: { ssoError?: SsoError | null }) {
  const client = useQueryClient();
  useEffect(() => {
    queryClient = client;
  }, [client]);
  return <AccountSecurityPage ssoError={ssoError} />;
}

/** Todo lo que TanStack Query tiene guardado: no debe contener secretos. */
const cached = () =>
  JSON.stringify([
    queryClient.getMutationCache().getAll().map((entry) => entry.state),
    queryClient.getQueryCache().getAll().map((entry) => entry.state.data),
  ]);

const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));

async function prove(code?: string, password = PASSWORD): Promise<void> {
  await userEvent.type(screen.getByLabelText("Tu contraseña"), password);
  if (code) await userEvent.type(screen.getByLabelText("Código de verificación"), code);
}

beforeEach(() => vi.clearAllMocks());

describe("verificación en dos pasos", () => {
  it("RF-NUC-15 (activar): contraseña → QR y secreto → código → códigos de recuperación una sola vez, sin dejar nada en la caché", async () => {
    const { fetch } = account();
    await renderWithApp(<Page />, { fetch });
    expect((await screen.findByTestId("two-factor-status")).textContent).toBe("Desactivada");
    await click("Activar");
    await prove(undefined, "otra-cosa");
    await click("Continuar");
    expect((await screen.findByTestId("security-proof-error")).textContent).toBe("La contraseña actual no es correcta");
    await prove();
    await click("Continuar");

    expect((await screen.findByTestId("two-factor-secret")).textContent).toBe("JBSW Y3DP EHPK 3PXP");
    expect(screen.getByTestId("qr-code").getAttribute("data-content")).toBe(`otpauth://totp/fogarr:ana?secret=${SECRET}`);
    expect(document.activeElement).toBe(screen.getByLabelText("Código de 6 cifras"));
    await userEvent.type(screen.getByLabelText("Código de 6 cifras"), "000000{Enter}");
    expect((await screen.findByTestId("two-factor-scan-error")).textContent).toContain("El código no es correcto");
    expect(screen.getByTestId("two-factor-status").textContent).toBe("Desactivada");
    await userEvent.type(screen.getByLabelText("Código de 6 cifras"), "123456{Enter}");

    const list = await screen.findByTestId("recovery-codes-list");
    expect([...list.querySelectorAll("li")].map((item) => item.textContent)).toEqual(CODES);
    expect(screen.getByText(/Se ha cerrado 1 sesión en otro navegador/)).toBeDefined();
    expect(screen.queryByTestId("two-factor-secret")).toBeNull();
    for (const secret of [PASSWORD, SECRET, ...CODES]) expect(cached()).not.toContain(secret);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);

    const done = screen.getByRole("button", { name: "Terminar" }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: "Los he guardado en un lugar seguro" }));
    await userEvent.click(done);
    expect(screen.queryByTestId("recovery-codes-list")).toBeNull();
    expect(screen.getByTestId("two-factor-status").textContent).toBe("Activada");
    expect(document.activeElement).toBe(screen.getByTestId("two-factor-status"));
    expect(screen.getByTestId("recovery-codes-left").textContent).toBe("Te quedan 10 códigos de recuperación");
  });

  it("RF-NUC-15 (activación caducada): vuelve a pedir la contraseña y lo explica", async () => {
    const { fetch, state } = account();
    state.notStarted = true;
    await renderWithApp(<Page />, { fetch });
    await screen.findByTestId("two-factor-status");
    await click("Activar");
    await prove();
    await click("Continuar");
    await userEvent.type(await screen.findByLabelText("Código de 6 cifras"), "123456{Enter}");
    expect((await screen.findByTestId("security-proof-error")).textContent).toContain("La activación ha caducado");
    expect((screen.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe("");
  });

  it("RF-NUC-15 (cancelar): descarta el secreto y vuelve al resumen", async () => {
    await renderWithApp(<Page />, { fetch: account().fetch });
    await screen.findByTestId("two-factor-status");
    await click("Activar");
    await prove();
    await click("Continuar");
    await screen.findByTestId("two-factor-secret");
    await click("Cancelar");
    expect(screen.queryByTestId("two-factor-secret")).toBeNull();
    expect(screen.getByRole("button", { name: "Activar" })).toBeDefined();
  });

  it("RF-NUC-15 (códigos que quedan): con 3 o menos lo avisa de forma destacada; generar otros pide contraseña y código", async () => {
    await renderWithApp(<Page />, { fetch: account({ enabled: true, left: 3 }).fetch });
    const left = await screen.findByTestId("recovery-codes-left");
    expect(left.dataset["low"]).toBe("true");
    expect(left.textContent).toContain("Te quedan 3 códigos de recuperación");
    await click("Generar códigos nuevos");
    await prove("999999");
    await click("Generar códigos nuevos");
    expect((await screen.findByTestId("security-proof-error")).textContent).toContain("El código no es correcto");
    // La contraseña era buena: solo hay que repetir el código.
    expect((screen.getByLabelText("Tu contraseña") as HTMLInputElement).value).toBe(PASSWORD);
    await userEvent.type(screen.getByLabelText("Código de verificación"), "123456");
    await click("Generar códigos nuevos");
    expect(await screen.findByTestId("recovery-codes-list")).toBeDefined();
    expect(cached()).not.toContain(CODES[0]);
  });

  it("RF-NUC-15 (desactivar): pide contraseña y código", async () => {
    await renderWithApp(<Page />, { fetch: account({ enabled: true, left: 8 }).fetch });
    expect((await screen.findByTestId("recovery-codes-left")).dataset["low"]).toBe("false");
    await click("Desactivar");
    await prove("123456");
    await click("Desactivar la verificación");
    expect((await screen.findByTestId("two-factor-message")).textContent).toBe("Verificación en dos pasos desactivada");
    expect(screen.getByTestId("two-factor-status").textContent).toBe("Desactivada");
  });

  it("RF-NUC-15 (cuenta sin contraseña): explica por qué no se puede activar y no ofrece cambiar la contraseña", async () => {
    await renderWithApp(<Page />, { fetch: account({ hasPassword: false, available: true, linked: true }).fetch });
    expect((await screen.findByTestId("two-factor-no-password")).textContent).toContain("no tiene contraseña");
    expect(screen.queryByRole("button", { name: "Activar" })).toBeNull();
    expect(screen.queryByTestId("account-password")).toBeNull();
    // Sin contraseña, desvincular la dejaría fuera.
    expect(screen.getByTestId("sso-no-password")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Desvincular el SSO" })).toBeNull();
  });
});

describe("SSO de la cuenta", () => {
  it("RF-NUC-16 (vincular): la tarjeta solo aparece con proveedor configurado", async () => {
    await renderWithApp(<Page />, { fetch: account().fetch });
    await screen.findByTestId("two-factor-status");
    expect(screen.queryByTestId("sso")).toBeNull();
  });

  it("RF-NUC-16 (vincular): lleva al proveedor; si no responde o la vuelta falla, lo explica", async () => {
    vi.mocked(startSsoLink).mockResolvedValueOnce({ ok: false, reason: "ssoUnavailable" });
    await renderWithApp(<Page ssoError="email_mismatch" />, { fetch: account({ available: true }).fetch });
    expect((await screen.findByTestId("sso-error")).textContent).toContain("no es el de tu cuenta de fogarr");
    await click("Vincular con SSO");
    expect(startSsoLink).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByTestId("sso-error").textContent).toContain("El proveedor de SSO no responde"));
  });

  it("RF-NUC-16 (desvincular): pide la contraseña", async () => {
    await renderWithApp(<Page />, { fetch: account({ available: true, linked: true }).fetch });
    await screen.findByTestId("sso");
    await click("Desvincular el SSO");
    await prove();
    await click("Desvincular mi cuenta");
    await waitFor(() => expect(screen.getByTestId("sso").dataset["linked"]).toBe("false"));
    expect(await screen.findByText("Cuenta desvinculada")).toBeDefined();
    expect(cached()).not.toContain(PASSWORD);
  });
});
