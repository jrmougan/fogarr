import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";

// Recorrido de la agenda del hogar en un hogar NUEVO por proyecto: crear un recordatorio desde
// la agenda → verlo en «Hoy» → completarlo desde la agenda → vista Mes con su punto → «Solo lo
// mío» en la URL.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** «Hoy» en la zona del navegador, que es la que toma el hogar al crearse. */
async function today(page: Page): Promise<string> {
  return page.evaluate(() => new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
}

const entry = (page: Page, title: string): Locator => page.locator(`[data-testid="calendar-entry"][data-title="${title}"]`);

test("RF-NUC-100 (web), RF-NUC-101 (web), RF-NUC-102 (web), RF-NUC-103 (web): agenda, vista Mes, filtros y acciones", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const origin = String(baseURL);
  const home = await createHome(page, `Agenda ${testInfo.project.name} ${testInfo.retry}`);
  const householdId = home.split("/").at(-1) ?? "";
  const done = "Revisar la caldera";
  const kept = "Pagar el seguro";
  const day = await today(page);

  await test.step("RF-NUC-100 (web): desde la navegación, la agenda vacía ofrece «Nuevo recordatorio»", async () => {
    await (await navLink(page, `${home}/calendar`)).click();
    await expect(page).toHaveURL(new RegExp(`${home}/calendar$`));
    await expect(page.getByTestId("calendar-empty")).toContainText("No hay nada en la agenda");
    await page.getByTestId("calendar-new-reminder").click();
    await page.getByLabel("Título").fill(done);
    await page.getByRole("button", { name: "Crear recordatorio" }).click();
    await expect(page.getByTestId("reminders")).toBeVisible();
    // El segundo, por la API (como haría un script): de hoy y sin asignar.
    const created = await page.request.post(`/api/v1/households/${householdId}/reminders`, { headers: { origin }, data: { title: kept, dueDate: day } });
    expect(created.status()).toBe(201);
    await page.goto(`${home}/calendar`);
    const todaySection = page.getByTestId("calendar-section-today");
    await expect(todaySection.getByText(done)).toBeVisible();
    await expect(todaySection.getByText(kept)).toBeVisible();
    await expect(entry(page, done)).toContainText("Recordatorios");
  });

  await test.step("RF-NUC-103 (web): completarlo desde la agenda lo quita", async () => {
    await entry(page, done).getByRole("button", { name: `Hecho: ${done}` }).click();
    await expect(page.getByTestId("reminder-status")).toHaveText(`«${done}» hecho`);
    await expect(entry(page, done)).toHaveCount(0);
    await expect(entry(page, kept)).toHaveCount(1);
  });

  await test.step("RF-NUC-101 (web): la vista Mes marca el día y lo lista debajo", async () => {
    await page.getByTestId("calendar-view-month").click();
    await expect(page).toHaveURL(/view=month/);
    const cell = page.locator(`[data-testid="calendar-day"][data-date="${day}"]`);
    await expect(cell).toHaveAttribute("data-count", "1");
    await expect(cell.getByTestId("calendar-day-dots")).toBeVisible();
    await cell.click();
    await expect(page).toHaveURL(new RegExp(`day=${day}`));
    await expect(page.getByTestId("calendar-day-list").getByText(kept)).toBeVisible();
    await page.getByTestId("calendar-view-agenda").click();
    await expect(page).not.toHaveURL(/view=month/);
  });

  await test.step("RF-NUC-102 (web): «Solo lo mío» va a la URL y se conserva al recargar; lo que no tiene a nadie asignado solo sale sin el filtro", async () => {
    await page.getByLabel(/Solo lo mío/).check();
    await expect(page).toHaveURL(/mine=yes/);
    await expect(entry(page, kept)).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel(/Solo lo mío/)).toBeChecked();
    await expect(entry(page, kept)).toHaveCount(0);
    await page.getByLabel(/Solo lo mío/).uncheck();
    await expect(page).not.toHaveURL(/mine=yes/);
    await expect(entry(page, kept)).toHaveCount(1);
  });

  expect(problems).toEqual([]);
});
