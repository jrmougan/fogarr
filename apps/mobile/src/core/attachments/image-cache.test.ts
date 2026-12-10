import { describe, expect, it, jest } from "@jest/globals";
import { attachmentContentUrl, attachmentImageName, loadAttachmentImage, type AttachmentImageFiles } from "./image-cache";
import type { AuthorizedSend } from "./upload";

function memoryFiles(): AttachmentImageFiles & { saved: Map<string, Uint8Array> } {
  const saved = new Map<string, Uint8Array>();
  return {
    saved,
    find: (name) => (saved.has(name) ? `file:///images/${name}` : null),
    save: (name, bytes) => {
      saved.set(name, bytes);
      return `file:///images/${name}`;
    },
  };
}

const authorized: AuthorizedSend = (send) => send("fgd_a_token");

describe("RF-NUC-71 (aplicación): imagen de un adjunto con la credencial en la cabecera", () => {
  it("pide el contenido con `Authorization` (nunca en la URL), lo guarda y la segunda vez no vuelve a pedirlo", async () => {
    const files = memoryFiles();
    const requests: Request[] = [];
    const fetch = jest.fn(async (request: Request) => {
      requests.push(request);
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/webp" } });
    });
    const options = { serverUrl: "https://casa.example", householdId: "h1", attachmentId: "a1", variant: "thumb" as const, authorized, fetch, files, headers: { "x-fogarr-client": "mobile" } };
    await expect(loadAttachmentImage(options)).resolves.toBe("file:///images/h1-a1-thumb.img");
    expect(requests[0]?.url).toBe("https://casa.example/api/v1/households/h1/attachments/a1/content?variant=thumb");
    expect(requests[0]?.url).not.toMatch(/fgd_/);
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer fgd_a_token");
    expect(requests[0]?.headers.get("x-fogarr-client")).toBe("mobile");
    expect([...(files.saved.get("h1-a1-thumb.img") ?? [])]).toEqual([1, 2, 3]);
    await loadAttachmentImage(options);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("un 404 (otro hogar o no existe) es un error de la API y no guarda nada; lo que no es imagen, tampoco", async () => {
    const files = memoryFiles();
    const notFound = async () => new Response(JSON.stringify({ code: "NOT_FOUND", message: "No existe" }), { status: 404, headers: { "content-type": "application/json" } });
    await expect(loadAttachmentImage({ serverUrl: "https://casa.example", householdId: "h2", attachmentId: "a1", variant: "original", authorized, fetch: notFound, files })).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    const html = async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } });
    await expect(loadAttachmentImage({ serverUrl: "https://casa.example", householdId: "h1", attachmentId: "a1", variant: "original", authorized, fetch: html, files })).rejects.toMatchObject({
      status: 415,
    });
    expect(files.saved.size).toBe(0);
  });

  it("el nombre lleva el hogar y rechaza identificadores con rutas; la URL del original no lleva variante", () => {
    expect(attachmentImageName("h1", "a1", "original")).toBe("h1-a1-original.img");
    expect(() => attachmentImageName("../h1", "a1", "thumb")).toThrow();
    expect(attachmentContentUrl("https://casa.example", "h1", "a1", "original")).toBe("https://casa.example/api/v1/households/h1/attachments/a1/content");
  });
});
