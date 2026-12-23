import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { webRegistry } from "@/modules/registry";
import { renderWithApp } from "@/testing/render";
import { SetupPage } from "./setup-page";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(async () => undefined),
  /** Código que acepta el servidor; `null`: no pide ninguno. */
  token: null as string | null,
  /** Lo que recibe `setup.run`. */
  bodies: [] as Array<Record<string, unknown>>,
  /** Códigos que se han comprobado en el primer paso. */
  checked: [] as unknown[],
  /** Respuesta forzada de la comprobación, p. ej. la de una dirección equivocada. */
  checkReply: null as { status: number; code: string; message: string } | null,
}));

// Sin enrutador: `Link` como enlace y `navigate` espiado.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => mocks.navigate,
}));

// La API del contrato de la web, sin red: el asistente solo llama a `setup.checkCode` y `setup.run`.
vi.mock("@/core/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/core/api")>();
  const { createApiClient, createApiQueryUtils } = await import("@fogarr/api/client");
  const client = createApiClient({
    baseUrl: "http://fogarr.test/api/v1",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const body = (await request.json()) as Record<string, unknown>;
      const isCheck = new URL(request.url).pathname.endsWith("/setup/code");
      if (isCheck) mocks.checked.push(body["setupToken"]);
      else mocks.bodies.push(body);
      if (isCheck && mocks.checkReply) return Response.json({ defined: false, ...mocks.checkReply }, { status: mocks.checkReply.status });
      if (mocks.token !== null && body["setupToken"] !== mocks.token) {
        return Response.json({ defined: true, code: "SETUP_TOKEN_REQUIRED", status: 403, message: "Hace falta el código de instalación" }, { status: 403 });
      }
      if (isCheck) return Response.json({ valid: true });
      return Response.json({ householdId: "h1" }, { status: 201 });
    },
  });
  return { ...original, api: createApiQueryUtils(client) };
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.token = null;
  mocks.bodies = [];
  mocks.checked = [];
  mocks.checkReply = null;
});

const next = () => userEvent.click(screen.getByRole("button", { name: "Siguiente" }));
const finish = () => userEvent.click(screen.getByRole("button", { name: "Crear la instalación" }));
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;

async function fillAccount() {
  await userEvent.type(screen.getByLabelText("Nombre"), "Ana");
  await userEvent.type(screen.getByLabelText("Correo electrónico"), "ana@fogarr.test");
  await userEvent.type(screen.getByLabelText("Contraseña"), "una-contraseña-larga");
}

async function fillHousehold() {
  await userEvent.clear(screen.getByLabelText("Nombre del hogar"));
  await userEvent.type(screen.getByLabelText("Nombre del hogar"), "Casa de Ana");
}

const setup = (tokenRequired: boolean) => renderWithApp(<SetupPage descriptors={webRegistry.descriptors} tokenRequired={tokenRequired} />);

describe("RF-NUC-03: código de instalación en el asistente", () => {
  it("sin código en el servidor, el asistente no lo pide ni lo envía", async () => {
    await setup(false);
    expect(screen.queryByLabelText("Código de instalación")).toBeNull();
    await fillAccount();
    await next();
    await next();
    await next();
    expect(screen.getByText(/^Cuando se publique, .*App Store, Google Play o el APK/)).toBeDefined();
    await finish();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    expect(mocks.bodies).toHaveLength(1);
    expect(mocks.bodies[0]).not.toHaveProperty("setupToken");
    expect(mocks.checked).toEqual([]);
  });

  it("con código, el primer paso lo exige y explica de dónde sale; el resumen no lo enseña", async () => {
    mocks.token = "codigo-bueno-0123";
    await setup(true);
    const code = screen.getByLabelText("Código de instalación");
    expect(code.getAttribute("autocomplete")).toBe("off");
    expect(document.getElementById(code.getAttribute("aria-describedby") ?? "")?.textContent).toContain("FOGARR_SETUP_TOKEN");
    expect(screen.getByText('docker compose logs app | grep "Código de instalación"')).toBeDefined();
    await fillAccount();
    // Vacío no deja avanzar (validación nativa).
    await next();
    expect(screen.getByTestId("setup-progress").textContent).toBe("Paso 1 de 4");
    await userEvent.type(code, " codigo-bueno-0123 ");
    await next();
    await screen.findByLabelText("Nombre del hogar");
    expect(mocks.checked).toEqual(["codigo-bueno-0123"]);
    await next();
    await next();
    expect(screen.getByTestId("setup").textContent).not.toContain("codigo-bueno");
    await finish();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    expect(mocks.bodies[0]).toMatchObject({ setupToken: "codigo-bueno-0123" });
  });

  it("un código incorrecto no deja pasar del primer paso: el error y el foco van a él, sin perder lo rellenado ni crear nada", async () => {
    mocks.token = "codigo-bueno-0123";
    await setup(true);
    await userEvent.type(screen.getByLabelText("Código de instalación"), "codigo-malo");
    await fillAccount();
    await next();

    expect((await screen.findByRole("alert")).textContent).toBe("El código de instalación no es correcto");
    expect(screen.getByTestId("setup-progress").textContent).toBe("Paso 1 de 4");
    const code = screen.getByLabelText("Código de instalación");
    expect(document.activeElement).toBe(code);
    expect(code.getAttribute("aria-invalid")).toBe("true");
    expect([value("Código de instalación"), value("Nombre"), value("Correo electrónico"), value("Contraseña")]).toEqual([
      "codigo-malo",
      "Ana",
      "ana@fogarr.test",
      "una-contraseña-larga",
    ]);
    expect(mocks.bodies).toEqual([]);

    await userEvent.clear(code);
    await userEvent.type(code, "codigo-bueno-0123");
    expect(screen.queryByRole("alert")).toBeNull();
    await next();
    expect(await screen.findByLabelText("Nombre del hogar")).toBeDefined();
  });

  it("si el código deja de valer antes del último paso, vuelve al primero sin perder lo rellenado", async () => {
    mocks.token = "codigo-bueno-0123";
    await setup(true);
    await userEvent.type(screen.getByLabelText("Código de instalación"), "codigo-bueno-0123");
    await fillAccount();
    await next();
    await screen.findByLabelText("Nombre del hogar");
    await fillHousehold();
    await next();
    await userEvent.click(screen.getByRole("checkbox", { name: /Mascotas/ }));
    await next();
    mocks.token = "codigo-nuevo-0123";
    await finish();

    expect((await screen.findByRole("alert")).textContent).toBe("El código de instalación no es correcto");
    const code = screen.getByLabelText("Código de instalación");
    await userEvent.clear(code);
    await userEvent.type(code, "codigo-nuevo-0123");
    await next();
    expect(((await screen.findByLabelText("Nombre del hogar")) as HTMLInputElement).value).toBe("Casa de Ana");
    await next();
    expect((screen.getByRole("checkbox", { name: /Mascotas/ }) as HTMLInputElement).checked).toBe(false);
    await next();
    // El error anterior no reaparece en el resumen.
    expect(screen.queryByRole("alert")).toBeNull();
    await finish();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledTimes(1));
    const { setupToken: _first, ...before } = mocks.bodies[0] ?? {};
    const { setupToken, ...after } = mocks.bodies[1] ?? {};
    expect(setupToken).toBe("codigo-nuevo-0123");
    expect(after).toEqual(before);
  });

  it.each([
    [{ status: 403, code: "WRONG_ADDRESS", message: "Ábrelo en https://casa.fogarr.test" }, "Ábrelo en https://casa.fogarr.test"],
    [{ status: 429, code: "RATE_LIMITED", message: "x" }, /^Demasiados intentos/],
    [{ status: 404, code: "NOT_FOUND", message: "x" }, /ya se ha completado/],
  ])("si la comprobación falla por otro motivo (%o), lo explica en el primer paso", async (reply, text) => {
    mocks.checkReply = reply;
    await setup(true);
    await userEvent.type(screen.getByLabelText("Código de instalación"), "codigo-bueno-0123");
    await fillAccount();
    await next();
    expect((await screen.findByTestId("setup-error")).textContent).toMatch(text);
    expect(screen.getByTestId("setup-progress").textContent).toBe("Paso 1 de 4");
  });

  it("si el servidor empieza a pedirlo con el asistente ya abierto, el campo aparece", async () => {
    mocks.token = "codigo-bueno-0123";
    await setup(false);
    await fillAccount();
    await next();
    await next();
    await next();
    await finish();
    expect(await screen.findByLabelText("Código de instalación")).toBeDefined();
    expect(value("Nombre")).toBe("Ana");
  });
});
