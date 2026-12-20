import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";

// Recorrido de la agenda del hogar en un hogar NUEVO por proyecto: crear un recordatorio desde
// la agenda → verlo en «Hoy» → completarlo desde la agenda → vista Mes con su punto → «Solo lo
// mío» en la URL → crear un calendario suscrito (URL una sola vez) → descargarlo como script →
// revocarlo → 404.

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

test("RF-NUC-100 (web), RF-NUC-101 (web), RF-NUC-102 (web), RF-NUC-103 (web), RF-NUC-105 (web): agenda, vista Mes, filtros, acciones y calendario suscrito", async ({ page, baseURL, playwright }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const origin = String(baseURL);
  const home = await createHome(page, `Agenda ${testInfo.project.name} ${testInfo.retry}`);
  const householdId = home.split("/").at(-1) ?? "";
  const done = "Revisar la caldera";
  const kept = "Pagar el seguro";
  const day = await today(page);
  let feedUrl = "";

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

  await test.step("RF-NUC-102 (web): «Solo lo mío» va a la URL y se conserva al recargar; lo de todos sigue saliendo", async () => {
    await page.getByLabel(/Solo lo mío/).check();
    await expect(page).toHaveURL(/mine=yes/);
    await expect(entry(page, kept)).toHaveCount(1);
    await page.reload();
    await expect(page.getByLabel(/Solo lo mío/)).toBeChecked();
    await expect(entry(page, kept)).toHaveCount(1);
  });

  await test.step("RF-NUC-105 (web): crear un calendario suscrito enseña la URL una sola vez", async () => {
    await page.goto(`${home}/settings/calendar`);
    await expect(page.getByTestId("calendar-feeds-empty")).toBeVisible();
    await expect(page.getByLabel(/Incluir importes/)).not.toBeChecked();
    await page.getByLabel("Nombre").fill("Móvil");
    await page.getByRole("button", { name: "Crear calendario" }).click();
    const url = page.getByTestId("calendar-feed-url");
    await expect(url).toHaveValue(/\/api\/v1\/calendar\/feed\/fgc_[A-Za-z0-9_-]{43}\.ics$/);
    feedUrl = await url.inputValue();
    await page.getByTestId("calendar-feed-done").click();
    await expect(page.getByTestId("calendar-feed-url")).toHaveCount(0);
    const item = page.getByTestId("calendar-feed");
    await expect(item).toHaveCount(1);
    await expect(item.getByTestId("calendar-feed-prefix")).toHaveText(/^fgc_.+…$/);
    await expect(page.locator("body")).not.toContainText(feedUrl);
  });

  // El «calendario del móvil»: un cliente HTTP sin cookies, solo con el enlace.
  const subscriber = await playwright.request.newContext({ storageState: { cookies: [], origins: [] } });

  await test.step("RF-NUC-105: el enlace descarga un ICS con el recordatorio, sin sesión", async () => {
    const response = await subscriber.get(feedUrl);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/calendar");
    const body = await response.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain(`SUMMARY:${kept}`);
    expect(body).not.toContain(`SUMMARY:${done}`);
  });

  await test.step("RF-NUC-105 (web): revocarlo pide confirmación y el enlace deja de funcionar", async () => {
    await page.getByRole("button", { name: "Revocar: Móvil" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Revocar" }).click();
    await expect(page.getByTestId("calendar-feeds-empty")).toBeVisible();
    const response = await subscriber.get(feedUrl);
    expect(response.status()).toBe(404);
  });

  await subscriber.dispose();

  expect(problems).toEqual([]);
});
