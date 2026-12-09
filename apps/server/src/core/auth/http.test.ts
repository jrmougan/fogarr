import { describe, expect, it } from "vitest";
import { createTranslatorFactory } from "@/core/i18n";
import type { RateLimitRule } from "@/core/rate-limit";
import { createAuthHttpHandler, EXPOSED_AUTH_ROUTES } from "./http";

const empty = async () => ({});
const NO_MODULE_MESSAGES = { expenses: empty, lists: empty, pets: empty, vehicles: empty, maintenance: empty };

async function make(limit = 10) {
  const forwarded: string[] = [];
  const consumed: string[] = [];
  const handler = createAuthHttpHandler({
    handler: async (request) => {
      forwarded.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ ok: true }, { headers: { "set-cookie": "fogarr_session=x; HttpOnly" } });
    },
    translator: await createTranslatorFactory(NO_MODULE_MESSAGES),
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
  it("solo expone el inicio y el cierre de sesión", () => {
    expect([...EXPOSED_AUTH_ROUTES]).toEqual(["POST /sign-in/email", "POST /sign-out"]);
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
