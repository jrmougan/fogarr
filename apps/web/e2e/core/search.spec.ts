import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// Recorrido del buscador en un hogar NUEVO por proyecto: desde la lupa → sin tildes → teclado →
// «Ver más» a la agenda ya filtrada → `Ctrl+K` → no se guarda nada de lo buscado.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-63 (buscador), RF-NUC-120 (web), RF-NUC-121 (web): buscar en el hogar con el ratón y con el teclado", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const origin = String(baseURL);
  const home = await createHome(page, `Buscador ${testInfo.project.name} ${testInfo.retry}`);
  const api = `/api/v1${home.replace("/h/", "/households/")}`;
  for (const name of ["Uno", "Dos", "Tres", "Cuatro", "Cinco", "Seis"]) {
    const created = await page.request.post(`${api}/contacts`, { headers: { origin }, data: { name: `Fontanería ${name}`, kinds: ["plumber"] } });
    expect(created.status()).toBe(201);
  }
  const list = await page.request.post(`${api}/lists/lists`, { headers: { origin }, data: { name: "Póliza y papeles", type: "TODO" } });
  expect(list.status()).toBe(201);
  const { id: listId } = (await list.json()) as { id: string };

  const button = page.getByTestId("nav-search");
  const dialog = page.getByTestId("search-dialog");
  const field = dialog.getByRole("combobox", { name: "Qué buscas" });
  const status = dialog.getByTestId("search-status");
  const results = dialog.getByTestId("search-result");

  await test.step("RF-NUC-63 (web): la lupa abre el buscador con el foco en el campo; Escape lo devuelve", async () => {
    await button.click();
    await expect(dialog).toBeVisible();
    await expect(field).toBeFocused();
    await expect(status).toHaveText("Escribe al menos 2 caracteres");
    if (testInfo.project.name === "mobile") {
      // A pantalla completa.
      const box = await dialog.boundingBox();
      const viewport = page.viewportSize();
      expect(box && viewport && Math.abs(box.width - viewport.width) <= 1 && Math.abs(box.height - viewport.height) <= 1).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  });

  await test.step("RF-NUC-120 (web): sin tildes encuentra «Póliza» y Enter lo abre", async () => {
    await button.click();
    await field.fill("poliza");
    await expect(results).toHaveCount(1);
    await expect(results.first()).toContainText("Póliza y papeles");
    await expect(status).toHaveText("1 resultado");
    await field.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${home}/lists/${listId}$`));
    await expect(dialog).toBeHidden();
  });

  await test.step("RF-NUC-120 (web): cinco por grupo, se recorren con las flechas y «Ver más» abre la agenda filtrada", async () => {
    await page.keyboard.press("Control+k");
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("");
    await field.fill("fontaneria");
    const group = dialog.locator('[data-testid="search-group"][data-group="core.contacts"]');
    await expect(group.getByTestId("search-result")).toHaveCount(5);
    await expect(status).toHaveText("5 resultados");
    await expect(group.getByRole("option", { selected: true })).toContainText("Fontanería Cinco");
    await field.press("ArrowUp");
    await expect(group.getByRole("option", { selected: true })).toHaveText("Ver más en Contactos");
    await field.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${home}/contacts\\?q=fontaneria$`));
    await expect(page.getByTestId("contacts-search")).toHaveValue("fontaneria");
    await expect(page.getByTestId("contact-item")).toHaveCount(6);
  });

  await test.step("RF-NUC-120 (web): la agenda escribe su búsqueda en la URL y resiste una recarga", async () => {
    await page.getByTestId("contacts-search").fill("tres");
    await expect(page).toHaveURL(/\?q=tres$/);
    await page.reload();
    await expect(page.getByTestId("contacts-search")).toHaveValue("tres");
    await expect(page.getByTestId("contact-item")).toHaveCount(1);
    await page.getByTestId("contacts-search").fill("");
    await expect(page).toHaveURL(new RegExp(`${home}/contacts$`));
  });

  await test.step("RF-NUC-121 (web): sin resultados lo dice, y lo buscado no queda en ninguna parte", async () => {
    await button.click();
    await field.fill("zzzzzz");
    await expect(status).toHaveText("Sin resultados");
    expect(page.url()).not.toContain("zzzzzz");
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("zzzzzz");
    await dialog.getByRole("button", { name: "Cerrar" }).click();
    await expect(dialog).toBeHidden();
  });

  expect(problems).toEqual([]);
});
