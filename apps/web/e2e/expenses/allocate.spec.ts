import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";
import { openFilters } from "./filters";

// «Imputar a» (RF-NUC-174): un gasto ya creado se asocia a un elemento o a una vivienda de Mantenimiento,
// se ve en su ficha y con el filtro, se quita sin borrar el gasto y desaparece al borrarlo. Hogar NUEVO por proyecto. Necesita
// `pnpm db:seed`.

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-174 (web): imputar un gasto a un elemento, verlo en su ficha y quitarlo sin borrar el gasto; imputarlo a la vivienda y que desaparezca al borrarlo", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const headers = { origin: baseURL as string };
  const home = await createHome(page, `Imputar ${testInfo.project.name} ${testInfo.retry}`);
  const api = `/api/v1/households/${home.slice("/h/".length)}`;

  await test.step("preparación: un elemento", async () => {
    await page.goto(`${home}/maintenance/assets/new`);
    const form = page.getByTestId("asset-form");
    await form.getByLabel("Nombre", { exact: true }).fill("Nevera");
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    // Con tareas sugeridas para su categoría, un diálogo las propone antes de abrir la ficha.
    const suggestions = page.getByRole("dialog");
    const detail = page.getByTestId("asset-tab-summary");
    await expect(suggestions.or(detail).first()).toBeVisible();
  });

  const found = await page.request.get(`${api}/maintenance/assets`);
  expect(found.status()).toBe(200);
  const assetId = ((await found.json()) as { items: Array<{ id: string }> }).items[0]?.id;
  const assetPath = `${home}/maintenance/assets/${assetId}`;
  const ids: Record<string, string> = {};
  for (const [description, amountCents] of [["Goma de la puerta", 3450], ["Pan", 150]] as const) {
    const created = await page.request.post(`${api}/expenses/expenses`, { headers, data: { description, amountCents } });
    expect(created.status()).toBe(201);
    ids[description] = ((await created.json()) as { id: string }).id;
  }
  const expensePath = `${home}/expenses/${ids["Goma de la puerta"]}`;

  await test.step("se imputa desde el detalle del gasto, buscando el elemento", async () => {
    await page.goto(expensePath);
    await page.getByTestId("expense-allocate").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Buscar").fill("never");
    await dialog.getByTestId("allocation-target").filter({ hasText: "Nevera" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("expense-allocation").getByRole("link", { name: "Nevera" })).toHaveAttribute("href", assetPath);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  await test.step("la ficha del elemento lo enseña y enlaza de vuelta", async () => {
    await page.getByTestId("expense-allocation").getByRole("link", { name: "Nevera" }).click();
    await expect(page).toHaveURL(new RegExp(`${assetPath}$`));
    await expect(page.getByTestId("allocated-total")).toContainText("34,50");
    await expect(page.getByTestId("allocated-cost")).toContainText("Goma de la puerta");
    await expect(page.getByTestId("asset-total")).toContainText("34,50");
  });

  await test.step("el filtro «Vinculado a» de Gastos lo incluye y deja fuera los demás", async () => {
    await page.goto(`${home}/expenses`);
    const list = page.getByTestId("expenses-list");
    await expect(list.locator("[data-expense]")).toHaveCount(2);
    await openFilters(page);
    await page.getByLabel("Vinculado a", { exact: true }).selectOption({ label: "Mantenimiento" });
    await expect(list.locator("[data-expense]")).toHaveCount(1);
    await expect(list.locator('[data-expense="Goma de la puerta"]')).toBeVisible();
  });

  await test.step("se quita con confirmación: el gasto sigue y la ficha deja de contarlo", async () => {
    await page.goto(expensePath);
    await page.getByTestId("expense-allocation-remove").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("El gasto no se borra");
    await dialog.getByRole("button", { name: "Quitar", exact: true }).click();
    await expect(page.getByTestId("expense-allocate")).toBeVisible();
    await expect(page.getByTestId("expense-allocation")).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("expense-amount")).toContainText("34,50");
    await page.goto(assetPath);
    await expect(page.getByTestId("asset-page").getByRole("heading", { name: "Nevera" })).toBeVisible();
    await expect(page.getByTestId("asset-total")).toHaveCount(0);
    await expect(page.getByTestId("allocated-costs")).toHaveCount(0);
  });

  await test.step("se imputa a la vivienda y su ficha lo enseña", async () => {
    await page.goto(expensePath);
    await page.getByTestId("expense-allocate").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Mantenimiento · Vivienda" })).toBeVisible();
    await dialog.locator("section", { hasText: "Mantenimiento · Vivienda" }).last().getByTestId("allocation-target").first().click();
    await expect(dialog).toBeHidden();
    await page.getByTestId("expense-allocation").getByRole("link").click();
    await expect(page.getByTestId("property-page").getByTestId("allocated-total")).toContainText("34,50");
  });

  await test.step("al borrar el gasto se avisa y desaparece de la ficha", async () => {
    const propertyPath = new URL(page.url()).pathname;
    await page.goto(expensePath);
    await page.getByTestId("expense-delete").click();
    await expect(page.getByTestId("expense-allocation-delete-note")).toContainText("Está imputado a");
    await page.getByRole("dialog").getByRole("button", { name: "Eliminar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await page.goto(propertyPath);
    await expect(page.getByTestId("property-page").getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.getByTestId("allocated-costs")).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});
