import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { descriptors } from "@fogarr/api/descriptors";
import { createApp, type AppDeps } from "@/app";
import { createAuthHttpHandler, createTwoFactorCrypto } from "@/core/auth";
import { getPublicConfig } from "@/core/config";
import { createTranslatorFactory } from "@/core/i18n";
import { logger, loggerOptions } from "@/core/kernel";
import { TEST_NOW } from "@/core/testing";
import { moduleMessages } from "@/modules/messages";
import type { HttpDeps } from "./api";
import { createApiHandler } from "./handler";
import { createHealthHandler } from "./health";
import { createHttpPieces } from "./hono";

// Un error inesperado, de punta a punta: la aplicación Hono real y el registro real (pino con sus
// opciones), para ver qué sale por cada lado. Los datos sensibles van dentro del error.

/**
 * Un importe con más cifras seguidas que la hora en milisegundos (13) y que cualquier tramo de un UUID (12):
 * no puede salir por casualidad dentro de ellos. «4820», sí.
 */
const AMOUNT_CENTS = 4_820_482_048_204_820;
const AMOUNT_UNITS = "48204820482048";
const AMOUNT = `${AMOUNT_UNITS},20`;

const SENSITIVE = ["ana@casa.test", "Ana García", AMOUNT_UNITS, String(AMOUNT_CENTS), "fgr_clave", "s3creta"];
const translator = await createTranslatorFactory(moduleMessages);
const runtime = { port: 3000, webDir: null, worker: "off" as const, maxRequestBytes: 1024 * 1024, isHttps: false, publicOrigin: "http://fogarr.test", trustProxy: false };

function sensitiveError(): Error {
  return Object.assign(new Error(`no se pudo guardar a «Ana García» (ana@casa.test) con fgr_clave: ${AMOUNT} €`), {
    detail: "Key (email)=(ana@casa.test) already exists.",
    parameters: ["Ana García", AMOUNT_CENTS],
    request: { headers: { cookie: "s3creta" } },
  });
}

function setup(overrides: Partial<HttpDeps> = {}, app: Partial<AppDeps> = {}) {
  const lines: string[] = [];
  const logger = pino({ ...loggerOptions, level: "info" }, { write: (line: string) => void lines.push(line) });
  const deps: HttpDeps = {
    resolveActor: async () => null,
    isInstanceAdmin: async () => false,
    auth: { hashPassword: async () => "hash", signIn: async () => [], getSession: async () => null, verifyPassword: async () => false, twoFactor: createTwoFactorCrypto({ secret: "s", recoveryCodeKey: "r" }), ssoIssuer: null },
    loadHouseholdContext: async () => {
      throw new Error("no se usa");
    },
    translator,
    descriptors,
    config: getPublicConfig({}),
    publicUrl: "http://fogarr.test",
    setupToken: null,
    now: () => TEST_NOW,
    ...overrides,
  };
  const hono = createApp({
    env: runtime,
    apiHandler: createApiHandler(deps, {}, logger),
    health: createHealthHandler({ version: "1.2.3", pingDb: async () => true }),
    http: createHttpPieces({ env: runtime, logger, translator, defaultLocale: "es" }),
    ...app,
  });
  return {
    async get(path: string, init?: RequestInit) {
      const response = await hono.request(`http://fogarr.test${path}`, init);
      const text = await response.text();
      const errors = lines.map((line) => JSON.parse(line)).filter((line) => line.level >= 50);
      return { response, text, errors, log: lines.join("") };
    },
  };
}

function expectGeneric({ response, text, log }: { response: Response; text: string; log: string }): string {
  const id = response.headers.get("X-Request-Id") ?? "";
  expect(id).not.toBe("");
  expect(response.status).toBe(500);
  const body = JSON.parse(text);
  expect(body).toEqual({ defined: false, code: "INTERNAL_SERVER_ERROR", status: 500, message: expect.stringContaining(id) });
  expect(body.message).toContain("El servidor ha fallado");
  for (const datum of SENSITIVE) {
    expect(text).not.toContain(datum);
    expect(log).not.toContain(datum);
  }
  return id;
}

describe("RNF-NUC-11: un error inesperado deja su causa en el registro y una respuesta genérica", () => {
  it("RNF-NUC-11: en un procedimiento, UNA línea con petición, ruta, tipo y traza; ningún dato en el registro ni en la respuesta", async () => {
    const result = await setup({
      resolveActor: async () => {
        // Tras un `await`, como toda consulta: la traza es otra que la de un fallo síncrono.
        await Promise.resolve();
        throw sensitiveError();
      },
    }).get("/api/v1/me?correo=ana@casa.test");
    const id = expectGeneric(result);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ requestId: id, method: "GET", path: "/api/v1/me", err: { type: "Error", stack: expect.arrayContaining([expect.stringContaining("unexpected-error.test.ts")]) } });
  });

  it("RNF-NUC-11: una respuesta que no cumple su esquema también se registra, con el campo que falla", async () => {
    const result = await setup({ config: { ...getPublicConfig({}), instanceName: { nombre: "Ana García" } as never } }).get("/api/v1/meta");
    const id = expectGeneric(result);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ requestId: id, err: { code: "INTERNAL_SERVER_ERROR", cause: { issues: ["instanceName invalid_type"] } } });
  });

  it("RNF-NUC-11: un error del contrato (401) sigue igual y no se registra como fallo", async () => {
    const { response, errors } = await setup().get("/api/v1/me");
    expect(response.status).toBe(401);
    expect(errors).toEqual([]);
  });

  it("RNF-NUC-11: fuera de los procedimientos (inicio de sesión, salud), lo mismo", async () => {
    const boom = async () => {
      throw sensitiveError();
    };
    for (const [path, app] of [
      ["/api/auth/get-session", { auth: { handle: boom } }],
      ["/api/health", { health: boom }],
    ] as const) {
      const result = await setup({}, app as Partial<AppDeps>).get(path);
      const id = expectGeneric(result);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toMatchObject({ requestId: id, method: "GET", path, err: { type: "Error" } });
    }
  });

  it("RNF-NUC-11: el 500 que Better Auth da por respondido no enseña qué paso ha fallado", async () => {
    const auth = createAuthHttpHandler({
      handler: async () => Response.json({ code: "FAILED_TO_CREATE_SESSION", message: "Failed for ana@casa.test" }, { status: 500 }),
      publicUrl: "http://fogarr.test",
      translator,
      defaultLocale: "es",
      now: () => TEST_NOW,
    });
    const logged = vi.spyOn(logger, "error").mockImplementation(() => {});
    const result = await setup({}, { auth }).get("/api/auth/sign-out", { method: "POST", headers: { Origin: "http://fogarr.test" } });
    const id = expectGeneric(result);
    expect(logged.mock.calls).toEqual([[{ requestId: id, path: "/api/auth/sign-out", code: "FAILED_TO_CREATE_SESSION" }, expect.any(String)]]);
    logged.mockRestore();
  });
});
