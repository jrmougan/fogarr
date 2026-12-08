import { expect, test } from "@playwright/test";

// La web compilada servida por el servidor real: portada, navegación generada desde el
// registro, respaldo de SPA al recargar una ruta profunda y política de seguridad.

test("la portada muestra el estado del servidor leído de la API", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));

  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain("script-src 'self'");
  expect(response?.headers()["cache-control"]).toBe("no-cache");
  await expect(page.getByTestId("instance-name")).toHaveText("Casa de pruebas");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Servidor de fogarr");
  // Ni un error de consola: en particular, ninguna infracción de la CSP.
  expect(problems).toEqual([]);
});

test("el hogar de muestra tiene la navegación de todos los módulos y cada uno su pantalla", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Abrir el hogar de muestra" }).click();
  await expect(page).toHaveURL(/\/h\/preview$/);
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
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Servidor de fogarr");
    await page.getByRole("link", { name: "Abrir el hogar de muestra" }).click();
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

  const api = await request.get("/api/no-existe");
  expect(api.status()).toBe(404);
  expect(api.headers()["content-type"]).toContain("application/json");
  const asset = await request.get("/assets/no-existe.js");
  expect(asset.status()).toBe(404);
});

test("los estáticos con hash se sirven con caché inmutable y precomprimidos", async ({ page, request }) => {
  await page.goto("/");
  const script = await page.locator('script[type="module"][src^="/assets/"]').getAttribute("src");
  expect(script).toBeTruthy();
  const response = await request.get(script ?? "", { headers: { "accept-encoding": "br" } });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(response.headers()["content-encoding"]).toBe("br");
});
