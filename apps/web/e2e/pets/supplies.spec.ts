import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";

// Suministros de Mascotas en la web, en un hogar NUEVO y a 360 px: el pienso con su previsión, su compra con
// el gasto, la propuesta a la lista de la compra y la dieta.

test.use({ timezoneId: "Europe/Madrid" });

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Ninguna pantalla se desborda a lo ancho. */
async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("RF-MAS-91, RF-MAS-92, RF-MAS-93, RF-MAS-111 y RF-MAS-90 (web): del pienso y su compra con gasto a la lista de la compra y la dieta", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await page.setViewportSize({ width: 360, height: 740 });
  const home = await createHome(page, `Pienso ${testInfo.project.name} ${testInfo.retry}`);
  const card = page.locator('[data-testid="supply"][data-supply="Pienso A"]');

  await test.step("preparación: un perro", async () => {
    await (await navLink(page, `${home}/pets`)).click();
    await page.getByRole("link", { name: "Añadir tu primera mascota" }).click();
    const form = page.getByTestId("pet-new-page");
    await form.locator("input[required]").first().fill("Nube");
    await form.locator("select").first().selectOption("dog");
    await form.getByTestId("pet-save-now").click();
    await expect(page.getByTestId("pet-header")).toContainText("Nube");
  });
  const dog = new URL(page.url()).pathname;

  await test.step("RF-MAS-91: un saco de 12 kg y lo que se gasta al día; la previsión sale al escribir", async () => {
    await page.goto(`${home}/pets/supplies`);
    await expect(page.getByTestId("supplies-empty")).toBeVisible();
    await expectNoOverflow(page);
    await page.getByTestId("supply-new").click();
    const form = page.getByTestId("supply-form");
    await form.getByLabel("Nombre", { exact: true }).fill("Pienso A");
    await form.getByLabel("Un envase trae").fill("12");
    await form.getByLabel("Gramos al día").fill("400");
    await expect(form.getByTestId("supply-preview")).toContainText("30 días");
    await form.getByLabel("Precio habitual").fill("45,50");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(card).toContainText("12 kg · 400 g al día");
    await expect(card.getByTestId("supply-run-out")).toContainText("Apunta una compra");
    await expectNoOverflow(page);
  });

  await test.step("RF-MAS-92 y RF-MAS-111: «Comprado» llega relleno, mueve la fecha y crea el gasto", async () => {
    await card.getByTestId("supply-purchase").click();
    const form = page.getByTestId("purchase-form");
    await expect(form.getByLabel("Envases")).toHaveValue("1");
    await expect(form.getByTestId("cost-field").getByLabel(/^Importe/)).toHaveValue("45,50");
    await expect(form.getByTestId("cost-add-to-expenses")).toBeChecked();
    await expect(form.getByTestId("purchase-run-out")).toContainText("Se acabará el");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar la compra" }).click();
    await expect(page.getByTestId("pets-saved")).toBeVisible();
    await expect(card.getByTestId("supply-run-out")).toContainText("Se acaba el");
    await card.getByTestId("purchase-row").getByRole("button").click();
    await expect(card.getByTestId("cost-amount")).toContainText("45,50");
    await expectNoOverflow(page);
    await card.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/[0-9a-z]+$`));
    await expect(page.getByRole("main")).toContainText("45,50");
  });

  await test.step("RF-MAS-93 (b, c): cancelar no propone nada; confirmar añade a la lista elegida", async () => {
    await page.goto(`${home}/pets/supplies`);
    await card.getByTestId("supply-add-to-list").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Qué comprar")).toHaveValue("Pienso A");
    await expect(dialog.getByLabel("Lista", { exact: true }).locator("option:checked")).toHaveText("Compra");
    await expectNoOverflow(page);
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await page.reload();
    await expect(card).toBeVisible();
    await expect(card.getByTestId("supply-proposal")).toHaveCount(0);
    await card.getByTestId("supply-add-to-list").click();
    await dialog.getByLabel(/^Cantidad/).fill("2 sacos");
    await dialog.getByRole("button", { name: "Añadir", exact: true }).click();
    await expect(card.getByTestId("supply-added")).toContainText("Añadido a Compra");
    await expect(card.getByTestId("supply-proposal")).toHaveCount(0);
    await card.getByTestId("supply-added").getByRole("link").click();
    await expect(page.getByTestId("list-items").locator('[data-item="Pienso A"]')).toBeVisible();
  });

  await test.step("RF-MAS-90: la dieta y el enlace a su suministro desde «Cuidados»", async () => {
    await page.goto(`${dog}?tab=care`);
    await page.getByTestId("diet-change").click();
    const form = page.getByTestId("diet-form");
    await form.getByLabel("Alimento", { exact: true }).fill("Pienso A");
    await form.getByLabel("Gramos al día").fill("400");
    await form.getByLabel("Suministro con el que se da").selectOption({ label: "Pienso A" });
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("diet-current")).toContainText("400 g al día");
    await page.getByTestId("pet-supply").getByRole("link", { name: "Pienso A" }).click();
    await expect(card).toHaveAttribute("data-highlighted", "true");
    await expectNoOverflow(page);
  });

  expect(problems).toEqual([]);
});
