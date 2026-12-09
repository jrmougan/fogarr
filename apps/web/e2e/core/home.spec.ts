import { expect, test } from "@playwright/test";
import { ADMIN, SIGNED_OUT } from "../support/account";

// La web compilada servida por el servidor real, con la sesión del administrador que deja
// `auth.setup.ts`: portada, navegación generada desde el registro, respaldo de SPA al
// recargar una ruta profunda y política de seguridad.

test("con sesión, la portada lleva al hogar sin un solo error de consola", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));

  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain("script-src 'self'");
  expect(response?.headers()["cache-control"]).toBe("no-cache");
  await expect(page).toHaveURL(/\/h\/[0-9a-z]+$/);
  await expect(page.getByTestId("household-name")).toHaveText(ADMIN.household);
  await expect(page.getByTestId("dashboard")).toBeVisible();
  // Ni un error de consola: en particular, ninguna infracción de la CSP.
  expect(problems).toEqual([]);
});

test("el hogar de muestra tiene la navegación de todos los módulos y cada uno su pantalla", async ({ page }) => {
  await page.goto("/h/preview");
  await expect(page.getByTestId("dashboard")).toBeVisible();
  await expect(page.locator("[data-widget]").first()).toBeVisible();

  const nav = page.getByRole("navigation");
  for (const module of ["expenses", "lists", "pets", "vehicles", "maintenance"]) {
    await expect(nav.locator(`a[href="/h/preview/${module}"]`)).toBeVisible();
  }
  await nav.locator('a[href="/h/preview/expenses"]').click();
  await expect(page).toHaveURL(/\/h\/preview\/expenses$/);
  await expect(page.getByTestId("module-expenses")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Gastos");
});

test.describe("con el navegador en un idioma que aún no está traducido por completo", () => {
  test.use({ locale: "en-US" });

  test("la web no mezcla idiomas: se muestra entera en español", async ({ page }) => {
    await page.goto("/h/preview");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.getByRole("button", { name: "Cerrar sesión" })).toBeVisible();
    await page.getByRole("navigation").locator('a[href="/h/preview/expenses"]').click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Gastos");
    await expect(page.getByRole("heading", { level: 1 })).not.toContainText(/Expenses|under construction/);
  });
});

test("una ruta profunda se puede abrir directamente y recargar (respaldo de SPA)", async ({ page }) => {
  const response = await page.goto("/h/preview/pets");
  expect(response?.status()).toBe(200);
  await expect(page.getByTestId("module-pets")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("module-pets")).toBeVisible();
});

test("una ruta que no existe muestra la página 404 de la web y la API responde JSON", async ({ page, request }) => {
  await page.goto("/h/preview/no-existe");
  await expect(page.getByTestId("not-found")).toBeVisible();
  // Un hogar que no existe (o ajeno) tampoco: la web no distingue los casos.
  await page.goto("/h/no-existe");
  await expect(page.getByTestId("not-found")).toBeVisible();

  const api = await request.get("/api/no-existe");
  expect(api.status()).toBe(404);
  expect(api.headers()["content-type"]).toContain("application/json");
  const asset = await request.get("/assets/no-existe.js");
  expect(asset.status()).toBe(404);
});

test("los estáticos con hash se sirven con caché inmutable y precomprimidos", async ({ page, request }) => {
  await page.goto("/login");
  const script = await page.locator('script[type="module"][src^="/assets/"]').getAttribute("src");
  expect(script).toBeTruthy();
  const response = await request.get(script ?? "", { headers: { "accept-encoding": "br" } });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(response.headers()["content-encoding"]).toBe("br");
});

test.describe("sin sesión", () => {
  test.use({ storageState: SIGNED_OUT });

  test("la zona privada, incluido el hogar de muestra, lleva a /login y recuerda el destino", async ({ page }) => {
    await page.goto("/h/preview/pets");
    await expect(page).toHaveURL(/\/login\?redirect=%2Fh%2Fpreview%2Fpets$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Iniciar sesión");
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("RF-NUC-02 (d): con la instalación completada, /setup muestra «no encontrado»", async ({ page }) => {
    await page.goto("/setup");
    await expect(page.getByTestId("not-found")).toBeVisible();
  });

  test("la API con datos responde 401 sin cookie", async ({ request }) => {
    expect((await request.get("/api/v1/me")).status()).toBe(401);
  });
});
