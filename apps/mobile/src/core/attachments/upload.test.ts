import { describe, expect, it } from "@jest/globals";
import { fitWithin } from "./image-size";
import { ApiCallError, extensionFor, uploadAttachment, type UploadRequest } from "./upload";

const ATTACHMENT = {
  id: "att_1",
  mimeType: "image/webp",
  sizeBytes: 10,
  width: 1,
  height: 1,
  hasThumb: true,
  originalName: "foto.jpg",
  title: "Ticket",
  uploadedByMemberId: "m1",
  createdAt: "2026-12-10T10:00:00.000Z",
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function run(response: Response) {
  const requests: UploadRequest[] = [];
  const tokens: string[] = [];
  const promise = uploadAttachment({
    serverUrl: "https://casa.ejemplo.org",
    householdId: "h 1",
    idempotencyKey: "clave-1",
    file: { uri: "file:///pending/o_1.jpg", mimeType: "image/jpeg", name: "o_1.jpg" },
    title: "Ticket",
    headers: { "X-Fogarr-Client": "mobile/0.1.0", "Accept-Language": "es" },
    authorized: (send) => {
      tokens.push("fgd_a_x");
      return send("fgd_a_x");
    },
    transport: async (request) => {
      requests.push(request);
      return response;
    },
  });
  return { promise, requests, tokens };
}

describe("RF-NUC-70, RF-NUC-73 (subida por URI; sin cámara propia ni PDF): subida de un fichero local desde la aplicación", () => {
  it("RF-NUC-160: envía multipart con Idempotency-Key, la credencial y las cabeceras de la aplicación, y valida la respuesta", async () => {
    const { promise, requests } = run(json(201, ATTACHMENT));
    await expect(promise).resolves.toEqual({ attachment: ATTACHMENT, replayed: false });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://casa.ejemplo.org/api/v1/households/h%201/attachments",
      file: { uri: "file:///pending/o_1.jpg", mimeType: "image/jpeg", name: "o_1.jpg" },
      fields: { title: "Ticket" },
      headers: {
        "X-Fogarr-Client": "mobile/0.1.0",
        "Accept-Language": "es",
        authorization: "Bearer fgd_a_x",
        "Idempotency-Key": "clave-1",
      },
    });
  });

  it("RF-NUC-160: distingue la respuesta repetida (Idempotent-Replayed: true)", async () => {
    const { promise } = run(json(201, ATTACHMENT, { "Idempotent-Replayed": "true" }));
    await expect(promise).resolves.toMatchObject({ replayed: true, attachment: { id: "att_1" } });
  });

  it("un error de la API se lanza con su estado, código y datos (para clasificarlo en la cola)", async () => {
    const { promise } = run(json(409, { defined: true, code: "CONFLICT", status: 409, message: "x", data: { reason: "idempotency-key-reused" } }));
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiCallError);
    expect(error).toMatchObject({ status: 409, code: "CONFLICT", data: { reason: "idempotency-key-reused" } });
    const { promise: noBody } = run(new Response("<html>", { status: 502 }));
    await expect(noBody).rejects.toMatchObject({ status: 502, code: "HTTP_502" });
  });

  it("una respuesta correcta que no es un adjunto no se da por buena", async () => {
    const { promise } = run(json(201, { hola: true }));
    await expect(promise).rejects.toThrow();
  });
});

describe("RF-NUC-73 (preparación): foto antes de subirla", () => {
  it("lado mayor de 2560 px como mucho, conservando la proporción", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2560 });
    expect(fitWithin(3024, 4032)).toEqual({ height: 2560 });
    expect(fitWithin(2560, 1440)).toBeNull();
    expect(fitWithin(0, 0)).toBeNull();
    expect(fitWithin(Number.NaN, 10)).toBeNull();
  });

  it("extensión de la copia local según el tipo", () => {
    expect(extensionFor("image/jpeg")).toBe("jpg");
    expect(extensionFor("application/pdf")).toBe("pdf");
    expect(extensionFor("text/plain")).toBe("bin");
  });
});
