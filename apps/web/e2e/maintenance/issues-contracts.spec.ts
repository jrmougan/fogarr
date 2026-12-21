import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";

// Incidencias y contratos en la web, en un hogar NUEVO por proyecto: una avería que se comenta,
// se pone en espera, se resuelve con su coste y se convierte en tarea; y un contrato de luz con un
// recibo que va a Gastos, se renueva y sale en el informe de costes.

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

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test("RF-MAN-33, RF-MAN-34, RF-MAN-36 y RF-MAN-38 (web): de la avería a la tarea que evita que se repita", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Averías ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("RF-MAN-33: con título y gravedad basta", async () => {
    await page.goto(`${home}/maintenance/issues`);
    await expect(page.getByTestId("issues-empty")).toBeVisible();
    await page.getByTestId("issue-new").click();
    await page.getByLabel("¿Qué pasa?").fill("Gotea el grifo");
    await page.getByLabel("Gravedad").selectOption("HIGH");
    await expectNoOverflow(page);
    await page.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/maintenance/issues/(?!new$)[0-9a-z]+$`));
    await expect(page.getByTestId("issue-status")).toHaveText("Abierta");
    await expectNoOverflow(page);
  });

  await test.step("RF-MAN-34: se comenta y se pone en espera", async () => {
    await page.getByLabel("Añadir un comentario").fill("Es la junta");
    await page.getByTestId("issue-comment-send").click();
    await expect(page.getByTestId("issue-comment")).toContainText("Es la junta");
    await page.getByTestId("issue-to-WAITING").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("¿Qué se espera?").fill("la pieza");
    await dialog.getByRole("button", { name: "Poner en espera" }).click();
    await expect(page.getByTestId("issue-status")).toHaveText("En espera: la pieza");
  });

  await test.step("RF-MAN-49 (a): sale en el inicio", async () => {
    const issueUrl = page.url();
    await page.goto(`${home}/maintenance`);
    await expect(page.getByTestId("home-issues")).toContainText("Gotea el grifo");
    await expectNoOverflow(page);
    await page.goto(issueUrl);
  });

  await test.step("RF-MAN-36: resolverla registra el trabajo con su coste", async () => {
    await page.getByTestId("issue-to-RESOLVED").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Cómo se arregló").fill("Junta nueva");
    await dialog.getByTestId("maintenance-cost-toggle").check();
    await dialog.getByLabel(/^Importe/).fill("35");
    await dialog.getByRole("button", { name: "Resolver" }).click();
    await expect(page.getByTestId("issue-status")).toHaveText("Resuelta");
    await expect(page.getByTestId("issue-interventions")).toContainText("35,00");
  });

  await test.step("RF-MAN-38: convertida en tarea, con el título propuesto", async () => {
    await page.getByTestId("issue-to-task").click();
    await expect(page.getByLabel("Título")).toHaveValue("Gotea el grifo");
    await page.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/maintenance/tasks/[0-9a-z]+$`));
  });

  expect(problems).toEqual([]);
});

test("RF-MAN-42, RF-MAN-45, RF-MAN-46 y RF-MAN-47 (web): un contrato, su recibo en Gastos, su renovación y el informe", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Contratos ${testInfo.project.name} ${testInfo.retry}`);
  let contractUrl = "";

  await test.step("RF-MAN-45: alta con los campos de la luz", async () => {
    await page.goto(`${home}/maintenance/contracts/new`);
    const form = page.getByTestId("contract-form");
    await form.getByLabel("Nombre", { exact: true }).fill("Luz de casa");
    await form.getByLabel("Potencia contratada (kW)").fill("4,6");
    await form.getByLabel("Próxima renovación o vencimiento").fill(day(30));
    await form.getByLabel("Días de preaviso para cancelar").fill("15");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/maintenance/contracts/(?!new$)[0-9a-z]+$`));
    contractUrl = page.url();
    await expect(page.getByTestId("contract-page")).toContainText("Puedes cancelarlo hasta el");
  });

  await test.step("RF-MAN-47: un recibo con consumo; «Añadir a Gastos» nace desmarcada", async () => {
    await page.getByTestId("bill-new").click();
    const form = page.getByTestId("bill-form");
    await form.getByLabel(/^Importe/).fill("52,30");
    await expect(form.getByTestId("cost-add-to-expenses")).not.toBeChecked();
    await form.getByTestId("cost-add-to-expenses").check();
    await form.getByLabel("Consumo").fill("245,5");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("bill-item")).toContainText("245,5 kWh");
    await expect(page.getByTestId("chart-cost")).toBeVisible();
    await expect(page.getByTestId("chart-consumption")).toBeVisible();
    await expectNoOverflow(page);
  });

  await test.step("RF-MAN-47 (c): su gasto existe y vuelve a la ficha del contrato", async () => {
    await page.getByTestId("bill-toggle").click();
    await page.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" }).click();
    await expect(page.getByRole("main")).toContainText("52,30");
    await page.getByRole("main").getByRole("link", { name: "Luz de casa" }).click();
    await expect(page).toHaveURL(contractUrl);
  });

  await test.step("RF-MAN-46: vence pronto; al renovarlo, deja de hacerlo", async () => {
    await page.goto(`${home}/maintenance/contracts`);
    await expect(page.getByTestId("contracts-soon")).toContainText("Luz de casa");
    await page.getByTestId("contracts-soon").getByRole("link", { name: "Luz de casa" }).click();
    await page.getByTestId("contract-renew").click();
    await page.getByRole("dialog").getByRole("button", { name: "Renovar" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await page.goto(`${home}/maintenance/contracts`);
    await expect(page.getByTestId("contracts-active")).toContainText("Luz de casa");
  });

  await test.step("RF-MAN-42: el informe lo suma y se exporta", async () => {
    await page.goto(`${home}/maintenance/reports`);
    await expect(page.getByTestId("report-total")).toContainText("52,30");
    await expectNoOverflow(page);
    const download = page.waitForEvent("download");
    await page.getByTestId("report-csv").click();
    expect((await download).suggestedFilename()).toBe("mantenimiento-asset.csv");
  });

  await test.step("RF-MAN-46 (d): de baja, solo sale si se pide", async () => {
    await page.goto(contractUrl);
    await page.getByTestId("contract-end").click();
    await page.getByRole("dialog").getByRole("button", { name: "Dar de baja" }).click();
    await expect(page.getByTestId("contract-ended")).toBeVisible();
    await page.goto(`${home}/maintenance/contracts`);
    await expect(page.getByTestId("contracts-empty")).toBeVisible();
    await page.goto(`${home}/maintenance/contracts?ended=1`);
    await expect(page.getByTestId("contracts-ended")).toContainText("Luz de casa");
  });

  expect(problems).toEqual([]);
});
