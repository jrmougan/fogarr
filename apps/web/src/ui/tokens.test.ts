import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { colors } from "@fogarr/core/tokens";

// Las pruebas se ejecutan en Node: leen la hoja de estilos del disco.
const css = readFileSync(join(import.meta.dirname, "../styles.css"), "utf8");

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

function variablesOf(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--fg-([a-z-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
}

describe("tokens de diseño", () => {
  it("las variables CSS coinciden con @fogarr/core/tokens en claro y en oscuro", () => {
    const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
    const manualDarkStart = css.lastIndexOf(':root[data-theme="dark"]');
    const themeStart = css.indexOf("@theme");
    expect(darkStart).toBeLessThan(manualDarkStart);
    const light = variablesOf(css.slice(0, darkStart));
    // El oscuro está dos veces con los mismos valores: según el sistema y elegido a mano.
    const systemDark = variablesOf(css.slice(darkStart, manualDarkStart));
    const manualDark = variablesOf(css.slice(manualDarkStart, themeStart));
    for (const [scheme, actual] of [["light", light], ["dark", systemDark], ["dark", manualDark]] as const) {
      const expected = Object.fromEntries(Object.entries(colors[scheme]).map(([name, value]) => [kebab(name), value]));
      expect(actual, scheme).toEqual(expected);
    }
  });
});
