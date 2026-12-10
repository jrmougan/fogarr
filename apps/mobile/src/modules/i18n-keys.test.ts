import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";
import { isOfflineProcedure } from "@fogarr/api/client";
import { moduleTabs, widgetTitleKey } from "@/core/household";
import { buildMessages } from "@/core/i18n";
import { moduleMessages } from "./messages";
import { mobileRegistry } from "./registry";

// Una clave que no existe se pinta cruda en la pantalla («core.algo.raro»). Esta prueba
// recorre el código de la aplicación y comprueba que cada clave que pinta existe en `es`.

const SRC = join(__dirname, "..");
const messages = buildMessages("es", moduleMessages);

function exists(key: string): boolean {
  let node: unknown = messages;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string";
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** `t("…")` con una clave literal, y literales con forma de clave del núcleo (tablas de claves). */
function literalKeys(): Array<{ file: string; key: string }> {
  return sourceFiles(SRC).flatMap((file) => {
    const code = readFileSync(file, "utf8");
    const calls = [...code.matchAll(/\bt\(\s*"([^"]+)"/g)].map((match) => match[1] as string);
    const tables = [...code.matchAll(/"((?:core|common|errors)\.[A-Za-z]+(?:\.[A-Za-z_]+)+)"/g)].map((match) => match[1] as string);
    // Los nombres de procedimiento de la cola («core.attachments.upload») tienen la misma forma
    // que una clave, pero no se traducen.
    return [...new Set([...calls, ...tables])]
      .filter((key) => !isOfflineProcedure(key))
      .map((key) => ({ file: file.slice(SRC.length + 1), key }));
  });
}

describe("claves i18n que pinta la aplicación", () => {
  it("todas las claves literales existen en es", () => {
    const keys = literalKeys();
    expect(keys.length).toBeGreaterThan(50);
    expect(keys.filter(({ key }) => !exists(key))).toEqual([]);
  });

  it("los títulos de los widgets y las pestañas de los módulos existen en es", () => {
    const missing: string[] = [];
    for (const { descriptor } of mobileRegistry.manifests) {
      for (const widget of descriptor.dashboard ?? []) {
        const key = widgetTitleKey(descriptor.id, widget.id);
        if (!exists(key)) missing.push(key);
      }
      for (const key of [descriptor.nameKey, descriptor.descriptionKey]) if (!exists(key)) missing.push(key);
    }
    for (const tab of moduleTabs(mobileRegistry)) if (!exists(tab.labelKey)) missing.push(tab.labelKey);
    for (const type of ["PERSONAL", "HOME", "GROUP", "EPHEMERAL"]) {
      if (!exists(`core.household.type.${type}`)) missing.push(`core.household.type.${type}`);
    }
    expect(missing).toEqual([]);
  });
});
