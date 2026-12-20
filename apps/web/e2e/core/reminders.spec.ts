import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHome, moduleNav, navLink } from "../support/nav";

// Recorrido de los recordatorios en un hogar NUEVO por proyecto: crear uno de hoy → verlo en
// «Hoy» y en el widget → editarlo (pasa a repetirse) → posponerlo → completarlo y ver el
// siguiente → uno con hora → omitir → historial → borrar la serie.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** «Hoy» + `days` en la zona del navegador, que es la que toma el hogar al crearse. */
async function dayFromToday(page: Page, days: number): Promise<string> {
  const today = await page.evaluate(() => new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const row = (page: Page, title: string): Locator => page.locator(`[data-testid="reminder-item"][data-reminder="${title}"]`);

async function openMoreActions(page: Page, title: string): Promise<Locator> {
  const item = row(page, title);
  await item.getByRole("button", { name: `Más acciones: ${title}` }).click();
  return item;
}

test("RF-NUC-83 (web), RF-NUC-84 (web), RF-NUC-85 (web), RF-NUC-64 (a) («Próximamente»): crear, editar, posponer, completar, omitir y borrar recordatorios", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Recordatorios ${testInfo.project.name} ${testInfo.retry}`);
  const title = "Revisar la caldera";
  const renamed = "Revisar la caldera de gas";
  const status = page.getByTestId("reminder-status");

  await test.step("RF-NUC-84 (web): desde la navegación, crea uno para hoy y sale en «Hoy»", async () => {
    await (await navLink(page, `${home}/reminders`)).click();
    await expect(page).toHaveURL(new RegExp(`${home}/reminders$`));
    await expect(page.getByTestId("reminders-empty")).toContainText("No hay recordatorios pendientes");
    await page.getByTestId("reminder-new").click();
    await expect(page.getByLabel("Fecha", { exact: true })).toHaveValue(await dayFromToday(page, 0));
    await page.getByLabel("Título").fill(title);
    await page.getByRole("button", { name: "Crear recordatorio" }).click();
    await expect(page.getByTestId("reminders-today").getByText(title)).toBeVisible();
  });

  await test.step("RF-NUC-64 (a) («Próximamente»): el panel lo enseña y enlaza a la lista", async () => {
    await moduleNav(page).getByRole("link", { name: "Inicio" }).click();
    const widget = page.locator('[data-widget="core.upcoming"]');
    await expect(widget.getByRole("heading", { name: "Próximamente" })).toBeVisible();
    await expect(widget.getByTestId("upcoming-list").getByRole("listitem")).toHaveCount(1);
    await expect(widget.getByTestId("upcoming-list")).toContainText(title);
    await widget.getByTestId("upcoming-open").click();
    await expect(page.getByTestId("reminders")).toBeVisible();
  });

  await test.step("RF-NUC-84 (web): editarlo cambia el título y lo hace repetirse cada 3 meses", async () => {
    await (await openMoreActions(page, title)).getByTestId("reminder-edit").click();
    await page.getByLabel("Título").fill(renamed);
    await page.getByLabel("Repetición").selectOption("MONTH");
    await page.getByLabel("Cada cuántos meses").fill("3");
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByTestId("reminders-today").getByText(renamed)).toBeVisible();
    await expect(row(page, renamed)).toContainText("Cada 3 meses");
  });

  await test.step("RF-NUC-83 (web): posponer aplaza los avisos, no la fecha", async () => {
    await row(page, renamed).getByRole("button", { name: `Posponer: ${renamed}` }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Posponer hasta").selectOption("3");
    await dialog.getByRole("button", { name: "Posponer" }).click();
    await expect(dialog).toBeHidden();
    await expect(status).toContainText("no habrá avisos hasta");
    await expect(page.getByTestId("reminders-today").getByTestId("reminder-snoozed")).toContainText("Pospuesto hasta");
  });

  await test.step("RF-NUC-83 (web): completarlo crea el siguiente y lo anuncia", async () => {
    await row(page, renamed).getByRole("button", { name: `Hecho: ${renamed}` }).click();
    await expect(status).toContainText(`«${renamed}» hecho. El siguiente:`);
    await expect(page.getByTestId("reminders-today")).toHaveCount(0);
    await expect(page.getByTestId("reminders-later").getByText(renamed)).toBeVisible();
  });

  await test.step("RF-NUC-84 (web): uno con hora conserva la hora del hogar al volver a abrirlo", async () => {
    await page.getByTestId("reminder-new").click();
    await page.getByLabel("Título").fill("Dentista");
    await page.getByLabel("Todo el día").uncheck();
    await page.getByLabel("Fecha", { exact: true }).fill(await dayFromToday(page, 2));
    await page.getByLabel("Hora", { exact: true }).fill("18:30");
    await page.getByLabel("1 hora antes").check();
    await page.getByRole("button", { name: "Crear recordatorio" }).click();
    await expect(page.getByTestId("reminders-week").getByText("Dentista")).toBeVisible();
    await expect(row(page, "Dentista")).toContainText("18:30");
    await (await openMoreActions(page, "Dentista")).getByTestId("reminder-edit").click();
    await expect(page.getByLabel("Hora", { exact: true })).toHaveValue("18:30");
    await expect(page.getByLabel("1 hora antes")).toBeChecked();
    await page.getByRole("button", { name: "Cancelar" }).click();
  });

  await test.step("RF-NUC-83 (web): omitir pregunta solo si no se repite", async () => {
    await (await openMoreActions(page, "Dentista")).getByTestId("reminder-skip").click();
    await page.getByRole("dialog").getByRole("button", { name: "Omitir" }).click();
    await expect(status).toHaveText("«Dentista» omitido");
    await expect(row(page, "Dentista")).toHaveCount(0);
    await (await openMoreActions(page, renamed)).getByTestId("reminder-skip").click();
    await expect(status).toContainText(`«${renamed}» omitido. El siguiente:`);
    await expect(row(page, renamed)).toHaveCount(1);
  });

  await test.step("RF-NUC-83 (web): el historial enseña lo hecho y lo omitido", async () => {
    await page.getByRole("button", { name: "Historial" }).click();
    const items = page.getByTestId("reminders-history").getByTestId("reminder-item");
    await expect(items).toHaveCount(3);
    await expect(items.and(page.locator('[data-status="DONE"]'))).toContainText("Hecho por Ana");
    await expect(items.and(page.locator('[data-status="SKIPPED"]'))).toHaveCount(2);
    await page.getByRole("button", { name: "Pendientes" }).click();
  });

  await test.step("RF-NUC-84 (web): borrar uno que se repite avisa y termina la serie", async () => {
    await (await openMoreActions(page, renamed)).getByTestId("reminder-remove").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("termina la serie");
    await dialog.getByRole("button", { name: "Borrar" }).click();
    await expect(status).toHaveText(`«${renamed}» borrado`);
    await expect(page.getByTestId("reminders-empty")).toBeVisible();
  });

  expect(problems).toEqual([]);
});
