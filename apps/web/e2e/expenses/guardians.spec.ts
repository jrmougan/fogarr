import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// Tutores (RF-GAS-19): la parte de Nico, sin cuenta, la paga Ana. Lo que ya debía pasa a ella en los
// saldos, los gastos nuevos se le cargan y el menor deja de salir como deudor. Hogar NUEVO por proyecto.
// Necesita `pnpm db:seed`.

const eur = (text: string) => new RegExp(`${text.replace("-", "[-−]")}\\s€`);
const balance = (page: Page, name: string) => page.getByTestId("balance-list").locator(`[data-member="${name}"]`);

test("RF-GAS-19, RF-GAS-18 CA4 (web): elegir tutores, ver quién paga la parte del menor en el formulario, el detalle y los saldos", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const headers = { origin: baseURL as string };
  const home = await createHome(page, `Tutores ${testInfo.project.name} ${testInfo.retry}`);
  const api = `/api/v1/households/${home.slice("/h/".length)}`;
  const ids: Record<string, string> = {};

  await test.step("preparación: Nico y Abuela, sin cuenta, y 10,00 € que Abuela pagó por Nico", async () => {
    for (const displayName of ["Nico", "Abuela"]) {
      const created = await page.request.post(`${api}/members`, { headers, data: { displayName } });
      expect(created.ok()).toBe(true);
      ids[displayName] = ((await created.json()) as { id: string }).id;
    }
    const expense = await page.request.post(`${api}/expenses/expenses`, {
      headers,
      data: { description: "Cuento", amountCents: 1000, paidByMemberId: ids["Abuela"], split: { strategy: "EXCLUSIVE", participants: [{ memberId: ids["Nico"] }] } },
    });
    expect(expense.status()).toBe(201);
    await page.goto(`${home}/expenses/balances`);
    await expect(balance(page, "Nico").getByTestId("balance-amount")).toHaveText(eur("-10,00"));
  });

  await test.step("RF-GAS-19: en los ajustes se elige a Ana como tutora de Nico", async () => {
    await page.goto(`${home}/expenses/settings`);
    const row = page.getByTestId("member-guardians").locator('[data-member="Nico"]');
    await expect(row.getByTestId("guardians-none")).toBeVisible();
    // Abuela no tiene cuenta: no se ofrece.
    await expect(row.getByRole("checkbox")).toHaveCount(1);
    await row.getByRole("checkbox", { name: /Ana/ }).check();
    await row.getByRole("button", { name: "Guardar tutores de Nico" }).click();
    await expect(row.getByText("Tutores guardados")).toBeVisible();
    await page.reload();
    await expect(row.getByRole("checkbox", { name: /Ana/ })).toBeChecked();
  });

  await test.step("RF-GAS-19 CA2: lo que Nico ya debía lo debe Ana, y se dice por qué", async () => {
    await page.goto(`${home}/expenses/balances`);
    await expect(balance(page, "Nico").getByTestId("balance-state")).toContainText("A cargo de Ana");
    await expect(balance(page, "Nico").getByTestId("balance-amount")).toHaveText(eur("0,00"));
    await expect(balance(page, "Ana").getByTestId("balance-amount")).toHaveText(eur("-10,00"));
    await expect(balance(page, "Ana").getByTestId("balance-carried")).toContainText(eur("10,00"));
    await expect(page.getByTestId("payment-plan")).toContainText("Ana paga a Abuela");
  });

  await test.step("RF-GAS-19 CA1, RF-GAS-18 CA4: en un gasto nuevo se ve quién pagará su parte y no sale el aviso de «sin cuenta»", async () => {
    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Merienda");
    await form.getByLabel(/^Importe/).fill("6");
    await form.getByLabel("¿Quién pagó?").selectOption({ label: "Abuela" });
    await form.getByLabel("Cómo se reparte").selectOption({ label: "Favor para alguien" });
    const nico = form.getByTestId("split-editor").locator('[data-member="Nico"]');
    await nico.getByRole("radio").check();
    await expect(nico.getByTestId("guardian-charges")).toHaveText(/La paga Ana \(6,00\s€\)/);
    await expect(form.getByTestId("split-accountless-hint")).toHaveCount(0);
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
  });

  await test.step("RF-GAS-19 CA3: el detalle del nuevo dice quién paga la parte; el del anterior no cambia", async () => {
    await page.getByTestId("expenses-list").locator('[data-expense="Merienda"]').getByRole("link").click();
    await expect(page.getByTestId("expense-splits").locator('[data-member="Nico"]')).toHaveText(/La paga Ana \(6,00\s€\)/);
    await page.goto(`${home}/expenses`);
    await page.getByTestId("expenses-list").locator('[data-expense="Cuento"]').getByRole("link").click();
    await expect(page.getByTestId("expense-splits").locator('[data-member="Nico"]')).toBeVisible();
    await expect(page.getByTestId("guardian-charges")).toHaveCount(0);
  });

  await test.step("los saldos suman lo de antes y lo de ahora", async () => {
    await page.goto(`${home}/expenses/balances`);
    await expect(balance(page, "Ana").getByTestId("balance-amount")).toHaveText(eur("-16,00"));
    await expect(balance(page, "Ana").getByTestId("balance-assumed")).toContainText(eur("6,00"));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  expect(problems).toEqual([]);
});
