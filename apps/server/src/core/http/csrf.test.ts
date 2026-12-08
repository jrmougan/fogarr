import { describe, expect, it } from "vitest";
import { checkCsrf } from "./csrf";

const ORIGIN = "https://casa.ejemplo.org";
const request = (method: string, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/v1/households/h1/lists`, { method, headers });

describe("checkCsrf", () => {
  it("no afecta a las lecturas ni a las peticiones sin credenciales ambientales", () => {
    expect(checkCsrf(request("GET", { cookie: "s=1", origin: "https://otra.web" }), ORIGIN)).toEqual({ ok: true });
    expect(checkCsrf(request("POST", { origin: "https://otra.web" }), ORIGIN)).toEqual({ ok: true });
    // Con `Authorization` la cookie se ignora: aplicación móvil y claves de API quedan exentas.
    expect(
      checkCsrf(request("POST", { cookie: "s=1", authorization: "Bearer fgd_a_x", origin: "https://otra.web" }), ORIGIN),
    ).toEqual({ ok: true });
  });

  it("una mutación con cookie exige el origen de FOGARR_URL", () => {
    const json = { cookie: "s=1", "content-type": "application/json" };
    expect(checkCsrf(request("POST", { ...json, origin: ORIGIN }), ORIGIN)).toEqual({ ok: true });
    expect(checkCsrf(request("POST", { ...json, origin: "https://otra.web" }), ORIGIN)).toEqual({ ok: false, reason: "origin" });
    expect(checkCsrf(request("DELETE", { ...json, origin: "null" }), ORIGIN)).toEqual({ ok: false, reason: "origin" });
  });

  it("sin cabecera Origin exige Sec-Fetch-Site: same-origin", () => {
    const json = { cookie: "s=1", "content-type": "application/json" };
    expect(checkCsrf(request("PATCH", { ...json, "sec-fetch-site": "same-origin" }), ORIGIN)).toEqual({ ok: true });
    expect(checkCsrf(request("PATCH", { ...json, "sec-fetch-site": "cross-site" }), ORIGIN)).toEqual({ ok: false, reason: "origin" });
    expect(checkCsrf(request("PATCH", json), ORIGIN)).toEqual({ ok: false, reason: "origin" });
  });

  it("solo admite cuerpos JSON o multipart", () => {
    const base = { cookie: "s=1", origin: ORIGIN };
    expect(checkCsrf(request("POST", { ...base, "content-type": "multipart/form-data; boundary=x" }), ORIGIN)).toEqual({ ok: true });
    expect(checkCsrf(request("POST", { ...base, "content-type": "application/json; charset=utf-8" }), ORIGIN)).toEqual({ ok: true });
    expect(checkCsrf(request("POST", { ...base, "content-type": "text/plain" }), ORIGIN)).toEqual({ ok: false, reason: "content-type" });
    expect(checkCsrf(request("POST", { ...base, "content-type": "application/x-www-form-urlencoded" }), ORIGIN)).toEqual({
      ok: false,
      reason: "content-type",
    });
    // Una acción sin cuerpo (p. ej. DELETE) no lleva Content-Type.
    expect(checkCsrf(request("DELETE", base), ORIGIN)).toEqual({ ok: true });
  });
});
