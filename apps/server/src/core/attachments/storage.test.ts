import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectAcceptedTypeOf } from "./detect";
import { contentDisposition, contentHeaders } from "./disposition";
import { assertStorageKey, LocalStorage, storageKeyFor, StorageKeyError, thumbKeyOf } from "./storage";

const HOUSEHOLD = "h".repeat(24);
const ID = "a".repeat(24);

describe("almacén local de adjuntos", () => {
  const base = mkdtempSync(path.join(tmpdir(), "fogarr-storage-"));
  const storage = new LocalStorage(path.join(base, "data"));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it("RF-NUC-70 (ruta en disco): la clave es hogar/año/mes/identificador y nada más encaja", () => {
    const key = storageKeyFor(HOUSEHOLD, ID, "webp", new Date("2026-03-09T23:59:59Z"));
    expect(key).toBe(`${HOUSEHOLD}/2026/03/${ID}.webp`);
    expect(thumbKeyOf(key)).toBe(`${HOUSEHOLD}/2026/03/${ID}.thumb.webp`);
    expect(storage.resolve(key)).toBe(path.join(base, "data", "attachments", HOUSEHOLD, "2026", "03", `${ID}.webp`));
    const hostile = [
      "",
      "../../etc/passwd",
      `${HOUSEHOLD}/2026/03/../../../${ID}.webp`,
      `${HOUSEHOLD}/2026/03/${ID}.webp/../../x.webp`,
      `/${HOUSEHOLD}/2026/03/${ID}.webp`,
      `${HOUSEHOLD}/2026/13/${ID}.webp`,
      `${HOUSEHOLD}/2026/03/${ID}.php`,
      `${HOUSEHOLD}/2026/03/${ID}.webp\u0000.php`,
      `${HOUSEHOLD}/2026/03/${ID}.webp\n`,
      `${HOUSEHOLD}\\2026\\03\\${ID}.webp`,
      `${HOUSEHOLD}/2026/03/.tmp.webp`,
      `.tmp/2026/03/${ID}.webp`,
      `${HOUSEHOLD.toUpperCase()}/2026/03/${ID}.webp`,
      `${HOUSEHOLD}/2026/03/${"a".repeat(300)}.webp`,
    ];
    for (const key of hostile) {
      expect(() => assertStorageKey(key), JSON.stringify(key)).toThrow(StorageKeyError);
      expect(() => storage.resolve(key), JSON.stringify(key)).toThrow(StorageKeyError);
    }
    // Los identificadores de la importación de killbill (07 §3.1) llevan guion bajo: hogar
    // personal `p_<userId>` y ticket `kb_<hash>`.
    const imported = storageKeyFor("p_cm5x0r9k00001abcdefghijkl", `kb_${"0a".repeat(20)}`, "webp", new Date("2026-11-01T12:00:00Z"));
    expect(imported).toBe(`p_cm5x0r9k00001abcdefghijkl/2026/11/kb_${"0a".repeat(20)}.webp`);
    expect(storage.resolve(imported).startsWith(storage.root)).toBe(true);
    // Un identificador manipulado tampoco compone una clave.
    expect(() => storageKeyFor("../..", ID, "webp", new Date())).toThrow(StorageKeyError);
    expect(() => storageKeyFor(HOUSEHOLD, "../../x", "pdf", new Date())).toThrow(StorageKeyError);
    // El mensaje no repite la clave (puede venir de datos manipulados).
    expect(new StorageKeyError("../../secreto").message).not.toContain("secreto");
  });

  it("RF-NUC-70 (ruta en disco): solo coloca ficheros de SU área temporal, nunca lee ni borra fuera de la raíz", async () => {
    const outside = path.join(base, "fuera.txt");
    writeFileSync(outside, "no me toques");
    const key = storageKeyFor(HOUSEHOLD, ID, "pdf", new Date("2026-03-09T00:00:00Z"));
    await expect(storage.put(key, outside)).rejects.toThrow(StorageKeyError);
    await expect(storage.discard(outside)).rejects.toThrow(StorageKeyError);
    await expect(storage.delete("../fuera.txt")).rejects.toThrow(StorageKeyError);
    await expect(storage.get("../fuera.txt", "application/pdf")).rejects.toThrow(StorageKeyError);
    expect(existsSync(outside)).toBe(true);

    const temporary = await storage.temporaryPath();
    expect(path.dirname(temporary)).toBe(path.join(storage.root, ".tmp"));
    writeFileSync(temporary, "%PDF-1.4");
    await storage.put(key, temporary);
    expect(existsSync(temporary)).toBe(false);
    expect(await storage.stat(key)).toEqual({ sizeBytes: 8 });
    expect(await (await storage.get(key, "application/pdf"))?.text()).toBe("%PDF-1.4");
    const copyKey = storageKeyFor("b".repeat(24), "c".repeat(24), "pdf", new Date("2026-04-01T00:00:00Z"));
    await storage.copy(key, copyKey);
    expect(await storage.stat(copyKey)).toEqual({ sizeBytes: 8 });
    expect(readdirSync(path.join(storage.root, ".tmp"))).toEqual([]);
    await storage.delete(key);
    await storage.delete(key); // borrar lo que no existe no falla
    expect(await storage.stat(key)).toBeNull();
    expect(await storage.get(key, "application/pdf")).toBeNull();

    // Restos de un proceso que murió a media subida: se barren por antigüedad.
    writeFileSync(await storage.temporaryPath(), "resto");
    expect(await storage.sweepTemporary(new Date(), 60_000)).toBe(0);
    expect(await storage.sweepTemporary(new Date(Date.now() + 120_000), 60_000)).toBe(1);
  });
});

describe("cabeceras de descarga", () => {
  it("RF-NUC-71 (cabeceras de la descarga): el nombre no puede inyectar cabeceras y solo las imágenes se muestran en línea", () => {
    expect(contentHeaders("foto.jpg", "image/webp")).toEqual({
      "content-disposition": `inline; filename="foto.webp"; filename*=UTF-8''foto.webp`,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    });
    expect(contentHeaders("página.html", "application/pdf")["content-disposition"]).toBe(`attachment; filename="p_gina.pdf"; filename*=UTF-8''p%C3%A1gina.pdf`);
    for (const name of ['a"b\\c.pdf', "x\r\nSet-Cookie: a=b", "ñ'()*", "\u0000‮"]) {
      const value = contentDisposition("attachment", name);
      expect(value, JSON.stringify(name)).toMatch(/^attachment; filename="[\x20-\x21\x23-\x5b\x5d-\x7e]*"; filename\*=UTF-8''[A-Za-z0-9%._~!$&+-]*$/);
    }
  });
});

describe("tipo por contenido", () => {
  it("RF-NUC-70 (tipo por bytes mágicos): solo JPEG, PNG, WebP y PDF; lo demás, aunque sea un formato conocido, es null", async () => {
    const pad = (head: number[] | string) => Buffer.concat([Buffer.from(head as never, "latin1"), Buffer.alloc(64)]);
    expect(await detectAcceptedTypeOf(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(await detectAcceptedTypeOf(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]))).toBe("image/png");
    expect(await detectAcceptedTypeOf(pad("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))).toBe("image/webp");
    expect(await detectAcceptedTypeOf(pad("%PDF-1.7\n"))).toBe("application/pdf");
    for (const other of [pad("GIF89a"), pad("PK\u0003\u0004"), pad([0x7f, 0x45, 0x4c, 0x46]), pad("MZ"), pad("<svg xmlns='http://www.w3.org/2000/svg'>"), pad("<!doctype html>"), pad("RIFF\u0000\u0000\u0000\u0000WAVEfmt "), Buffer.alloc(0)]) {
      expect(await detectAcceptedTypeOf(other), other.subarray(0, 8).toString("latin1")).toBeNull();
    }
  });
});
