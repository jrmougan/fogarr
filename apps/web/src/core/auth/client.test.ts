import { describe, expect, it, vi } from "vitest";
import { signIn, startSso, startSsoLink, verifySecondFactor } from "./client";

interface Sent {
  path: string;
  body: unknown;
}

// Better Auth se queda con `fetch` al crear el cliente, es decir, al importar `./client`: el
// doble tiene que estar puesto antes.
const mocks = vi.hoisted(() => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  return { fetch };
});

/** El servidor responde siempre lo mismo; devuelve lo que ha recibido. */
function server(status: number, body: unknown): Sent[] {
  const sent: Sent[] = [];
  mocks.fetch.mockImplementation(async (input: string | URL, init?: RequestInit) => {
    sent.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) });
    return Response.json(body, { status });
  });
  return sent;
}

describe("cliente de /api/auth", () => {
  it("RF-NUC-15 (inicio de sesión): la respuesta `twoFactorRedirect` no es una sesión", async () => {
    server(200, { twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    expect(await signIn("ana@fogarr.test", "x")).toEqual({ ok: false, reason: "twoFactor" });
    server(200, { redirect: false, token: "t", user: { id: "u1" } });
    expect(await signIn("ana@fogarr.test", "x")).toEqual({ ok: true });
  });

  it("RF-NUC-11: en una dirección que no es la de fogarr, el motivo trae el aviso del servidor con la correcta", async () => {
    server(403, { code: "WRONG_ADDRESS", status: 403, message: "Ábrelo en https://casa.fogarr.test" });
    const wrong = { ok: false, reason: "unavailable", message: "Ábrelo en https://casa.fogarr.test" };
    expect(await signIn("ana@fogarr.test", "x")).toEqual(wrong);
    expect(await startSso("/", vi.fn())).toEqual(wrong);
    server(403, { code: "FORBIDDEN", status: 403, message: "No" });
    expect(await signIn("ana@fogarr.test", "x")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("RNF-NUC-11: un fallo del servidor no es falta de conexión, y su texto llega; el de un proxy, no", async () => {
    server(500, { code: "INTERNAL_SERVER_ERROR", status: 500, message: "Ha fallado. Código: abc" });
    const failed = { ok: false, reason: "serverFailed", message: "Ha fallado. Código: abc" };
    expect(await signIn("ana@fogarr.test", "x")).toEqual(failed);
    expect(await verifySecondFactor("123456", "totp")).toEqual(failed);
    expect(await startSso("/", vi.fn())).toEqual(failed);
    server(502, { message: "Bad Gateway" });
    expect(await signIn("ana@fogarr.test", "x")).toEqual({ ok: false, reason: "serverFailed" });
    mocks.fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await signIn("ana@fogarr.test", "x")).toEqual({ ok: false, reason: "unavailable" });
  });

  it("RF-NUC-15 (segundo paso): cada clase de código va a su ruta, y solo con el código", async () => {
    const sent = server(200, { token: "t", user: {} });
    expect(await verifySecondFactor("123 456", "totp")).toEqual({ ok: true });
    expect(await verifySecondFactor(" ABCD-EFGH ", "recovery")).toEqual({ ok: true });
    expect(sent).toEqual([
      { path: "/api/auth/two-factor/verify-totp", body: { code: "123456" } },
      { path: "/api/auth/two-factor/verify-backup-code", body: { code: "ABCD-EFGH" } },
    ]);
  });

  it.each([
    [401, "INVALID_CODE", "invalidCode"],
    [401, "INVALID_BACKUP_CODE", "invalidCode"],
    [422, "VALIDATION_ERROR", "invalidCode"],
    [401, "INVALID_TWO_FACTOR_COOKIE", "expired"],
    [400, "TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE", "expired"],
    [429, "ACCOUNT_TEMPORARILY_LOCKED", "rateLimited"],
    [429, "RATE_LIMITED", "rateLimited"],
    [409, undefined, "retry"],
    [500, undefined, "serverFailed"],
  ])("RF-NUC-15 (fallos del segundo paso): %i %s es «%s»", async (status, code, reason) => {
    server(status, { code, message: "x" });
    expect(await verifySecondFactor("123456", "totp")).toEqual({ ok: false, reason });
  });

  it("RF-NUC-16 (ida al proveedor): envía solo a dónde volver y va a la dirección que responde el servidor", async () => {
    const sent = server(200, { url: "https://id.fogarr.test/authorize?x=1", redirect: false });
    const leave = vi.fn();
    expect(await startSso("/pair?a=1", leave)).toEqual({ ok: true });
    expect(await startSsoLink(leave)).toEqual({ ok: true });
    expect(sent).toEqual([
      { path: "/api/auth/sign-in/social", body: { callbackURL: "/pair?a=1" } },
      { path: "/api/auth/link-social", body: {} },
    ]);
    expect(leave.mock.calls).toEqual([["https://id.fogarr.test/authorize?x=1"], ["https://id.fogarr.test/authorize?x=1"]]);
  });

  it("RF-NUC-16 (ida al proveedor): no navega a una dirección que no sea http(s) ni si el proveedor no responde", async () => {
    const leave = vi.fn();
    server(200, { url: "javascript:alert(1)" });
    expect(await startSso("/", leave)).toEqual({ ok: false, reason: "unavailable" });
    server(503, { code: "SSO_UNAVAILABLE" });
    expect(await startSso("/", leave)).toEqual({ ok: false, reason: "ssoUnavailable" });
    server(429, { code: "RATE_LIMITED" });
    expect(await startSsoLink(leave)).toEqual({ ok: false, reason: "rateLimited" });
    expect(leave).not.toHaveBeenCalled();
  });
});
