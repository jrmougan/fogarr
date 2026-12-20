import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHome, moduleNav } from "../support/nav";

// Turnos y rutinas en la web (RF-NUC-168 y RF-NUC-169), en un hogar NUEVO por proyecto con Ana
// y Bea (sin cuenta): uno semanal L-X-V por turnos → «Le toca a Ana · después, Bea» → hecho → el
// siguiente le toca a Bea; y una rutina diaria con hora que se omite sola, fuera de
// «Próximamente» y con aviso si sigue sin marcar, que conserva sus opciones al editarla.

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Hoy en la zona del navegador (la que toma el hogar al crearse). */
async function today(page: Page): Promise<string> {
  return page.evaluate(() => new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
}

/** El primer lunes, miércoles o viernes desde `date` (incluido). */
function nextMonWedFri(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  while (![1, 3, 5].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

const row = (page: Page, title: string): Locator => page.locator(`[data-testid="reminder-item"][data-reminder="${title}"]`);

test("RF-NUC-168 (h), RF-NUC-169 (a, c, d, e) (web): turnos por semanas L-X-V y opciones de rutina", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Turnos ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Bea");
  const status = page.getByTestId("reminder-status");
  const chore = "Sacar la basura";
  const routine = "Dar de comer al gato";

  await test.step("RF-NUC-168 (h), RF-NUC-169 (a): crea uno semanal L-X-V por turnos entre Ana y Bea", async () => {
    await page.goto(`${home}/reminders/new`);
    await page.getByLabel("Título").fill(chore);
    await page.getByLabel("Fecha", { exact: true }).fill(nextMonWedFri(await today(page)));
    // Sin repetición no se ofrecen los turnos.
    await expect(page.getByLabel("Quién lo hace")).toHaveCount(0);
    await page.getByLabel("Repetición").selectOption("WEEK");
    for (const day of ["Lunes", "Miércoles", "Viernes"]) await page.getByLabel(day, { exact: true }).check();
    await page.getByLabel("Quién lo hace").selectOption("rotation");
    const turns = page.getByTestId("reminder-rotation");
    await expect(turns.getByLabel("Cómo se turnan")).toHaveValue("OCCURRENCE");
    await turns.getByLabel("Añadir al turno").selectOption({ label: "Ana" });
    await turns.getByLabel("Añadir al turno").selectOption({ label: "Bea (sin cuenta: no recibirá avisos)" });
    await expect(page.getByTestId("reminder-rotation-members").getByRole("listitem")).toHaveText(["1. Ana", "2. Bea"]);
    await page.getByRole("button", { name: "Crear recordatorio" }).click();
    await expect(page.getByTestId("reminders")).toBeVisible();
    await expect(row(page, chore)).toContainText("Le toca a Ana · después, Bea");
  });

  await test.step("RF-NUC-168 (c): completarlo crea el siguiente, que le toca a Bea", async () => {
    await row(page, chore).getByRole("button", { name: `Hecho: ${chore}` }).click();
    await expect(status).toContainText(`«${chore}» hecho. El siguiente:`);
    await expect(row(page, chore)).toHaveCount(1);
    await expect(row(page, chore)).toContainText("Le toca a Bea · después, Ana");
  });

  await test.step("RF-NUC-168 (h): al editarlo se ve el turno con sus días", async () => {
    await row(page, chore).getByRole("button", { name: `Más acciones: ${chore}` }).click();
    await row(page, chore).getByTestId("reminder-edit").click();
    await expect(page.getByLabel("Quién lo hace")).toHaveValue("rotation");
    await expect(page.getByTestId("reminder-rotation-members").getByRole("listitem")).toHaveText(["1. Ana", "2. Bea"]);
    for (const day of ["Lunes", "Miércoles", "Viernes"]) await expect(page.getByLabel(day, { exact: true })).toBeChecked();
    await expect(page.getByLabel("Martes", { exact: true })).not.toBeChecked();
    await page.getByRole("button", { name: "Cancelar" }).click();
  });

  await test.step("RF-NUC-169 (c, d, e): una rutina diaria con hora que se omite sola, fuera de «Próximamente»", async () => {
    await page.getByTestId("reminder-new").click();
    await page.getByLabel("Título").fill(routine);
    await page.getByLabel("Todo el día").uncheck();
    await page.getByLabel("Hora", { exact: true }).fill("23:30");
    await page.getByLabel("Repetición").selectOption("DAY");
    await page.getByLabel("Si no se marca").selectOption("SKIP");
    await page.getByLabel(/Mostrar en «Próximamente»/).uncheck();
    await page.getByLabel(/sigue sin marcar/).fill("30");
    await page.getByRole("button", { name: "Crear recordatorio" }).click();
    // La lista enseña todos los pendientes, también los que no salen en «Próximamente».
    await expect(row(page, routine)).toHaveCount(1);
    await row(page, routine).getByRole("button", { name: `Más acciones: ${routine}` }).click();
    await row(page, routine).getByTestId("reminder-edit").click();
    await expect(page.getByLabel("Si no se marca")).toHaveValue("SKIP");
    await expect(page.getByLabel(/Mostrar en «Próximamente»/)).not.toBeChecked();
    await expect(page.getByLabel(/sigue sin marcar/)).toHaveValue("30");
    await page.getByRole("button", { name: "Cancelar" }).click();
  });

  await test.step("RF-NUC-169 (d): «Próximamente» no enseña la rutina", async () => {
    await moduleNav(page).getByRole("link", { name: "Inicio" }).click();
    const widget = page.locator('[data-widget="core.upcoming"]');
    await expect(widget.getByRole("heading", { name: "Próximamente" })).toBeVisible();
    await expect(widget.getByTestId("upcoming-open")).toBeVisible();
    await expect(widget.getByText(routine)).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});
