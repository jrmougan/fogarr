import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { applyTheme, chooseTheme, getThemePreference, subscribeTheme, THEME_STORAGE_KEY } from "./theme";

const root = join(import.meta.dirname, "../../..");
const bootScript = readFileSync(join(root, "public/theme.js"), "utf8");
const css = readFileSync(join(root, "src/styles.css"), "utf8");
const html = readFileSync(join(root, "index.html"), "utf8");

/** Ejecuta `public/theme.js` como lo haría el navegador al cargar la página. */
function boot(): void {
  new Function(bootScript)();
}

describe("RF-NUC-69 (tema): claro y oscuro según el sistema, con conmutador manual", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  it("sin elección manual no se guarda nada ni se marca <html>: decide el sistema", () => {
    expect(getThemePreference()).toBe("system");
    boot();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("elegir un tema lo aplica al momento, lo guarda en el navegador y avisa a quien escucha", () => {
    let notified = 0;
    const unsubscribe = subscribeTheme(() => (notified += 1));
    chooseTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(getThemePreference()).toBe("dark");
    chooseTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(notified).toBe(2);
    unsubscribe();
  });

  it("volver a «según el sistema» borra la preferencia y quita la marca", () => {
    chooseTheme("dark");
    chooseTheme("system");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(getThemePreference()).toBe("system");
  });

  it("al recargar, public/theme.js aplica lo guardado con la misma clave; un valor desconocido se ignora", () => {
    expect(bootScript).toContain(`"${THEME_STORAGE_KEY}"`);
    for (const theme of ["light", "dark"] as const) {
      chooseTheme(theme);
      document.documentElement.removeAttribute("data-theme");
      boot();
      expect(document.documentElement.getAttribute("data-theme")).toBe(theme);
    }
    window.localStorage.setItem(THEME_STORAGE_KEY, "sepia");
    applyTheme("system");
    boot();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(getThemePreference()).toBe("system");
  });

  it("la página carga theme.js como fichero propio y bloqueante, sin scripts en línea (CSP)", () => {
    expect(html).toContain('<script src="/theme.js"></script>');
    // Ningún <script> con contenido ni atributo style: la CSP los bloquearía.
    expect(html.replace(/<!--[\s\S]*?-->/g, "")).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>|\sstyle=/);
  });

  it("la hoja de estilos sigue al sistema y deja que la elección manual mande en los dos sentidos", () => {
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\)/);
    expect(css).toMatch(/:root\[data-theme="dark"\] \{\s*color-scheme: dark;/);
    expect(css).toMatch(/:root\[data-theme="light"\] \{\s*color-scheme: light;/);
  });
});
