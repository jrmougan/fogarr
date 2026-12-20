import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_RESPONSE_BYTES } from "./http";
import { accountIdOf, verifiedProfile } from "./identity";

const OPTIONS = { issuer: "https://id.test", clientId: "fogarr", userinfoEndpoint: "https://id.test/userinfo" };
const CLAIMS = { iss: "https://id.test", aud: "fogarr", sub: "s-1", email: "Ana@Ejemplo.test", email_verified: true, name: "Ana" };
/** La firma la comprueba el plugin antes: aquí solo importa el contenido. */
const token = (changes: Record<string, unknown> = {}) => `e30.${Buffer.from(JSON.stringify({ ...CLAIMS, ...changes })).toString("base64url")}.x`;
const profile = (changes: Record<string, unknown> = {}) => verifiedProfile({ idToken: token(changes), accessToken: "a" }, OPTIONS);
function userinfo(respond: () => Response) {
  const spy = vi.fn(async (_url: string, _init: RequestInit) => respond());
  vi.stubGlobal("fetch", spy);
  return spy;
}

describe("identidad del proveedor de SSO", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("RF-NUC-16 (ID token): con todo en el token no se pregunta a userinfo, y el correo va normalizado", async () => {
    const spy = userinfo(() => Response.json({}));
    expect(await profile()).toEqual({ sub: "s-1", email: "ana@ejemplo.test", emailVerified: true, name: "Ana" });
    expect(spy).not.toHaveBeenCalled();
    expect(accountIdOf("https://id.test", "s-1")).toBe("https://id.test#s-1");
  });

  it("RF-NUC-16 (ID token): sin él, o si no se entiende, no hay identidad", async () => {
    const spy = userinfo(() => Response.json({ sub: "s-1", email: "ana@ejemplo.test", email_verified: true }));
    expect(await verifiedProfile({ accessToken: "a" }, OPTIONS)).toBeNull();
    for (const idToken of ["opaco", "a.b.c", "e30.e30.x"]) expect(await verifiedProfile({ idToken, accessToken: "a" }, OPTIONS)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("RF-NUC-16 (audiencia): con varias, o si viene azp, el autorizado tiene que ser este cliente", async () => {
    expect(await profile({ aud: ["fogarr", "otro"] })).toBeNull();
    expect(await profile({ aud: ["fogarr", "otro"], azp: "otro" })).toBeNull();
    expect(await profile({ azp: "otro" })).toBeNull();
    expect(await profile({ aud: "otro" })).toBeNull();
    expect(await profile({ aud: ["fogarr", "otro"], azp: "fogarr" })).not.toBeNull();
    expect(await profile({ aud: ["fogarr"] })).not.toBeNull();
  });

  it("RF-NUC-16 (correo verificado): solo valen true y «true»", async () => {
    expect((await profile({ email_verified: "true" }))?.emailVerified).toBe(true);
    for (const value of [false, "false", 1, "1", "TRUE", null, {}]) expect((await profile({ email_verified: value }))?.emailVerified, String(value)).toBe(false);
    expect(await profile({ email: "no es un correo" })).toMatchObject({ email: null, emailVerified: false });
  });

  it("RF-NUC-16 (userinfo): completa lo que falta, sin redirecciones, y solo si es la misma persona", async () => {
    const spy = userinfo(() => Response.json({ sub: "s-1", email: "ana@ejemplo.test", email_verified: true, name: "Ana U." }));
    expect(await profile({ email: undefined, email_verified: undefined, name: undefined })).toEqual({ sub: "s-1", email: "ana@ejemplo.test", emailVerified: true, name: "Ana U." });
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ redirect: "error" });
    userinfo(() => Response.json({ sub: "s-2", email: "ana@ejemplo.test", email_verified: true }));
    expect(await profile({ email: undefined })).toBeNull();
  });

  it("RF-NUC-16 (userinfo): el correo y su verificación no se mezclan entre las dos fuentes", async () => {
    userinfo(() => Response.json({ sub: "s-1", email_verified: true }));
    expect(await profile({ email_verified: undefined })).toMatchObject({ email: "ana@ejemplo.test", emailVerified: false });
    userinfo(() => Response.json({ sub: "s-1", email: "otra@ejemplo.test", email_verified: true }));
    expect(await profile({ email_verified: undefined })).toMatchObject({ email: "otra@ejemplo.test", emailVerified: true });
  });

  it("RF-NUC-16 (userinfo): caído o desmedido, se sigue solo con el ID token", async () => {
    for (const respond of [() => new Response("", { status: 500 }), () => new Response("x".repeat(MAX_RESPONSE_BYTES + 1)), () => new Response("<html>")]) {
      userinfo(respond);
      expect(await profile({ email: undefined, email_verified: undefined })).toEqual({ sub: "s-1", email: null, emailVerified: false, name: "Ana" });
    }
  });
});
