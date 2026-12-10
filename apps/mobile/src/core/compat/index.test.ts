import { describe, expect, it } from "@jest/globals";
import { API_REVISION, MIN_SERVER_REVISION } from "@fogarr/api/revision";
import { probeServer } from "./index";

const meta = (api: { revision: number; minClientRevision: number }, app = "fogarr") => ({
  app,
  serverVersion: "1.0.0",
  api: { version: 1, ...api },
  instanceName: "Casa",
  features: { push: "off", ocr: false, ephemeral: false, oidc: false, devicePairing: true },
});
const respond = (status: number, body: unknown, contentType = "application/json") => async () =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": contentType } });

describe("RF-NUC-152: comprobar la dirección con meta", () => {
  it("reconoce un servidor de fogarr compatible", async () => {
    await expect(probeServer("https://casa.ejemplo.org/api/v1", respond(200, meta({ revision: API_REVISION, minClientRevision: 1 })))).resolves.toMatchObject({
      status: "ok",
    });
  });

  it("«En esta dirección no hay un servidor de fogarr»: otra web, un 404 o una página HTML", async () => {
    await expect(probeServer("https://otra.example/api/v1", respond(404, "<html></html>", "text/html"))).resolves.toEqual({ status: "not-fogarr" });
    await expect(probeServer("https://otra.example/api/v1", respond(200, meta({ revision: 9, minClientRevision: 1 }, "otra")))).resolves.toEqual({
      status: "not-fogarr",
    });
  });

  it("sin respuesta, no se puede conectar", async () => {
    const offline = async (): Promise<Response> => {
      throw new TypeError("Network request failed");
    };
    await expect(probeServer("https://casa.ejemplo.org/api/v1", offline)).resolves.toEqual({ status: "unreachable" });
  });
});

describe("RF-NUC-158: compatibilidad de versiones en la aplicación", () => {
  it("un servidor anterior a MIN_SERVER_REVISION bloquea con «servidor demasiado antiguo»", async () => {
    expect(MIN_SERVER_REVISION).toBe(7);
    await expect(probeServer("https://casa.ejemplo.org/api/v1", respond(200, meta({ revision: 6, minClientRevision: 1 })))).resolves.toMatchObject({
      status: "incompatible",
      verdict: "server-too-old",
    });
  });

  it("un servidor que exige un cliente más nuevo bloquea con «Actualiza la aplicación»", async () => {
    await expect(
      probeServer("https://casa.ejemplo.org/api/v1", respond(200, meta({ revision: API_REVISION + 5, minClientRevision: API_REVISION + 1 }))),
    ).resolves.toMatchObject({ status: "incompatible", verdict: "client-too-old" });
  });
});
