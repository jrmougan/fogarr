import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// Gastos de extremo a extremo en la web, con la sesión de la administradora y un hogar NUEVO
// por prueba y proyecto (`chromium`, escritorio; `mobile`, Pixel 7). Necesita las categorías
// de sistema (`pnpm db:seed`).

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Importe con el formato del idioma: «30,01 €» (con espacio duro) y signo menos en cualquiera de sus formas. */
const eur = (text: string) => new RegExp(`${text.replace("-", "[-−]")}\\s€`);

/** Añade un miembro sin cuenta desde los ajustes del hogar. */
async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

test("RF-GAS-01, RF-GAS-04, RF-GAS-05, RF-GAS-07, RF-GAS-11, RF-GAS-35, RF-GAS-36 (web): crear un gasto repartido, verlo en el listado y en los saldos, editarlo y eliminarlo", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Gastos ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Nico");

  await test.step("el inicio de Gastos está vacío y los saldos, en paz", async () => {
    await page.goto(`${home}/expenses`);
    await expect(page.getByTestId("expenses-empty")).toHaveText("Todavía no hay gastos");
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Saldos" }).click();
    await expect(page.getByTestId("plan-empty")).toBeVisible();
    await expect(page.getByTestId("balance-list").locator("li")).toHaveCount(2);
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Gastos", exact: true }).click();
  });

  await test.step("RF-GAS-01, RF-GAS-11, RF-GAS-18: alta con el reparto por defecto y un participante añadido; la parte de cada uno se ve en vivo", async () => {
    await page.getByTestId("expense-new").click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/new$`));
    const form = page.getByTestId("expense-form");
    const save = form.getByRole("button", { name: "Guardar gasto" });
    await expect(save).toBeDisabled();
    await form.getByLabel("Descripción").fill("Cena e2e");
    await form.getByLabel(/^Importe/).fill("30,01");

    // Por defecto solo entra quien tiene cuenta: todo para Ana. Nico (sin cuenta) se añade a mano.
    const editor = form.getByTestId("split-editor");
    const ana = editor.locator('[data-member="Ana"]');
    const nico = editor.locator('[data-member="Nico"]');
    await expect(ana.getByRole("checkbox")).toBeChecked();
    await expect(nico.getByRole("checkbox")).not.toBeChecked();
    await expect(ana.getByTestId("split-part")).toHaveText(eur("30,01"));
    await nico.getByRole("checkbox").check();
    // El céntimo sobrante va al primer miembro en orden canónico (RF-GAS-16).
    await expect(ana.getByTestId("split-part")).toHaveText(eur("15,01"));
    await expect(nico.getByTestId("split-part")).toHaveText(eur("15,00"));

    // RF-GAS-12 CA1: con importes exactos que no suman, «Faltan X» y no se puede guardar.
    await form.getByLabel("Cómo se reparte").selectOption("CUSTOM");
    await form.getByLabel("Importe de Ana").fill("10");
    await form.getByLabel("Importe de Nico").fill("15");
    await expect(form.getByTestId("split-remaining")).toHaveText(eur("Faltan 5,01"));
    await expect(save).toBeDisabled();
    await form.getByLabel("Cómo se reparte").selectOption("EQUAL");
    await expect(nico.getByTestId("split-part")).toHaveText(eur("15,00"));

    await form.getByRole("button", { name: /Comida/ }).click();
    await save.click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
  });

  await test.step("RF-GAS-07: el gasto aparece en el listado con su resumen, y el filtro de texto se aplica en el servidor y vive en la URL", async () => {
    const row = page.getByTestId("expenses-list").locator('[data-expense="Cena e2e"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText(eur("30,01"));
    await expect(row).toContainText("A partes iguales entre 2");
    await expect(page.getByTestId("expenses-summary")).toHaveText(eur("1 gasto · 30,01"));

    const search = page.getByTestId("expenses-search");
    await search.getByLabel("Buscar por descripción").fill("no existe");
    await search.getByRole("button", { name: "Buscar" }).click();
    await expect(page).toHaveURL(/[?&]q=no(\+|%20)existe/);
    await expect(page.getByTestId("expenses-empty")).toHaveText("Ningún gasto cumple esos filtros");
    await page.getByRole("button", { name: "Quitar filtros" }).click();
    await expect(row).toBeVisible();
  });

  await test.step("RF-GAS-35, RF-GAS-36: los saldos reflejan el gasto y el plan dice quién paga a quién", async () => {
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Saldos" }).click();
    const list = page.getByTestId("balance-list");
    await expect(list.locator('[data-member="Ana"]').getByTestId("balance-amount")).toHaveText(eur("15,00"));
    await expect(list.locator('[data-member="Nico"]').getByTestId("balance-amount")).toHaveText(eur("-15,00"));
    const plan = page.getByTestId("payment-plan").locator("li");
    await expect(plan).toHaveCount(1);
    await expect(plan).toContainText("Nico paga a Ana");
    await expect(plan).toContainText(eur("15,00"));
  });

  await test.step("RF-GAS-06, RF-GAS-04, RF-GAS-17: detalle y edición; al cambiar el importe sin tocar el reparto se reaplica la estrategia", async () => {
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Gastos", exact: true }).click();
    await page.getByTestId("expenses-list").locator('[data-expense="Cena e2e"]').getByRole("link").click();
    const detail = page.getByTestId("expense-detail");
    await expect(detail.getByRole("heading", { name: "Cena e2e" })).toBeVisible();
    await expect(detail.getByTestId("expense-amount")).toHaveText(eur("30,01"));
    await expect(detail.getByTestId("expense-payer")).toHaveText("Ana");
    await expect(detail.getByTestId("expense-splits").locator('[data-member="Ana"]')).toContainText(eur("15,01"));

    await detail.getByTestId("expense-edit").click();
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Descripción")).toHaveValue("Cena e2e");
    await expect(form.getByLabel(/^Importe/)).toHaveValue("30,01");
    await form.getByLabel("Descripción").fill("Cena e2e editada");
    await form.getByLabel(/^Importe/).fill("40");
    await expect(form.getByTestId("split-editor").locator('[data-member="Nico"]').getByTestId("split-part")).toHaveText(eur("20,00"));
    await form.getByLabel("¿Quién pagó?").selectOption({ label: "Nico" });
    await form.getByRole("button", { name: "Guardar", exact: true }).click();

    await expect(page.getByTestId("expense-detail").getByRole("heading", { name: "Cena e2e editada" })).toBeVisible();
    await expect(page.getByTestId("expense-amount")).toHaveText(eur("40,00"));
    await expect(page.getByTestId("expense-payer")).toHaveText("Nico");
    await expect(page.getByTestId("expense-splits").locator('[data-member="Nico"]')).toContainText(eur("20,00"));

    // Los saldos se han dado la vuelta: ahora paga Ana.
    await page.goto(`${home}/expenses/balances`);
    await expect(page.getByTestId("balance-list").locator('[data-member="Ana"]').getByTestId("balance-amount")).toHaveText(eur("-20,00"));
    await expect(page.getByTestId("payment-plan").locator("li")).toContainText("Ana paga a Nico");
  });

  await test.step("RF-GAS-56 (saldo y últimos gastos): el panel del hogar enseña el saldo y el gasto", async () => {
    await page.goto(home);
    await expect(page.locator('[data-widget="expenses.balance"]').getByTestId("widget-balance")).toHaveText(eur("-20,00"));
    await expect(page.locator('[data-widget="expenses.balance"]').getByTestId("widget-balance-sentence")).toHaveText(/^Debes 20,00\s€$/);
    await expect(page.locator('[data-widget="expenses.recent"]').getByTestId("widget-recent")).toContainText("Cena e2e editada");
  });

  await test.step("RF-GAS-05: eliminar el gasto, con confirmación; desaparece del listado y los saldos vuelven a cero", async () => {
    await page.goto(`${home}/expenses`);
    await page.getByTestId("expenses-list").locator('[data-expense="Cena e2e editada"]').getByRole("link").click();
    await page.getByTestId("expense-delete").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Cena e2e editada");
    await dialog.getByRole("button", { name: "Eliminar" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await expect(page.getByTestId("expenses-empty")).toBeVisible();
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Saldos" }).click();
    await expect(page.getByTestId("plan-empty")).toBeVisible();
    await expect(page.getByTestId("balance-list").locator('[data-member="Nico"]').getByTestId("balance-amount")).toHaveText(eur("0,00"));
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-45, RF-GAS-46, RF-GAS-47 (web): categorías y etiquetas del hogar; borrar una categoría pasa sus gastos a otra", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Categorías ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("RF-GAS-44, RF-GAS-45: crear una categoría personalizada; las de sistema no se editan", async () => {
    await page.goto(`${home}/expenses/categories`);
    await expect(page.getByTestId("categories-system").locator("li")).toHaveCount(11);
    await expect(page.getByTestId("categories-system").getByRole("button", { name: /^Editar/ })).toHaveCount(0);
    const form = page.getByTestId("category-create");
    await form.getByLabel("Nombre").fill("Regalos");
    await form.getByLabel("Emoji").fill("🎁");
    await form.getByRole("button", { name: "Gift", exact: true }).click();
    await form.getByRole("button", { name: "Crear categoría" }).click();
    await expect(page.getByTestId("categories-custom").locator('[data-category="Regalos"]')).toBeVisible();
    // El mismo nombre otra vez: el servidor lo rechaza y el texto sale del módulo.
    await form.getByLabel("Nombre").fill("regalos");
    await form.getByRole("button", { name: "Crear categoría" }).click();
    await expect(form.getByRole("alert")).toHaveText("Ya existe una categoría con ese nombre");
  });

  await test.step("RF-GAS-47: crear una etiqueta y usarla, con la categoría nueva, en un gasto", async () => {
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Etiquetas" }).click();
    const create = page.getByTestId("tag-create");
    await create.getByLabel("Nombre").fill("Cumpleaños");
    await create.getByRole("button", { name: "Crear etiqueta" }).click();
    await expect(page.getByTestId("tags-list").locator('[data-tag="Cumpleaños"]')).toBeVisible();

    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Regalo de Eva");
    await form.getByLabel(/^Importe/).fill("25,50");
    await form.getByTestId("category-picker").getByRole("button", { name: /Regalos/ }).click();
    await form.getByLabel("Cumpleaños").check();
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    const row = page.getByTestId("expenses-list").locator('[data-expense="Regalo de Eva"]');
    await expect(row).toContainText("Cumpleaños");
    await expect(row).toContainText("🎁");
  });

  await test.step("RF-GAS-46: borrar la categoría exige elegir el destino y sus gastos pasan a él", async () => {
    await page.goto(`${home}/expenses/categories`);
    await page.getByRole("button", { name: "Borrar Regalos" }).click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Borrar", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Pasar sus gastos a").selectOption({ label: "🛍️ Compras" });
    await confirm.click();
    await expect(page.getByTestId("categories-custom").locator('[data-category="Regalos"]')).toHaveCount(0);

    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Gastos", exact: true }).click();
    await expect(page.getByTestId("expenses-list").locator('[data-expense="Regalo de Eva"]')).toContainText("🛍️");
  });

  expect(problems).toEqual([]);
});
