import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tablesWithScope } from "@/core/db";
import { readZip } from "@/core/testing/zip";
import { CORE_EXPORTED_TABLES, CORE_OMITTED_TABLES } from "./core-exporter";
import { JsonDocument } from "./json";
import { ExportStorage } from "./storage";
import { ZipWriter } from "./zip";

const NOW = new Date("2026-12-20T10:20:30Z");
let dir = "";
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "fogarr-export-"));
});
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function zipOf(name: string, write: (zip: ZipWriter) => Promise<void>) {
  const target = path.join(dir, name);
  const file = await open(target, "w");
  try {
    const zip = new ZipWriter(file, NOW);
    await write(zip);
    const size = await zip.finish();
    return { size, bytes: readFileSync(target) };
  } finally {
    await file.close();
  }
}

describe("escritor de ZIP", () => {
  it("RF-NUC-134 (formato del ZIP): lo que se escribe es lo que se lee, comprimido y sin comprimir, a trozos y vacío", async () => {
    const long = Buffer.from("año, céntimos y 🏠\n".repeat(20_000));
    const { size, bytes } = await zipOf("a.zip", async (zip) => {
      const json = await zip.entry("core.json", { compress: true });
      for (let at = 0; at < long.length; at += 7_001) await json.write(long.subarray(at, at + 7_001));
      await json.close();
      const image = await zip.entry("attachments/abc.webp", { compress: false });
      await image.write(Buffer.from([1, 2, 3]));
      await image.write(Buffer.from([4]));
      await image.close();
      await (await zip.entry("empty.json", { compress: true })).close();
    });
    expect(size).toBe(bytes.length);
    expect(bytes.length).toBeLessThan(long.length / 10);
    const entries = readZip(bytes);
    expect([...entries.keys()]).toEqual(["core.json", "attachments/abc.webp", "empty.json"]);
    expect(entries.get("core.json")?.equals(long)).toBe(true);
    expect([...(entries.get("attachments/abc.webp") ?? [])]).toEqual([1, 2, 3, 4]);
    expect(entries.get("empty.json")?.length).toBe(0);
  });

  it("RF-NUC-134 (nombres seguros): rechaza rutas absolutas, «..», barras invertidas, controles, mayúsculas y repetidos", async () => {
    await zipOf("b.zip", async (zip) => {
      for (const name of ["", "/etc/passwd", "../a", "a/../b", "a/..", "a\\b", "c:a", "a\0b", "a\nb", "A.json", ".oculto", "a//b", "a/", "x".repeat(201)]) {
        await expect(zip.entry(name, { compress: false }), JSON.stringify(name)).rejects.toThrow(/no válido/);
      }
      const entry = await zip.entry("a.json", { compress: false });
      await expect(zip.entry("b.json", { compress: false })).rejects.toThrow(/abierta/);
      await expect(zip.finish()).rejects.toThrow(/abierta/);
      await entry.close();
      await expect(zip.entry("a.json", { compress: false })).rejects.toThrow(/repetida/);
    });
  });
});

describe("JSON en flujo", () => {
  it("produce JSON válido con campos, colecciones vacías y filas, y corta al abortar", async () => {
    const { bytes } = await zipOf("c.zip", async (zip) => {
      const document = new JsonDocument(await zip.entry("a.json", { compress: true }));
      await document.field("createdAt", NOW);
      await document.collection("none", []);
      await document.collection("rows", Array.from({ length: 3_000 }, (_, n) => ({ n, text: "«ñ»\u2028\"" })));
      await expect(document.field("none", 1)).rejects.toThrow(/repetido/);
      await document.close();
    });
    const parsed = JSON.parse(String(readZip(bytes).get("a.json"))) as { createdAt: string; none: unknown[]; rows: unknown[] };
    expect(parsed.createdAt).toBe("2026-12-20T10:20:30.000Z");
    expect(parsed.none).toEqual([]);
    expect(parsed.rows).toHaveLength(3_000);
    expect(parsed.rows[2_999]).toEqual({ n: 2_999, text: "«ñ»\u2028\"" });

    await zipOf("d.zip", async (zip) => {
      const entry = await zip.entry("a.json", { compress: true });
      const document = new JsonDocument(entry, AbortSignal.abort());
      await expect(document.close()).rejects.toThrow();
      await entry.close();
    });
  });
});

describe("almacén de exportaciones", () => {
  const household = "hogar0001";
  it("RF-NUC-134 (fichero): se publica con rename, con permisos 600, y una clave con ruta se rechaza", async () => {
    const storage = new ExportStorage(dir);
    const temporary = await storage.createTemporary("exporta01", 1);
    await temporary.file.write(Buffer.from("PK"));
    await temporary.file.close();
    const key = `${household}/exporta01.zip`;
    expect(await storage.get(key, "a.zip", "application/zip")).toBeNull();
    await storage.put(key, temporary.path);
    expect(existsSync(temporary.path)).toBe(false);
    expect(statSync(path.join(storage.root, key)).mode & 0o777).toBe(0o600);
    const file = await storage.get(key, "a.zip", "application/zip");
    expect([file?.name, file?.type, file?.size]).toEqual(["a.zip", "application/zip", 2]);
    expect(await new Response(file).text()).toBe("PK");
    for (const bad of ["../x.zip", `${household}/../../a.zip`, "/etc/passwd", `${household}/a.txt`, `${household}\\exporta01.zip`]) {
      await expect(storage.get(bad, "a.zip", "application/zip"), bad).rejects.toThrow(/no válida/);
      await expect(storage.delete(bad), bad).rejects.toThrow(/no válida/);
    }
  });

  it("RF-NUC-134 (limpieza): barre los restos viejos y respeta los recientes y los que tienen dueño", async () => {
    const storage = new ExportStorage(path.join(dir, "sweep"));
    const make = async (id: string, ageHours: number, publish: boolean) => {
      const temporary = await storage.createTemporary(id, 1);
      await temporary.file.close();
      const key = `${household}/${id}.zip`;
      if (publish) await storage.put(key, temporary.path);
      const file = publish ? path.join(storage.root, key) : temporary.path;
      writeFileSync(file, "x");
      const at = new Date(NOW.getTime() - ageHours * 3_600_000);
      utimesSync(file, at, at);
      return { key, file };
    };
    const oldTemporary = await make("temporal1", 48, false);
    const newTemporary = await make("temporal2", 1, false);
    const orphan = await make("huerfano1", 48, true);
    const owned = await make("condueno1", 48, true);
    expect(await storage.sweep(NOW, 24 * 3_600_000, (key) => key === owned.key)).toBe(2);
    expect([oldTemporary, newTemporary, orphan, owned].map(({ file }) => existsSync(file))).toEqual([false, true, false, true]);
    expect(await new ExportStorage(path.join(dir, "nada")).sweep(NOW, 0, () => false)).toBe(0);
  });
});

it("RF-NUC-134: cada tabla de hogar del núcleo se exporta o se omite con un motivo", () => {
  const core = tablesWithScope("tenant").filter((table) => table.startsWith("core_"));
  expect([...CORE_EXPORTED_TABLES, ...Object.keys(CORE_OMITTED_TABLES)].sort()).toEqual([...core].sort());
});
