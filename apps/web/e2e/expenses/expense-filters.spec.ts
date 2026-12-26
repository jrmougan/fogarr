import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";
import { openFilters } from "./filters";

// Los filtros del inicio de Gastos no tapan los gastos. La anchura la fija la prueba, así que
// vale igual en los dos proyectos. Necesita las categorías de sistema (`pnpm db:seed`).

const PHONE = { width: 390, height: 844 };

async function expectNoSidewaysScroll(page: Page, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

/** El primer gasto, entero y sin bajar: por debajo del borde de arriba y por encima de la barra fija. */
async function expectFirstExpenseInView(page: Page): Promise<void> {
  const first = page.getByTestId("expenses-list").locator("li[data-expense]").first();
  await expect(first).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const row = await first.boundingBox();
  const bar = await page.getByTestId("nav-bottom").boundingBox();
  if (!row || !bar) throw new Error("falta el gasto o la barra inferior");
  expect(row.y).toBeGreaterThanOrEqual(0);
  expect(row.y + row.height).toBeLessThanOrEqual(bar.y);
}

test("RF-GAS-07 (CA5): en el móvil los filtros empiezan plegados, el primer gasto se ve sin bajar y cada filtro se quita con un toque", async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  const home = await createHome(page, `Filtros ${testInfo.project.name} ${testInfo.retry}`);
  const toggle = page.getByTestId("filters-toggle");
  const category = page.getByLabel("Categoría", { exact: true });
  const chips = page.getByTestId("filters-active");
  const expenses = page.getByTestId("expenses-list").locator("li[data-expense]");

  await test.step("un gasto de Comida", async () => {
    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Compra de la semana");
    await form.getByLabel(/^Importe/).fill("20");
    await form.getByRole("button", { name: /Comida/ }).click();
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
  });

  await test.step("sin filtros: ningún campo de filtro a la vista y el gasto, entero", async () => {
    await page.goto(`${home}/expenses`);
    await expect(toggle).toHaveAccessibleName("Filtros");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("expenses-home").locator("select:visible")).toHaveCount(0);
    await expect(chips).toHaveCount(0);
    await expectFirstExpenseInView(page);
    await expectNoSidewaysScroll(page, PHONE.width);
  });

  await test.step("se despliega y se pliega con el teclado, y los campos siguen al botón", async () => {
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(category).toBeVisible();
    await expect(page.getByTestId("filter-receipt")).toBeVisible();
    await expectNoSidewaysScroll(page, PHONE.width);
    await page.keyboard.press("Tab");
    await expect(category).toBeFocused();
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(category).toBeHidden();
  });

  await test.step("con filtros en la URL también empieza plegado, se ven y el gasto sigue entero", async () => {
    await openFilters(page);
    const food = await category.locator("option", { hasText: /Comida$/ }).getAttribute("value");
    await category.selectOption(food);
    await expect(page).toHaveURL(new RegExp(`category=${food}`));
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAccessibleName(/^Filtros\s+1 activo$/);
    await expect(chips.getByRole("button", { name: "Quitar filtro Categoría: Comida" })).toBeVisible();
    await expectFirstExpenseInView(page);
    await expectNoSidewaysScroll(page, PHONE.width);
    await page.setViewportSize({ width: 360, height: 844 });
    await expectNoSidewaysScroll(page, 360);
    await page.setViewportSize(PHONE);
  });

  await test.step("un toque quita solo ese filtro, y el foco no se pierde", async () => {
    await openFilters(page);
    await page.getByTestId("filter-receipt").check();
    await expect(page.getByTestId("expenses-empty")).toHaveText("Ningún gasto cumple esos filtros");
    await expect(toggle).toHaveAccessibleName(/^Filtros\s+2 activos$/);
    await toggle.click();
    await chips.getByRole("button", { name: "Quitar filtro Con ticket" }).click();
    await expect(page).not.toHaveURL(/receipt=/);
    await expect(page).toHaveURL(/category=/);
    await expect(toggle).toBeFocused();
    await expect(expenses).toHaveCount(1);
    await chips.getByRole("button", { name: "Quitar filtros", exact: true }).click();
    await expect(page).not.toHaveURL(/category=/);
    await expect(chips).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(expenses).toHaveCount(1);
  });

  await test.step("desde 1024 px, categoría, pagador y periodo siempre a la vista; «Más filtros» despliega el resto", async () => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(toggle).toHaveAccessibleName("Más filtros");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    for (const label of ["Categoría", "Pagado por", "Periodo"]) await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Desde", { exact: true })).toBeHidden();
    await expect(page.getByTestId("filter-receipt")).toBeHidden();
    await openFilters(page);
    await expect(page.getByLabel("Desde", { exact: true })).toBeVisible();
    await expectNoSidewaysScroll(page, 1024);
  });
});
