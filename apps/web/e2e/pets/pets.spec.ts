import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";
import { fillSignIn, ownPage } from "../support/person";

// Mascotas en la web, en un hogar NUEVO por prueba y a 360 px: alta, una pauta del hogar y su vacuna, la
// misma toma marcada por dos personas, una visita con su gasto y un paseo que se marca y se desmarca.

// La zona del hogar es la del navegador.
test.use({ timezoneId: "Europe/Madrid" });

const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(Date.now() + offset * 86_400_000);
/** La hora de lo que toca «hoy»: aún no ha pasado al crearlo, así que sale en «Hoy» sin esperar. */
const LATE = "23:59";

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

const narrow = (page: Page) => page.setViewportSize({ width: 360, height: 740 });
const save = (page: Page, form: string) => page.getByTestId(form).getByRole("button", { name: "Guardar", exact: true }).click();
const row = (page: Page, title: string) => page.locator(`[data-testid="today-row"][data-title="${title}"]`);

/** Alta de un perro desde el inicio vacío, solo con lo imprescindible. Devuelve la ruta de la ficha. */
async function addDog(page: Page, home: string, name: string): Promise<string> {
  await (await navLink(page, `${home}/pets`)).click();
  await expect(page.getByTestId("pets-empty")).toBeVisible();
  await expectNoOverflow(page);
  await page.getByRole("link", { name: "Añadir tu primera mascota" }).click();
  const form = page.getByTestId("pet-new-page");
  await form.locator("input[required]").first().fill(name);
  await form.locator("select").first().selectOption("dog");
  await expectNoOverflow(page);
  await form.getByTestId("pet-save-now").click();
  await expect(page).toHaveURL(new RegExp(`${home}/pets/(?!new$)[0-9a-z]+(\\?saved=true)?$`));
  await expect(page.getByTestId("pet-header")).toContainText(name);
  await expectNoOverflow(page);
  return new URL(page.url()).pathname;
}

test("RF-MAS-20, RF-MAS-30, RF-MAS-31, RF-MAS-51 y RF-MAS-110 (web): de la primera mascota a la vacuna con su próxima fecha y a la visita con su gasto", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await narrow(page);
  const home = await createHome(page, `Cartilla ${testInfo.project.name} ${testInfo.retry}`);
  const dog = await addDog(page, home, "Nube");
  const nextYear = String(Number(day(0).slice(0, 4)) + 1);

  await test.step("RF-MAS-30: la pauta la escribe el hogar", async () => {
    await page.getByTestId("pet-tab-health").click();
    await page.getByTestId("care-plan-new").click();
    const form = page.getByTestId("care-plan-form");
    await form.locator("select").nth(0).selectOption("VACCINATION");
    await form.locator("input[required]").nth(0).fill("Vacuna A");
    await form.locator("input[required]").nth(1).fill("1");
    await form.locator("select").nth(1).selectOption("YEAR");
    await form.getByText("Fecha, avisos y notas").click();
    await form.getByLabel(/^Próxima fecha a mano/).fill(day(0));
    await expectNoOverflow(page);
    await save(page, "care-plan-form");
    await expect(form).toHaveCount(0);
    await page.goto(`${dog}?tab=health`);
    await expect(page.getByTestId("care-plan")).toContainText("Vacuna A");
  });

  await test.step("RF-NUC-175 y RF-MAS-31: «Hecho» en Recordatorios abre la vacuna de hoy; cancelar lo deja pendiente", async () => {
    await page.goto(`${home}/reminders`);
    await page.getByTestId("reminder-done").click();
    const form = page.getByTestId("vaccination-form");
    await expect(form.locator('input[type="date"]').first()).toHaveValue(day(0));
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Cancelar" }).click();
    await page.goto(`${home}/reminders`);
    await expect(page.getByTestId("reminder-done")).toHaveCount(1);
  });

  await test.step("RF-MAS-20 y RF-MAS-31: la vacuna de hoy mueve la próxima fecha un año y cierra el recordatorio", async () => {
    await page.getByTestId("reminder-done").click();
    const form = page.getByTestId("vaccination-form");
    await form.locator("input[required]").first().fill("Vacuna A");
    await expect(form.getByTestId("next-due")).toContainText(nextYear);
    await expectNoOverflow(page);
    await save(page, "vaccination-form");
    await expect(form).toHaveCount(0);
    await page.goto(`${dog}?tab=health`);
    await expect(page.getByTestId("care-plan")).toContainText(nextYear);
    await expect(page.locator('[data-testid="timeline-item"]').filter({ hasText: "Vacuna A" })).toHaveCount(1);
    await expectNoOverflow(page);
  });

  await test.step("RF-MAS-51 y RF-MAS-110: el coste de la visita aparece en Gastos", async () => {
    await page.getByTestId("health-record-visit").click();
    const form = page.getByTestId("visit-form");
    await expect(form).toHaveAttribute("data-mode", "COMPLETED");
    await form.getByTestId("pets-cost-toggle").click();
    await form.getByTestId("cost-field").getByLabel(/^Importe/).fill("48,50");
    await expect(form.getByTestId("cost-add-to-expenses")).toBeChecked();
    await expectNoOverflow(page);
    await save(page, "visit-form");
    await expect(page.getByTestId("pet-header")).toBeVisible();
    await page.locator('[data-testid="timeline-item"]').filter({ hasText: "Visita" }).getByRole("link").click();
    await expect(page.getByTestId("cost-amount")).toContainText("48,50");
    await expectNoOverflow(page);
    await page.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/[0-9a-z]+$`));
    await expect(page.getByRole("main")).toContainText("48,50");
    await expect(page.getByRole("main")).toContainText("Nube");
  });

  expect(problems).toEqual([]);
});

test("RF-MAS-100 y RF-MAS-102 (b) (web): un paseo se crea, se marca de un toque y se deshace", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await narrow(page);
  const home = await createHome(page, `Paseos ${testInfo.project.name} ${testInfo.retry}`);
  const dog = await addDog(page, home, "Nube");

  await test.step("RF-MAS-100: la rutina nace como paseo de todos los días", async () => {
    await page.goto(`${dog}?tab=care`);
    await page.getByTestId("care-task-new").click();
    const form = page.getByTestId("care-task-form");
    await expect(form.getByLabel("Nombre", { exact: true })).toHaveValue("Paseo");
    await form.getByLabel("Hora 1", { exact: true }).fill(LATE);
    await expectNoOverflow(page);
    await save(page, "care-task-form");
    await expect(page.getByTestId("care-task")).toContainText("Todos los días");
    await expect(page.getByTestId("care-week")).toBeVisible();
    await expectNoOverflow(page);
  });

  await test.step("RF-MAS-102 (b): marcar y deshacer desde el inicio", async () => {
    await page.goto(`${home}/pets`);
    const walk = row(page, "Paseo");
    const box = walk.getByRole("checkbox", { name: `Hecho: Paseo, Nube, ${LATE}` });
    const size = await box.boundingBox();
    expect(Math.min(size?.width ?? 0, size?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await box.click();
    await expect(box).toBeChecked();
    await expect(walk.getByTestId("mark-log")).toContainText("Hecho por");
    await walk.getByTestId("mark-undo").click();
    await expect(box).not.toBeChecked();
    await page.reload();
    await expect(box).not.toBeChecked();
    await expectNoOverflow(page);
  });

  expect(problems).toEqual([]);
});

test("RF-MAS-40 y RF-MAS-42 (b) (web): dos personas marcan la misma toma y queda una sola", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const origin = String(baseURL);
  const octet = (testInfo.project.name === "mobile" ? 180 : 170) + testInfo.retry;
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  await narrow(page);
  const home = await createHome(page, `Tomas ${testInfo.project.name} ${testInfo.retry}`);
  const dog = await addDog(page, home, "Nube");

  await test.step("RF-MAS-40: alta de la medicación con sus próximas tomas", async () => {
    await page.goto(`${dog}?tab=health`);
    await page.getByTestId("medication-new").click();
    const form = page.getByTestId("medication-form");
    await expect(form.getByTestId("dose-disclaimer")).toBeVisible();
    await form.getByLabel("Medicamento o tratamiento").fill("Pastilla A");
    await form.getByLabel("Dosis", { exact: true }).fill("½ comprimido");
    await form.getByLabel("Hora 1", { exact: true }).fill(LATE);
    await expect(form.getByTestId("medication-preview")).toContainText(LATE);
    await expectNoOverflow(page);
    await save(page, "medication-form");
    await expect(page.getByTestId("medication-plan")).toContainText("½ comprimido");
    await expectNoOverflow(page);
  });

  const person = { name: "Berta", email: `berta-${unique}@fogarr.test`, password: "e2e-contraseña-de-la-cuenta" };
  const invite = await page.request.post(`/api/v1${home.replace("/h/", "/households/")}/invites`, { headers: { origin }, data: { role: "MEMBER", expiresAt: new Date(Date.now() + 86_400_000).toISOString() } });
  expect(invite.status()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
  const registered = await page.request.post("/api/v1/register", { headers: { origin, "x-forwarded-for": `192.0.2.${octet}` }, data: { ...person, inviteToken: token } });
  expect(registered.status()).toBe(202);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  await narrow(own);
  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own).not.toHaveURL(/\/login/);

  await test.step("RF-MAS-42 (b): la segunda ve quién la dio y a qué hora", async () => {
    await page.goto(`${home}/pets`);
    const mine = row(page, "Pastilla A").getByRole("checkbox");
    await expect(mine).not.toBeChecked();
    // Sin refrescos, esta pantalla sigue sin saber lo que marca Berta.
    await page.route("**/pets/today*", (route) => route.abort());
    await own.goto(`${home}/pets`);
    const theirs = row(own, "Pastilla A");
    await theirs.getByRole("checkbox").click();
    await expect(theirs.getByTestId("mark-undo")).toBeVisible();
    await mine.click();
    await expect(page.getByTestId("mark-already")).toContainText(/^Ya la dio Berta a las \d{2}:\d{2}$/);
    await page.unroute("**/pets/today*");
    await page.reload();
    await expect(row(page, "Pastilla A").getByTestId("mark-log")).toContainText("Dada por Berta");
    await expectNoOverflow(page);
  });

  await test.step("RF-MAS-42 (b): en el historial hay una sola toma", async () => {
    await own.goto(`${dog}?tab=health`);
    await own.getByTestId("medication-row").getByRole("link").first().click();
    await expect(own.getByTestId("dose-row")).toHaveCount(1);
    await expectNoOverflow(own);
  });

  await own.context().close();
  expect(problems).toEqual([]);
});
