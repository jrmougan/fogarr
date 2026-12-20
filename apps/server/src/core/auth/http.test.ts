import { describe, expect, it } from "vitest";
import { createTranslatorFactory } from "@/core/i18n";
import type { RateLimitRule } from "@/core/rate-limit";
import { createAuthHttpHandler, EXPOSED_AUTH_ROUTES, internalUrl, sanitizeSsoLocation, SSO_AUTH_ROUTES, type AuthHttpOptions } from "./http";
import { SsoUnavailableError } from "./oidc";

const empty = async () => ({});
const NO_MODULE_MESSAGES = { expenses: empty, lists: empty, pets: empty, vehicles: empty, maintenance: empty };

async function make(limit = 10, ssoHandler: AuthHttpOptions["ssoHandler"] = null) {
  const forwarded: string[] = [];
  const consumed: string[] = [];
  const handler = createAuthHttpHandler({
    handler: async (request) => {
      forwarded.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ ok: true }, { headers: { "set-cookie": "fogarr_session=x; HttpOnly" } });
    },
    translator: await createTranslatorFactory(NO_MODULE_MESSAGES),
    ssoHandler,
    publicUrl: "https://casa.test",
    defaultLocale: "es",
    now: () => new Date("2026-12-08T10:00:00Z"),
    consume: async (key: string, rule: RateLimitRule) => {
      consumed.push(key);
      const allowed = consumed.filter((entry) => entry === key).length <= limit;
      return { allowed, retryAfterSeconds: allowed ? 0 : rule.windowMs / 1000 };
    },
  });
  const call = (method: string, path: string, clientIp: string | null = "203.0.113.7") =>
    handler.handle(new Request(`https://casa.test/api/auth${path}`, { method }), { clientIp });
  return { call, forwarded, consumed };
}

describe("puerta de /api/auth", () => {
  it("solo expone el inicio de sesión, su segundo paso y el cierre; el SSO, aparte", () => {
    expect([...EXPOSED_AUTH_ROUTES]).toEqual(["POST /sign-in/email", "POST /sign-out", "POST /two-factor/verify-totp", "POST /two-factor/verify-backup-code"]);
    expect([...SSO_AUTH_ROUTES]).toEqual(["POST /sign-in/social", "POST /link-social", "GET /callback/oidc"]);
  });

  it("las rutas expuestas llegan a Better Auth, sin caché", async () => {
    const { call, forwarded } = await make();
    const response = await call("POST", "/sign-in/email");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.getSetCookie()).toEqual(["fogarr_session=x; HttpOnly"]);
    await call("POST", "/sign-out");
    expect(forwarded).toEqual(["POST /api/auth/sign-in/email", "POST /api/auth/sign-out"]);
  });

  it("cualquier otra ruta o método responde 404 con el formato de la API y NO llega a Better Auth", async () => {
    const { call, forwarded, consumed } = await make();
    const hidden: Array<[string, string]> = [
      ["POST", "/sign-up/email"],
      ["POST", "/request-password-reset"],
      ["POST", "/reset-password"],
      ["POST", "/sign-in/social"],
      ["GET", "/callback/github"],
      ["GET", "/callback/oidc"],
      ["POST", "/link-social"],
      ["POST", "/unlink-account"],
      ["POST", "/two-factor/enable"],
      ["POST", "/two-factor/disable"],
      ["POST", "/two-factor/get-totp-uri"],
      ["POST", "/two-factor/generate-backup-codes"],
      ["POST", "/two-factor/send-otp"],
      ["POST", "/two-factor/verify-otp"],
      ["GET", "/two-factor/verify-totp"],
      ["GET", "/get-session"],
      ["GET", "/sign-in/email"],
      ["GET", "/sign-out"],
      ["POST", "/sign-in/email/"],
      ["POST", "//sign-in/email"],
      ["POST", "/sign-in/%65mail"],
      ["POST", "/Sign-In/Email"],
      ["POST", "/sign-in/email;x"],
      ["POST", ""],
    ];
    for (const [method, path] of hidden) {
      const response = await call(method, path);
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.json()).toMatchObject({ defined: false, code: "NOT_FOUND", status: 404 });
    }
    expect(forwarded).toEqual([]);
    expect(consumed).toEqual([]);
  });

  it("el inicio de sesión cuenta por IP (IPv6 por /64) y, superado el límite, responde 429 sin llegar a Better Auth", async () => {
    const { call, forwarded, consumed } = await make(2);
    expect((await call("POST", "/sign-in/email", "2001:db8:1:2::1")).status).toBe(200);
    expect((await call("POST", "/sign-in/email", "2001:db8:1:2:ffff::9")).status).toBe(200);
    const blocked = await call("POST", "/sign-in/email", "2001:db8:1:2::3");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("300");
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED", status: 429 });
    expect(blocked.headers.getSetCookie()).toEqual([]);
    expect(forwarded).toHaveLength(2);
    expect(new Set(consumed)).toEqual(new Set(["sign-in:2001:db8:1:2::/64"]));
    // Cerrar sesión no gasta ni mira el cupo.
    expect((await call("POST", "/sign-out", "2001:db8:1:2::3")).status).toBe(200);
  });
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://casa.test/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("segundo paso del inicio de sesión", () => {
  async function verify(body: unknown, cookie?: string) {
    const seen: Array<{ body: unknown; cookie: string | null }> = [];
    const handler = createAuthHttpHandler({
      handler: async (request) => {
        seen.push({ body: await request.json(), cookie: request.headers.get("cookie") });
        return Response.json({ ok: true });
      },
      publicUrl: "https://casa.test",
      translator: await createTranslatorFactory(NO_MODULE_MESSAGES),
      defaultLocale: "es",
      now: () => new Date(),
      consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    });
    const response = await handler.handle(post("/two-factor/verify-totp", body, cookie ? { cookie } : {}), { clientIp: null });
    return { response, seen };
  }

  it("RF-NUC-15 (segundo paso): a Better Auth solo le llegan el código y el reto, nunca la sesión ni `trustDevice`", async () => {
    const { seen } = await verify(
      { code: "123456", trustDevice: true, disableSession: true },
      "__Secure-fogarr_session=a.b; __Secure-fogarr.two_factor=reto; fogarr_session=c",
    );
    expect(seen).toEqual([{ body: { code: "123456" }, cookie: "__Secure-fogarr.two_factor=reto" }]);
  });

  it("RF-NUC-15 (segundo paso): un cuerpo sin código responde 422 sin llegar a Better Auth", async () => {
    for (const body of ["no es json", "null", {}, { code: 123456 }, { code: "1".repeat(65) }]) {
      const { response, seen } = await verify(body);
      expect(response.status).toBe(422);
      expect(seen).toEqual([]);
    }
  });

  it("RF-NUC-15 (límite): los códigos se cuentan por IP, la misma cuenta para los dos tipos", async () => {
    const { consumed, call } = await make(1);
    await call("POST", "/two-factor/verify-totp");
    expect((await call("POST", "/two-factor/verify-backup-code")).status).toBe(429);
    expect(new Set(consumed)).toEqual(new Set(["two-factor:203.0.113.7"]));
  });
});

describe("puerta del SSO", () => {
  async function sso(handler: (request: Request) => Promise<Response>) {
    const gate = createAuthHttpHandler({
      handler: async () => Response.json({ wrong: true }),
      ssoHandler: handler,
      publicUrl: "https://casa.test",
      translator: await createTranslatorFactory(NO_MODULE_MESSAGES),
      defaultLocale: "es",
      now: () => new Date(),
      consume: async () => ({ allowed: true, retryAfterSeconds: 0 }),
    });
    return (request: Request) => gate.handle(request, { clientIp: null });
  }
  const callback = () => new Request("https://casa.test/api/auth/callback/oidc?code=c&state=s");

  it("RF-NUC-16 (puerta): de la web solo se acepta a dónde volver; el resto del cuerpo se descarta", async () => {
    const bodies: unknown[] = [];
    const call = await sso(async (request) => {
      bodies.push(await request.json());
      return Response.json({ url: "https://idp.test/authorize" });
    });
    await call(
      post("/sign-in/social", {
        provider: "google",
        callbackURL: "/pair?challenge=a~b&state=c",
        errorCallbackURL: "https://mala.test",
        newUserCallbackURL: "https://mala.test",
        idToken: { token: "x" },
        requestSignUp: true,
        scopes: ["admin"],
        additionalParams: { prompt: "none" },
      }),
    );
    await call(post("/link-social", { callbackURL: "/h/1", idToken: { token: "x" } }));
    expect(bodies).toEqual([
      {
        provider: "oidc",
        callbackURL: "https://casa.test/pair?challenge=a~b&state=c",
        errorCallbackURL: `https://casa.test/login?redirect=${encodeURIComponent("/pair?challenge=a~b&state=c").replaceAll("~", "%7E")}`,
        disableRedirect: true,
      },
      { provider: "oidc", callbackURL: "https://casa.test/account/security", errorCallbackURL: "https://casa.test/account/security", disableRedirect: true },
    ]);
  });

  it("RF-NUC-16 (puerta): el destino nunca sale de FOGARR_URL", () => {
    for (const value of ["https://mala.test/", "//mala.test", "/\\mala.test", "/\t/mala.test", "/.//mala.test", "/api/auth/sign-out", "javascript:alert(1)", "", null, 7]) {
      expect(internalUrl(value, "https://casa.test").href, String(value)).toBe("https://casa.test/");
    }
    expect(internalUrl("/h/1?a=b#c", "https://casa.test").href).toBe("https://casa.test/h/1?a=b#c");
  });

  it("RF-NUC-16 (puerta): lo que diga el proveedor en un error no llega a la web", () => {
    const clean = (location: string) => sanitizeSsoLocation(location, "https://casa.test");
    expect(clean("https://casa.test/login?redirect=%2Fh&error=signup_disabled&error_description=hola")).toBe("https://casa.test/login?redirect=%2Fh&ssoError=not_allowed");
    expect(clean("/login?error=<script>&error_description=llama+al+900")).toBe("https://casa.test/login?ssoError=failed");
    expect(clean("https://mala.test/x?error=a")).toBe("https://casa.test/login?ssoError=failed");
    expect(clean("https://casa.test/h/1")).toBe("https://casa.test/h/1");
  });

  it("RF-NUC-16 (proveedor caído): al empezar, 503; al volver, a /login con el motivo", async () => {
    const call = await sso(async () => {
      throw new SsoUnavailableError("caído");
    });
    const start = await call(post("/sign-in/social", {}));
    expect(start.status).toBe(503);
    expect(await start.json()).toMatchObject({ code: "SSO_UNAVAILABLE" });
    expect((await call(callback())).headers.get("location")).toBe("https://casa.test/login?ssoError=unavailable");
  });

  it("RF-NUC-16 (puerta): una vuelta que falla sin redirección acaba en /login y no fija cookies", async () => {
    const call = await sso(async () => new Response("boom", { status: 500, headers: { "set-cookie": "fogarr_session=x" } }));
    const response = await call(callback());
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://casa.test/login?ssoError=failed");
    expect(response.headers.getSetCookie()).toEqual([]);
  });
});
