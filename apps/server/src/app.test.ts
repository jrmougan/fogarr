import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { descriptors } from "@fogarr/api/descriptors";
import { API_REVISION } from "@fogarr/api/revision";
import { createTwoFactorCrypto } from "@/core/auth";
import { getPublicConfig, type RuntimeEnv } from "@/core/config";
import { createApiHandler, createHealthHandler, createHttpPieces } from "@/core/http";
import { createTranslatorFactory } from "@/core/i18n";
import { moduleMessages } from "@/modules/messages";
import { createApp } from "./app";

// Montaje HTTP en memoria (`app.request`), sin puerto ni base de datos: cabeceras de
// seguridad, CSRF, límite de cuerpo, 404 de la API y estáticos de la web con respaldo de SPA.

const silent = { info: () => {}, warn: () => {}, error: () => {} };
let webDir: string;

async function makeApp(overrides: Partial<RuntimeEnv> = {}, dbUp = true) {
  const env: RuntimeEnv = {
    port: 3000,
    webDir,
    worker: "off",
    maxRequestBytes: 1024,
    isHttps: false,
    publicOrigin: "http://fogarr.test",
    trustProxy: false,
    ...overrides,
  };
  const translator = await createTranslatorFactory(moduleMessages);
  return createApp({
    env,
    apiHandler: createApiHandler(
      {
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
        now: () => new Date(),
      },
      {},
      silent,
    ),
    health: createHealthHandler({ version: "1.2.3", pingDb: async () => dbUp }),
    http: createHttpPieces({ env, logger: silent, translator, defaultLocale: "es" }),
  });
}

beforeAll(() => {
  webDir = mkdtempSync(join(tmpdir(), "fogarr-web-"));
  mkdirSync(join(webDir, "assets"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>fogarr</title><div id=root></div>");
  writeFileSync(join(webDir, "assets/index-abc123.js"), "console.log('fogarr')");
  writeFileSync(join(webDir, "assets/index-abc123.js.br"), "comprimido");
  writeFileSync(join(webDir, "theme.js"), "// tema");
});
afterAll(() => rmSync(webDir, { recursive: true, force: true }));

describe("salud y cabeceras", () => {
  it("GET /api/health responde sin autenticación y refleja el estado de la base de datos", async () => {
    const ok = await (await makeApp()).request("/api/health");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "ok", version: "1.2.3", db: "ok" });
    const down = await (await makeApp({}, false)).request("/api/health");
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ status: "degraded", db: "down" });
  });

  it("todas las respuestas llevan la política de seguridad; HSTS solo con https", async () => {
    const app = await makeApp();
    for (const path of ["/", "/api/health", "/api/v1/meta", "/assets/index-abc123.js"]) {
      const response = await app.request(path);
      const csp = response.headers.get("content-security-policy") ?? "";
      expect(csp, path).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("style-src-attr 'unsafe-inline'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("same-origin");
      expect(response.headers.get("permissions-policy")).toContain("camera=(self)");
      expect(response.headers.get("strict-transport-security")).toBeNull();
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(response.headers.get("x-request-id")).toBeTruthy();
    }
    const https = await (await makeApp({ isHttps: true })).request("/api/health");
    expect(https.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("la API responde con su revisión", async () => {
    const response = await (await makeApp()).request("/api/v1/meta");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-fogarr-api-revision")).toBe(String(API_REVISION));
  });
});

describe("API: bordes", () => {
  it("nada bajo /api cae en la web: 404 con el formato de error de la API", async () => {
    const app = await makeApp();
    for (const path of ["/api/no-existe", "/api/v1/no-existe", "/api/auth/sign-in", "/api/mcp", "/api"]) {
      const response = await app.request(path, { headers: { "accept-language": "en" } });
      if (path === "/api") continue; // `/api` a secas no es de la API: lo resuelve la web
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type"), path).toContain("application/json");
      expect(await response.json(), path).toMatchObject({ code: "NOT_FOUND", status: 404 });
    }
  });

  it("rechaza con 413 un cuerpo mayor que el límite", async () => {
    const response = await (await makeApp()).request("/api/v1/meta", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "5000" },
      body: JSON.stringify({ relleno: "x".repeat(4900) }),
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });

  it("rechaza con 403 una mutación con cookie desde otro origen (CSRF)", async () => {
    const app = await makeApp();
    const post = (headers: Record<string, string>) =>
      app.request("/api/v1/households/h1/lists", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: "{}",
      });
    const forged = await post({ cookie: "fogarr_session=x", origin: "https://otra.web" });
    expect(forged.status).toBe(403);
    // Lo habitual es haber abierto fogarr por otra dirección: el error dice cuál es la suya.
    expect(await forged.json()).toEqual({
      defined: false,
      code: "WRONG_ADDRESS",
      status: 403,
      message: "Has abierto fogarr en una dirección distinta de la suya, y así no se puede entrar ni guardar cambios. Ábrelo en http://fogarr.test",
    });
    expect(forged.headers.get("access-control-allow-origin")).toBeNull();
    const unknown = await post({ cookie: "fogarr_session=x" });
    expect(unknown.status).toBe(403);
    expect(await unknown.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(await (await post({ cookie: "fogarr_session=x", origin: "http://fogarr.test", "content-type": "text/plain" })).json()).toMatchObject({ code: "FORBIDDEN" });
    // Mismo origen: pasa la guarda y llega a la API (que hoy no reconoce ninguna sesión).
    expect((await post({ cookie: "fogarr_session=x", origin: "http://fogarr.test" })).status).not.toBe(403);
    // Con `Authorization` no hay credencial ambiental: exenta.
    expect((await post({ authorization: "Bearer x", origin: "https://otra.web" })).status).not.toBe(403);
  });
});

describe("RF-NUC-02: el asistente solo se completa desde la propia web", () => {
  it.each(["/api/v1/setup", "/api/v1/setup/code"])("POST %s exige el origen propio aunque no haya cookie", async (path) => {
    const app = await makeApp();
    const post = (headers: Record<string, string>) => app.request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" });
    expect(await (await post({ origin: "https://otra.web" })).json()).toMatchObject({ code: "WRONG_ADDRESS", status: 403 });
    expect((await post({})).status).toBe(403);
    // Con el origen propio pasa la guarda y llega a la API, que rechaza el cuerpo vacío.
    expect((await post({ origin: "http://fogarr.test" })).status).toBe(400);
  });
});

describe("web: estáticos y respaldo de SPA", () => {
  it("sirve index.html en la raíz y en cualquier ruta de la aplicación, sin caché", async () => {
    const app = await makeApp();
    for (const path of ["/", "/h/abc/expenses", "/login"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type"), path).toContain("text/html");
      expect(response.headers.get("cache-control"), path).toBe("no-cache");
      expect(await response.text()).toContain("<div id=root>");
    }
  });

  it("sirve /assets con caché inmutable y precomprimidos; un fragmento que falta es 404", async () => {
    const app = await makeApp();
    const asset = await app.request("/assets/index-abc123.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const br = await app.request("/assets/index-abc123.js", { headers: { "accept-encoding": "br" } });
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(await br.text()).toBe("comprimido");
    expect((await app.request("/assets/index-viejo.js")).status).toBe(404);
    // Un fichero de la raíz de la web (el script del tema) se sirve sin caché inmutable.
    const theme = await app.request("/theme.js");
    expect(theme.status).toBe(200);
    expect(theme.headers.get("content-type")).toContain("javascript");
    expect(theme.headers.get("cache-control")).toBe("no-cache");
  });

  it("no escapa de la carpeta de la web", async () => {
    const response = await (await makeApp()).request("/..%2f..%2fetc/passwd");
    expect(await response.text()).not.toContain("root:");
  });

  it("sin FOGARR_WEB_DIR no sirve la web (desarrollo: la sirve Vite)", async () => {
    const app = await makeApp({ webDir: null });
    expect((await app.request("/")).status).toBe(404);
    expect((await app.request("/api/health")).status).toBe(200);
  });
});
