import { afterEach, describe, expect, it, vi } from "vitest";
import { Secret } from "@/core/config";
import type { Auth } from "../auth";
import { createSsoHandler, RETRY_AFTER_MS } from "./handler";
import { SsoUnavailableError, type SsoHandlerDeps } from "./types";

const ISSUER = "https://id.test";
const DOCUMENT = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
  id_token_signing_alg_values_supported: ["HS256", "RS256"],
};

function provider(changes: Record<string, unknown> = {}) {
  return { id: "oidc", issuer: ISSUER, requiresIdTokenNonce: true, idToken: { issuer: ISSUER, audience: "fogarr", jwks: {}, algorithms: ["HS256", "RS256"] }, ...changes };
}
function setup(socialProviders: unknown[] = [provider()], timeoutMs = 1000) {
  let clock = 0;
  const build = vi.fn(() => ({ $context: Promise.resolve({ socialProviders }), handler: async () => new Response("ok") }) as unknown as Auth);
  const deps: SsoHandlerDeps = {
    oidc: { issuer: ISSUER, clientId: "fogarr", clientSecret: new Secret("s"), autoRegister: false },
    publicUrl: "https://fogarr.test",
    build,
    provision: async () => null,
  };
  const handler = createSsoHandler(deps, { timeoutMs, now: () => clock });
  return { build, call: () => handler(new Request("https://fogarr.test/api/auth/sign-in/social")), advance: (ms: number) => (clock += ms) };
}

describe("preparación del proveedor de SSO", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("RF-NUC-16 (perezoso): se prepara con la primera petición, una sola vez aunque lleguen varias", async () => {
    const fetchSpy = vi.fn(async () => Response.json(DOCUMENT));
    vi.stubGlobal("fetch", fetchSpy);
    const { build, call } = setup();
    expect(fetchSpy).not.toHaveBeenCalled();
    await Promise.all([call(), call(), call()]);
    expect(await (await call()).text()).toBe("ok");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("RF-NUC-16 (proveedor caído): no se martillea, y se recupera solo pasada la espera", async () => {
    const fetchSpy = vi.fn(async () => new Response("", { status: 502 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { call, advance } = setup();
    await Promise.all([expect(call()).rejects.toThrow(SsoUnavailableError), expect(call()).rejects.toThrow(SsoUnavailableError)]);
    advance(RETRY_AFTER_MS - 1);
    await expect(call()).rejects.toThrow(/HTTP_502/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", async () => Response.json(DOCUMENT));
    advance(1);
    expect((await call()).status).toBe(200);
  });

  it("RF-NUC-16 (proveedor lento): se corta con tiempo máximo", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("abort")))));
    await expect(setup([provider()], 20).call()).rejects.toThrow(/TIMEOUT/);
  });

  it("RF-NUC-16 (verificación): se descarta una instancia sin proveedor, con otro emisor, sin nonce o sin claves", async () => {
    vi.stubGlobal("fetch", async () => Response.json(DOCUMENT));
    const bad = [[], [provider({ issuer: "https://otro.test" })], [provider({ requiresIdTokenNonce: false })], [provider({ idToken: undefined })]];
    for (const providers of bad) await expect(setup(providers).call()).rejects.toThrow(SsoUnavailableError);
  });

  it("RF-NUC-16 (firma): el proveedor montado solo admite algoritmos asimétricos", async () => {
    vi.stubGlobal("fetch", async () => Response.json(DOCUMENT));
    const mounted = provider();
    await setup([mounted]).call();
    expect(mounted.idToken.algorithms).toEqual(["RS256"]);
  });
});
