import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";

// Mantenimiento en la web, en un hogar NUEVO por proyecto: una caldera con su tarea sugerida →
// completarla con coste → el gasto enlazado y la próxima fecha; y una tarea del hogar por turnos
// entre Ana y Bea (sin cuenta) que se marca.

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

/** Ninguna pantalla se desborda a lo ancho. */
async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("RF-MAN-05, RF-MAN-20, RF-MAN-24, RF-MAN-41 y RF-MAN-61 (web): de la caldera a su gasto, y la basura por turnos", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Mantenimiento ${testInfo.project.name} ${testInfo.retry}`);
  const service = "Revisión de caldera";

  await test.step("RF-MAN-49 (b) (web): el inicio vacío propone los primeros pasos, sin selector de vivienda", async () => {
    await (await navLink(page, `${home}/maintenance`)).click();
    await expect(page.getByTestId("maintenance-steps")).toBeVisible();
    await expect(page.getByTestId("maintenance-property")).toHaveCount(0);
    await expectNoOverflow(page);
    await page.getByRole("link", { name: "Añade tu primer elemento" }).click();
  });

  await test.step("RF-MAN-05, RF-MAN-13 (b): alta rápida con categoría sugerida y garantía legal propuesta", async () => {
    const form = page.getByTestId("asset-form");
    await form.getByLabel("Nombre", { exact: true }).fill("Caldera");
    await expect(form.getByLabel("Categoría")).toHaveValue("boiler");
    await form.getByTestId("asset-more").click();
    await form.getByLabel("Fecha de compra").fill("2026-03-10");
    await expect(form.getByLabel("Fin de la garantía")).toHaveValue("2029-03-10");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
  });

  await test.step("RF-MAN-24: acepta la revisión anual con su primera fecha propuesta", async () => {
    const dialog = page.getByRole("dialog");
    const suggestion = dialog.getByLabel(new RegExp(`^${service}`)).first();
    await expect(suggestion).not.toBeChecked();
    await suggestion.check();
    await expect(dialog.getByLabel(`Primera fecha de «${service}»`)).toHaveValue(/^\d{4}-09-01$/);
    await dialog.getByRole("button", { name: "Programar 1 tarea" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/maintenance/assets/[0-9a-z]+$`));
    await expect(page.getByTestId("warranty-badge").first()).toContainText("En garantía hasta");
    await expectNoOverflow(page);
  });

  let next = "";
  await test.step("RF-MAN-20, RF-MAN-41: completarla con coste enseña la próxima fecha", async () => {
    await page.getByTestId("asset-tab-tasks").click();
    await page.getByTestId("task-item").getByRole("link", { name: service }).click();
    // La segunda de las próximas fechas es la que tocará al hacer ésta.
    next = (await page.getByTestId("task-upcoming").locator("time").nth(1).getAttribute("datetime")) ?? "";
    expect(next).toMatch(/^\d{4}-09-01$/);
    await page.getByTestId("task-complete").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("complete-steps").getByRole("checkbox").first().check();
    await dialog.getByTestId("maintenance-cost-toggle").check();
    await dialog.getByLabel(/^Importe/).fill("85,50");
    await dialog.getByTestId("cost-add-to-expenses").check();
    await dialog.getByRole("button", { name: "Marcar como hecha" }).click();
    await expect(page.getByTestId("task-status")).toContainText(`«${service}», hecha. La próxima, el`);
    await expect(page.locator(`header time[datetime="${next}"]`)).toBeVisible();
  });

  await test.step("RF-MAN-41 (a), RF-NUC-125: la ficha del trabajo enlaza con su gasto", async () => {
    await page.getByTestId("task-add-details").click();
    await expect(page.getByTestId("intervention-form")).toBeVisible();
    await page.getByRole("button", { name: "Cancelar" }).click();
    await expect(page.getByTestId("cost-amount")).toContainText("85,50");
    await page.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/[0-9a-z]+$`));
    await expect(page.getByRole("main")).toContainText("85,50");
  });

  await test.step("RF-MAN-40 (web): el historial suma lo gastado", async () => {
    await page.goto(`${home}/maintenance/history`);
    await expect(page.getByTestId("history-total")).toContainText("85,50");
    await expect(page.getByTestId("intervention-item")).toHaveCount(1);
    await expectNoOverflow(page);
  });

  await test.step("RF-MAN-61, RF-MAN-62 (a): una tarea del hogar por turnos, desde una idea", async () => {
    await addManagedMember(page, home, "Bea");
    await page.goto(`${home}/maintenance/chores/new`);
    await page.getByTestId("chore-presets").getByRole("button", { name: "Sacar la basura" }).click();
    await expect(page.getByLabel("Título")).toHaveValue("Sacar la basura");
    await expect(page.getByLabel("Repetición")).toHaveValue("DAY");
    await page.getByLabel("Quién lo hace").selectOption("rotation");
    const turns = page.getByTestId("reminder-rotation");
    await turns.getByLabel("Añadir al turno").selectOption({ label: "Ana" });
    await turns.getByLabel("Añadir al turno").selectOption({ label: "Bea (sin cuenta: no recibirá avisos)" });
    await page.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("chores-page").locator('[data-chore="Sacar la basura"]')).toContainText("Le toca a Ana · después, Bea");
  });

  await test.step("RF-MAN-62 (b), RF-MAN-63 (c): marcarla pasa el turno a Bea y dice quién la hizo", async () => {
    const chore = page.getByTestId("chores-page").locator('[data-chore="Sacar la basura"]');
    await chore.getByRole("button", { name: "Hecho: Sacar la basura" }).click();
    await expect(page.getByTestId("reminder-status")).toContainText("«Sacar la basura» hecho. El siguiente:");
    await expect(chore).toContainText("Le toca a Bea · después, Ana");
    await expect(chore).toContainText("Última vez: Ana");
    await expectNoOverflow(page);
  });

  expect(problems).toEqual([]);
});
