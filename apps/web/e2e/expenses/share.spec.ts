import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// Pasar un gasto personal a un hogar compartido (RF-GAS-08): se elige quién pagó y el reparto, el gasto
// desaparece del personal y aparece en el compartido; repetirlo dice dónde está. Hogar NUEVO por
// proyecto; los nombres del hogar personal, que es común a todas las pruebas, llevan una marca única.
// Necesita `pnpm db:seed`.

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

const eur = (text: string) => new RegExp(`${text.replace("-", "[-−]")}\\s€`);

test("RF-GAS-08 (web): un gasto personal pasa a un hogar compartido con su reparto, avisa de las etiquetas que no pasan y repetirlo dice dónde está", async ({ page, context, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const headers = { origin: baseURL as string };
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const homeName = `Compartir ${unique}`;
  const home = await createHome(page, homeName);

  const listed = await page.request.get("/api/v1/households");
  const personalId = ((await listed.json()) as { items: Array<{ id: string; type: string }> }).items.find((item) => item.type === "PERSONAL")?.id;
  expect(personalId).toBeTruthy();
  const personal = `/h/${personalId}`;
  const description = `Cena ${unique}`;

  await test.step("preparación: Nico en el hogar y un gasto personal de 30,00 € con una etiqueta", async () => {
    const member = await page.request.post(`/api/v1/households/${home.slice("/h/".length)}/members`, { headers, data: { displayName: "Nico" } });
    expect(member.ok()).toBe(true);
    const tag = await page.request.post(`/api/v1/households/${personalId}/expenses/tags`, { headers, data: { name: `Mía ${unique}` } });
    expect(tag.ok()).toBe(true);
    const { id: tagId } = (await tag.json()) as { id: string };
    const created = await page.request.post(`/api/v1/households/${personalId}/expenses/expenses`, { headers, data: { description, amountCents: 3000, tagIds: [tagId] } });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await page.goto(`${personal}/expenses/${id}`);
    await expect(page.getByTestId("expense-detail")).toBeVisible();
  });

  // Otra pestaña con el mismo gasto abierto antes de pasarlo.
  const other = await context.newPage();
  watch(other, problems);
  await other.goto(new URL(page.url()).pathname);
  await expect(other.getByTestId("expense-share")).toBeVisible();

  await test.step("RF-GAS-08 CA2: se elige el hogar y el reparto, con la parte de cada uno a la vista", async () => {
    await page.getByTestId("expense-share").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("no se puede deshacer");
    // Con un solo destino posible ya viene elegido; con más, hay que elegirlo.
    await dialog.getByLabel("Hogar", { exact: true }).selectOption({ label: homeName });
    await expect(dialog.getByTestId("share-visible")).toContainText("las notas y el ticket");
    await expect(dialog.getByLabel("¿Quién pagó?").locator("option:checked")).toHaveText(/\(Tú\)/);
    await dialog.getByTestId("split-editor").locator('[data-member="Nico"]').getByRole("checkbox").check();
    await expect(dialog.getByTestId("split-editor").locator('[data-member="Nico"]').getByTestId("split-part")).toHaveText(eur("15,00"));
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await dialog.getByRole("button", { name: "Pasar el gasto" }).click();
  });

  await test.step("RF-GAS-08 CA3: dice qué etiqueta no ha pasado y abre el gasto en el hogar nuevo, con sus saldos", async () => {
    await expect(page.getByTestId("expense-shared")).toContainText(`El gasto ya está en «${homeName}»`);
    await expect(page.getByTestId("share-discarded-tags")).toContainText(`Mía ${unique}`);
    await page.getByTestId("expense-shared-open").click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/[0-9a-z]+$`));
    await expect(page.getByTestId("expense-detail").getByRole("heading", { level: 1 })).toHaveText(description);
    await expect(page.getByTestId("expense-splits").locator('[data-member="Nico"]')).toContainText(eur("15,00"));
    await expect(page.getByTestId("expense-share")).toHaveCount(0);
  });
  const sharedPath = new URL(page.url()).pathname;

  await test.step("RF-GAS-08 CA4: repetirlo desde la otra pestaña no lo duplica: enlaza al que ya hay", async () => {
    await other.getByTestId("expense-share").click();
    const dialog = other.getByRole("dialog");
    await dialog.getByLabel("Hogar", { exact: true }).selectOption({ label: homeName });
    await dialog.getByRole("button", { name: "Pasar el gasto" }).click();
    await expect(other.getByTestId("expense-shared")).toContainText("ya se había pasado");
    await expect(other.getByTestId("expense-shared-open")).toHaveAttribute("href", sharedPath);
  });

  await test.step("ya no está en el hogar personal, y en el compartido está una sola vez", async () => {
    await page.goto(`${home}/expenses`);
    await expect(page.getByTestId("expenses-list").locator("[data-expense]")).toHaveCount(1);
    await page.goto(`${personal}/expenses?q=${encodeURIComponent(description)}`);
    await expect(page.getByTestId("expenses-empty")).toBeVisible();
  });

  await other.close();
  expect(problems).toEqual([]);
});
