import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { SERVER_ENV } from "../../playwright.config";
import { ADMIN } from "../support/account";
import { hasBottomBar, navLink } from "../support/nav";

// Arranque del servidor compilado y forma de la web. No depende del tamaño de la pantalla
// salvo donde se dice.

const MAIN = path.resolve(import.meta.dirname, "../../../server/dist/main.js");

/** Arranca el servidor compilado con otro `FOGARR_SECRET` y devuelve cómo termina. */
function startWith(secret: string | undefined): { status: number | null; stderr: string } {
  const { FOGARR_SECRET: _valid, ...rest } = SERVER_ENV;
  const env: Record<string, string> = { PATH: process.env["PATH"] ?? "", ...rest, PORT: String(Number(SERVER_ENV.PORT) + 7) };
  if (secret !== undefined) env["FOGARR_SECRET"] = secret;
  // Si arrancara (no debe), el límite de tiempo lo mata y `status` sería `null`.
  const result = spawnSync(process.execPath, [MAIN], { env, encoding: "utf8", timeout: 20_000 });
  return { status: result.status, stderr: result.stderr };
}

test("RF-NUC-01 (proceso compilado, no el contenedor): con FOGARR_SECRET ausente, corto o de ejemplo el servidor termina con código distinto de 0 y un mensaje en español que nombra la variable", () => {
  for (const secret of [undefined, "demasiado-corto", "CAMBIA-ESTO"]) {
    const { status, stderr } = startWith(secret);
    expect(status, String(secret)).not.toBeNull();
    expect(status, String(secret)).not.toBe(0);
    expect(stderr, String(secret)).toContain("Configuración no válida");
    expect(stderr, String(secret)).toContain("FOGARR_SECRET");
    if (secret) expect(stderr).not.toContain(secret);
  }
});

test("RF-NUC-01 (proceso compilado, no el contenedor): con un entorno válido arranca y GET /api/health responde 200 con el estado, la versión y la base de datos", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  const body = (await response.json()) as Record<string, unknown>;
  expect(body).toMatchObject({ status: "ok", db: "ok" });
  expect(body["version"]).toMatch(/^\d+\.\d+\.\d+/);
});

test("RF-NUC-06 (a) (web): es adaptable y usable desde el móvil, sin manifiesto de instalación ni service worker, y `/` lleva al hogar", async ({ page, request }) => {
  await page.goto("/");
  // `/` no es una página comercial: lleva al último hogar.
  await expect(page).toHaveURL(/\/h\/[0-9a-z]+$/);
  await expect(page.getByTestId("household-name")).toHaveText(ADMIN.household);
  const home = new URL(page.url()).pathname;

  expect(await page.locator('link[rel="manifest"]').count()).toBe(0);
  const manifest = await request.get("/manifest.webmanifest");
  expect(manifest.headers()["content-type"] ?? "").not.toContain("manifest");
  expect(await page.evaluate(async () => ("serviceWorker" in navigator ? (await navigator.serviceWorker.getRegistrations()).length : 0))).toBe(0);
  expect((await request.get("/sw.js")).headers()["content-type"] ?? "").not.toContain("javascript");

  const mobile = await hasBottomBar(page);
  const viewport = page.viewportSize();
  expect(mobile).toBe((viewport?.width ?? 0) < 1024);

  // Ninguna pantalla desborda a lo ancho: se usa sin desplazamiento horizontal.
  for (const route of [home, `${home}/expenses`, `${home}/settings`, `${home}/settings/members`, `${home}/notifications`, "/account", "/households"]) {
    await page.goto(route);
    await expect(page.getByRole("main")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, route).toBeLessThanOrEqual(0);
  }

  await page.goto(home);
  if (mobile) {
    // La barra inferior queda fija abajo, a todo lo ancho, con objetivos táctiles de 44 px o más.
    const bar = await page.getByTestId("nav-bottom").boundingBox();
    expect(bar && viewport && Math.round(bar.y + bar.height) === viewport.height && Math.round(bar.width) === viewport.width).toBe(true);
    for (const target of await page.getByTestId("nav-bottom").locator("a, button").all()) {
      const box = await target.boundingBox();
      expect(box && box.height >= 44 && box.width >= 44).toBe(true);
    }
    // El contenido no queda tapado por la barra: el último widget se puede llevar a la vista.
    const last = page.locator("[data-widget]").last();
    await last.scrollIntoViewIfNeeded();
    const box = await last.boundingBox();
    expect(box && bar && box.y + box.height <= bar.y + 1).toBe(true);
  }
  await (await navLink(page, `${home}/lists`)).click();
  await expect(page.getByTestId("module-lists")).toBeVisible();
});
