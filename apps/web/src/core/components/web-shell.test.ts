import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../../..");
const html = readFileSync(join(root, "index.html"), "utf8").replace(/<!--[\s\S]*?-->/g, "");

/** Todo el código fuente de la web (sin pruebas), para buscar API que no debe usar. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("RF-NUC-06 (a) (web): adaptable, sin instalación ni service worker", () => {
  it("la página se adapta al ancho del dispositivo", () => {
    expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1[^"]*"/);
  });

  it("no lleva manifiesto de instalación", () => {
    expect(html).not.toMatch(/rel="manifest"/);
    expect(readdirSync(join(root, "public")).filter((name) => /manifest|\.webmanifest$/.test(name))).toEqual([]);
  });

  it("no registra un service worker ni usa Web Push", () => {
    expect(existsSync(join(root, "public/sw.js"))).toBe(false);
    for (const path of sources(join(root, "src"))) {
      expect(readFileSync(path, "utf8"), path).not.toMatch(/serviceWorker|PushManager|pushManager/);
    }
  });
});
