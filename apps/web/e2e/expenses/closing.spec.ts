import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";
import { createHome } from "../support/nav";

// Cerrar para liquidar (RF-GAS-42): al pasar el hogar a «Saldando cuentas», fogarr propone los pagos del
// plan; cada uno lee lo que le toca y quien cobra lo confirma. Hogar NUEVO por proyecto. Necesita
// `pnpm db:seed`.

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

const eur = (text: string) => new RegExp(`${text.replace("-", "[-−]")}\\s€`);

async function changeStatus(page: Page, home: string, action: "household-settle" | "household-resume", confirm: string): Promise<void> {
  await page.goto(`${home}/settings/danger`);
  await page.getByTestId(action).click();
  await page.getByRole("dialog").getByRole("button", { name: confirm }).click();
  await expect(page.getByTestId(action)).toHaveCount(0);
}

test("RF-GAS-42 (web): al saldar cuentas se proponen los pagos, cada uno lee lo que le toca, relanzarlo no duplica y confirmarlo deja los saldos a cero", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const headers = { origin: baseURL as string };
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const home = await createHome(page, `Cerrar ${testInfo.project.name} ${testInfo.retry}`);
  const api = `/api/v1/households/${home.slice("/h/".length)}`;
  const leo = `Leo ${testInfo.project.name}`;
  // Con su propia IP: el registro tiene un límite por IP que comparten todas las pruebas.
  const ip = `198.51.100.${(testInfo.project.name === "mobile" ? 180 : 80) + testInfo.retry}`;
  const context = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const debtor = await context.newPage();
  watch(debtor, problems);

  await test.step("preparación: Leo se une y Ana paga 40,00 € a medias con él", async () => {
    await page.goto(`${home}/settings/invites`);
    await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
    await debtor.goto(await page.getByTestId("invite-link").inputValue());
    const form = debtor.getByTestId("register-form");
    await form.getByLabel("Tu nombre").fill(leo);
    await form.getByLabel("Correo electrónico").fill(`leo-cierre-${unique}@fogarr.test`);
    await form.getByLabel("Contraseña").fill("e2e-otra-contraseña-larga");
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(debtor.getByTestId("household-name")).toBeVisible();
    const created = await page.request.post(`${api}/expenses/expenses`, { headers, data: { description: "Compra", amountCents: 4000 } });
    expect(created.status()).toBe(201);
  });

  await test.step("RF-GAS-42 CA1: al pasar a «Saldando cuentas», Ana ve que Leo le debe 20,00 €, no que haya pagado", async () => {
    await changeStatus(page, home, "household-settle", "Pasar a «Saldando cuentas»");
    await page.goto(`${home}/expenses/balances`);
    await expect(page.getByTestId("expenses-settling-notice")).toContainText("fogarr propone los pagos");
    const pending = page.getByTestId("pending-settlements").locator("li");
    // Las crea un trabajo un momento después; la pantalla se refresca sola.
    await expect(pending).toHaveCount(1, { timeout: 20_000 });
    await expect(pending).toHaveText(new RegExp(`${leo} te debe 20,00\\s€`));
    await expect(pending).not.toContainText("dice que");
    await expect(pending.getByTestId("settlement-proposed-hint")).toHaveText("Cuando recibas el dinero, confírmalo.");
    await expect(page.getByTestId("plan-empty")).toContainText("los que están pendientes");
  });

  await test.step("RF-GAS-42 CA3: Leo lee lo que debe en el panel, en los saldos y en el detalle, y no puede confirmarlo", async () => {
    await debtor.goto(home);
    await expect(debtor.getByTestId("widget-pending")).toHaveText(/Debes 20,00\s€ a Ana/);
    await debtor.goto(`${home}/expenses/balances`);
    await debtor.getByTestId("pending-settlements").locator("li").getByRole("link").click();
    await expect(debtor.getByTestId("settlement-detail").getByRole("heading", { level: 1 })).toHaveText(/Debes 20,00\s€ a Ana/);
    await expect(debtor.getByTestId("settlement-status")).toHaveText("Pendiente de pago");
    await expect(debtor.getByTestId("settlement-registered-by")).toHaveText("fogarr, al saldar cuentas");
    await expect(debtor.getByRole("button", { name: "Confirmar" })).toHaveCount(0);
  });

  await test.step("RF-GAS-42 CA2: volver a activo conserva la propuesta y volver a saldar no la duplica", async () => {
    await changeStatus(page, home, "household-resume", "Volver a activo");
    await changeStatus(page, home, "household-settle", "Pasar a «Saldando cuentas»");
    await page.goto(`${home}/expenses/balances`);
    await expect(page.getByTestId("pending-settlements").locator("li")).toHaveCount(1);
  });

  await test.step("RF-GAS-38: Ana confirma al recibirlo y los saldos quedan a cero", async () => {
    await page.getByTestId("pending-settlements").getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByTestId("pending-empty")).toBeVisible();
    await expect(page.getByTestId("plan-empty")).toHaveText("Todo en orden");
    await expect(page.getByTestId("balance-list").locator('[data-member="Ana"]').getByTestId("balance-amount")).toHaveText(eur("0,00"));
  });

  await context.close();
  expect(problems).toEqual([]);
});
