import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink, setModule } from "../support/nav";

// Recorrido de la actividad en un hogar NUEVO por proyecto: desde el widget y desde la navegación →
// cronología por días con enlaces → filtros en la URL → un módulo desactivado se sigue viendo → el
// historial de una lista con el antes y el después.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-111 (web), RF-NUC-112 (web): actividad del hogar, filtros e historial de una ficha", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const origin = String(baseURL);
  const home = await createHome(page, `Actividad ${testInfo.project.name} ${testInfo.retry}`);
  const api = `/api/v1${home.replace("/h/", "/households/")}`;
  const entries = page.getByTestId("activity-entry");

  // Un contacto (del núcleo) y una lista a la que se le cambia el nombre, por la API.
  const contact = await page.request.post(`${api}/contacts`, { headers: { origin }, data: { name: "Taller Pérez", kinds: ["workshop"] } });
  expect(contact.status()).toBe(201);
  const created = await page.request.post(`${api}/lists/lists`, { headers: { origin }, data: { name: "Maletas", type: "PACKING" } });
  expect(created.status()).toBe(201);
  const { id: listId } = (await created.json()) as { id: string };
  const renamed = await page.request.patch(`${api}/lists/lists/${listId}`, { headers: { origin }, data: { name: "Maletas de verano" } });
  expect(renamed.ok()).toBe(true);

  await test.step("RF-NUC-111 (web): el widget lleva a toda la actividad y está en la navegación", async () => {
    await page.reload();
    await page.getByTestId("activity-open-all").click();
    await expect(page).toHaveURL(new RegExp(`${home}/activity$`));
    await expect(page.getByRole("heading", { level: 1, name: "Actividad" })).toBeVisible();
    await page.goto(home);
    await (await navLink(page, `${home}/activity`)).click();
    await expect(page).toHaveURL(new RegExp(`${home}/activity$`));
  });

  await test.step("RF-NUC-111 (web): la cronología va por días y enlaza lo que existe", async () => {
    await expect(page.getByTestId("activity-day").first().getByRole("heading", { level: 2 })).toHaveText("Hoy");
    await expect(entries.first()).toContainText("Se editó la lista «Maletas de verano»");
    await expect(entries.first().getByTestId("activity-actor")).not.toBeEmpty();
    await entries.first().getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`${home}/lists/${listId}$`));
    await page.goBack();
  });

  await test.step("RF-NUC-111 (web): los filtros van en la URL y resisten una recarga", async () => {
    await page.getByLabel("Módulo", { exact: true }).selectOption("core");
    await expect(page).toHaveURL(/[?&]module=core/);
    await expect(entries.filter({ hasText: "Se creó el hogar" })).toHaveCount(1);
    await expect(entries.filter({ hasText: "Maletas" })).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel("Módulo", { exact: true })).toHaveValue("core");
    await expect(entries.filter({ hasText: "Maletas" })).toHaveCount(0);
    await page.getByLabel("Módulo", { exact: true }).selectOption("vehicles");
    await expect(page.getByTestId("activity-page-empty")).toContainText("No hay actividad con estos filtros");
    await page.getByRole("button", { name: "Quitar filtros" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/activity$`));
    await expect(entries.first()).toBeVisible();
  });

  await test.step("RF-NUC-112 (web): la ficha de la lista enseña su historial, plegado, con el antes y el después", async () => {
    await page.goto(`${home}/lists/${listId}`);
    const toggle = page.getByTestId("entity-timeline-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("entity-activity")).toHaveCount(0);
    await toggle.click();
    const history = page.getByTestId("entity-activity");
    await expect(history.getByTestId("activity-entry")).toHaveCount(2);
    await expect(history.getByTestId("activity-changes")).toContainText("Nombre: Maletas → Maletas de verano");
  });

  await test.step("RF-NUC-111 (web): lo de un módulo desactivado se sigue viendo, sin enlace", async () => {
    await setModule(page, home, /Listas/, false);
    await page.goto(`${home}/activity?module=lists`);
    await expect(page.getByLabel("Módulo", { exact: true }).locator("option:checked")).toHaveText("Listas (desactivado)");
    const edited = entries.filter({ hasText: "Se editó la lista «Maletas de verano»" });
    await expect(edited).toBeVisible();
    await expect(edited.getByRole("link")).toHaveCount(0);
  });

  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
});
