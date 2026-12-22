import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";
import { fillSignIn, ownPage } from "../support/person";

// Vehículos en la web, en un hogar NUEVO por prueba y a 360 px: repostajes con su consumo y su gasto,
// un plan que se cumple con una intervención, la ITV, el seguro y su renovación, archivar, y lo que
// puede un miembro limitado.

// La zona del hogar es la del navegador; con la de Madrid, el perfil de país es el de España (ITV).
test.use({ timezoneId: "Europe/Madrid" });

const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(Date.now() + offset * 86_400_000);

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

/** Alta desde el garaje vacío. Devuelve la ruta de la ficha. */
async function addCar(page: Page, home: string, name: string): Promise<string> {
  await (await navLink(page, `${home}/vehicles`)).click();
  await expect(page.getByTestId("garage-empty")).toBeVisible();
  await expectNoOverflow(page);
  await page.getByTestId("vehicle-add").click();
  const form = page.getByTestId("vehicle-form");
  await form.getByLabel("Nombre", { exact: true }).fill(name);
  await form.getByTestId("vehicle-complete").locator("summary").first().click();
  await form.getByLabel("Combustible").selectOption("GASOLINE");
  await form.getByLabel("Primera matriculación").fill("2012-05-04");
  await expectNoOverflow(page);
  await form.getByRole("button", { name: "Crear", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${home}/vehicles/(?!new$)[0-9a-z]+$`));
  await expect(page.getByTestId("vehicle-header")).toContainText(name);
  await expectNoOverflow(page);
  return new URL(page.url()).pathname;
}

/** Repostaje de depósito lleno, desde la pantalla de alta ya abierta. */
async function fillRefuel(page: Page, { km, liters, total, date }: { km: string; liters: string; total: string; date: string }): Promise<void> {
  const form = page.getByTestId("refuel-form");
  await form.getByLabel("Kilómetros", { exact: true }).fill(km);
  await form.getByLabel(/^Cantidad/).fill(liters);
  await form.getByLabel(/^Importe total/).fill(total);
  await expect(form.getByLabel("Depósito lleno")).toBeChecked();
  await form.getByLabel("Fecha", { exact: true }).fill(date);
  await expectNoOverflow(page);
  await save(page, "refuel-form");
  await expect(page.getByTestId("refuel-saved")).toBeVisible();
}

test("RF-VEH-03, RF-VEH-08, RF-VEH-10, RF-VEH-39 y RF-VEH-41 (web): del garaje vacío al consumo y al gasto enlazado", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await narrow(page);
  const home = await createHome(page, `Garaje ${testInfo.project.name} ${testInfo.retry}`);
  const car = await addCar(page, home, "León");

  await test.step("RF-VEH-08: el primer lleno no da consumo todavía", async () => {
    await page.getByTestId("vehicle-refuel").click();
    await fillRefuel(page, { km: "60.400", liters: "40", total: "60", date: day(-10) });
    await expect(page.getByTestId("refuel-row")).toHaveCount(1);
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-10: de lleno a lleno, 38,4 litros en 600 km son 6,4 cada 100", async () => {
    await page.getByTestId("refuel-add").click();
    await fillRefuel(page, { km: "61.000", liters: "38,4", total: "56,03", date: day(0) });
    await expect(page.getByTestId("refuel-saved")).toContainText("6,4");
    await expect(page.getByTestId("refuel-row")).toHaveCount(2);
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-39: su gasto está en Gastos", async () => {
    await page.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/[0-9a-z]+$`));
    await expect(page.getByRole("main")).toContainText("56,03");
  });

  await test.step("RF-VEH-41: la pestaña de costes suma los dos y lleva a cada uno", async () => {
    await page.goto(car);
    await page.getByTestId("vehicle-tab-costs").click();
    await expect(page.getByTestId("costs-total")).toContainText("116,03");
    const fuel = page.locator('[data-testid="costs-category"][data-category="FUEL"]');
    await fuel.locator("summary").click();
    await expect(fuel.getByTestId("costs-entry")).toHaveCount(2);
    await expectNoOverflow(page);
    await fuel.getByTestId("costs-entry").first().getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`${car}/refuels/[0-9a-z]+$`));
    await expect(page.getByTestId("refuel-page")).toContainText("56,03");
  });

  await test.step("RF-VEH-41 (b): el periodo de su propia pantalla queda en la URL", async () => {
    await page.goto(`${car}/costs`);
    await page.getByLabel("Periodo").selectOption("lastYear");
    await expect(page).toHaveURL(/period=lastYear/);
    await page.getByLabel("Periodo").selectOption("all");
    await expect(page.getByTestId("costs-total")).toContainText("116,03");
    await expectNoOverflow(page);
  });

  await test.step("RF-NUC-174: un gasto suelto se imputa al vehículo, sale en su ficha y suma en sus costes", async () => {
    await page.goto(`${home}/expenses`);
    const created = await page.request.post(`/api/v1/households/${home.slice("/h/".length)}/expenses/expenses`, { headers: { origin: new URL(page.url()).origin }, data: { description: "Alfombrillas", amountCents: 3450 } });
    expect(created.status()).toBe(201);
    await page.goto(`${home}/expenses/${((await created.json()) as { id: string }).id}`);
    await page.getByTestId("expense-allocate").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("allocation-target").filter({ hasText: "León" }).click();
    await expect(dialog).toBeHidden();
    await page.getByTestId("expense-allocation").getByRole("link", { name: "León" }).click();
    await expect(page).toHaveURL(new RegExp(`${car}$`));
    await expect(page.getByTestId("allocated-total")).toContainText("34,50");
    await expectNoOverflow(page);
    await page.getByTestId("vehicle-tab-costs").click();
    await expect(page.getByTestId("costs-total")).toContainText("150,53");
    await expect(page.locator('[data-testid="costs-category"][data-category="ALLOCATED"]')).toContainText("Gastos imputados");
  });

  expect(problems).toEqual([]);
});

test("RF-VEH-13, RF-VEH-14, RF-VEH-16 y RF-VEH-17 (web): un plan vencido, «Hecho», y vuelve a contar", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await narrow(page);
  const home = await createHome(page, `Taller ${testInfo.project.name} ${testInfo.retry}`);
  const car = await addCar(page, home, "Furgo");
  const oil = page.locator('[data-testid="plan-item"][data-plan="Cambio de aceite"]');

  await test.step("RF-VEH-13: alta del plan con su última vez", async () => {
    await page.getByTestId("vehicle-tab-maintenance").click();
    await expect(page.getByTestId("plans-empty")).toBeVisible();
    await page.getByTestId("plan-new").click();
    const form = page.getByTestId("plan-form");
    await form.getByLabel("Qué hay que hacer").fill("Cambio de aceite");
    await form.getByLabel("Cada cuántos kilómetros").fill("15.000");
    await form.getByLabel("Cada cuántos meses").fill("12");
    await form.getByLabel("Fecha de la última vez").fill(day(-400));
    await form.getByLabel("Kilómetros de la última vez").fill("45.000");
    await expectNoOverflow(page);
    await save(page, "plan-form");
  });

  await test.step("RF-VEH-14: lleva más de un año: vencido, con su barra de tiempo", async () => {
    await expect(page).toHaveURL(/service-plans\?plan=/);
    await expect(oil).toHaveAttribute("data-status", "OVERDUE");
    await expect(oil).toHaveAttribute("aria-current", "true");
    await expect(oil.getByTestId("plan-bar-time")).toContainText("de más");
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-17: «Hecho» abre la intervención con el plan marcado", async () => {
    await oil.getByTestId("plan-done").click();
    const form = page.getByTestId("service-record-form");
    await expect(form.getByTestId("service-record-plans").getByLabel(/^Cambio de aceite/)).toBeChecked();
    await expect(form.getByLabel("Qué se ha hecho")).toHaveValue("Cambio de aceite");
    await form.getByLabel("Kilómetros", { exact: true }).fill("61.000");
    await form.getByLabel(/^Importe/).fill("120");
    await expect(form.getByTestId("cost-add-to-expenses")).toBeChecked();
    await expectNoOverflow(page);
    await save(page, "service-record-form");
  });

  await test.step("RF-VEH-16, RF-VEH-39: su ficha, con el gasto enlazado", async () => {
    await expect(page).toHaveURL(new RegExp(`${car}/service-records/(?!new$)[0-9a-z]+$`));
    await expect(page.getByTestId("cost-amount")).toContainText("120,00");
    await expect(page.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" })).toBeVisible();
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-17: el plan vuelve a empezar desde la intervención", async () => {
    await page.getByTestId("service-record-fulfilled").getByRole("link", { name: "Cambio de aceite" }).click();
    await expect(oil).toHaveAttribute("data-status", "OK");
    await expect(oil).toContainText("61.000 km");
    await expect(oil.getByTestId("plan-bar-km")).toContainText("0 km de 15.000 km");
    await expect(oil.getByRole("link", { name: "Ver la intervención" })).toBeVisible();
  });

  await test.step("RF-VEH-16: aparece entre las intervenciones", async () => {
    await page.goto(`${car}/service-records`);
    await expect(page.getByTestId("service-record-item")).toHaveCount(1);
    await expect(page.getByTestId("service-record-item")).toContainText("120,00");
    await expectNoOverflow(page);
  });

  expect(problems).toEqual([]);
});

test("RF-VEH-04, RF-VEH-21, RF-VEH-22, RF-VEH-23 y RF-VEH-24 (web): ITV, seguro con su renovación, y archivar", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await narrow(page);
  const home = await createHome(page, `Papeles ${testInfo.project.name} ${testInfo.retry}`);
  const car = await addCar(page, home, "Ibiza");

  await test.step("RF-VEH-22: una desfavorable deja un aviso hasta superarla", async () => {
    await page.getByTestId("vehicle-tab-papers").click();
    await expectNoOverflow(page);
    await page.getByTestId("papers-inspections").click();
    await page.getByTestId("inspection-new").click();
    const form = page.getByTestId("inspection-form");
    await form.getByLabel("Resultado").selectOption("UNFAVORABLE");
    await expect(form.getByLabel("Fecha límite para repetirla")).not.toHaveValue("");
    await form.getByLabel("Defectos anotados").fill("Luz de freno");
    await expectNoOverflow(page);
    await save(page, "inspection-form");
    await expect(page.getByTestId("inspection-result")).toHaveText("Desfavorable");
    await expect(page.getByTestId("inspection-recheck")).toContainText("Falta superar la inspección");
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-21: la favorable propone un año, quita el aviso y pone la próxima fecha", async () => {
    await page.goto(`${car}/inspections/new`);
    const form = page.getByTestId("inspection-form");
    await expect(form.getByLabel("Válida hasta")).not.toHaveValue("");
    await save(page, "inspection-form");
    await expect(page.getByTestId("inspection-result")).toHaveText("Favorable");
    await expect(page.getByTestId("inspection-recheck")).toHaveCount(0);
    await page.goto(`${car}/inspections`);
    await expect(page.getByTestId("inspection-item")).toHaveCount(2);
    await expect(page.getByTestId("inspection-recheck")).toHaveCount(0);
    await expect(page.getByTestId("inspection-next")).toContainText("Próxima:");
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-23: una póliza con su aseguradora, creada sin salir del formulario", async () => {
    await page.goto(`${car}/insurance`);
    await page.getByTestId("policy-new").click();
    const form = page.getByTestId("policy-form");
    await form.getByTestId("contact-picker").first().getByTestId("contact-picker-open").click();
    await form.getByTestId("contact-picker-new").click();
    const contact = form.getByTestId("contact-form");
    await contact.getByLabel("Nombre", { exact: true }).fill("Seguros Mar");
    await contact.getByLabel("Teléfono", { exact: true }).fill("900 100 200");
    await contact.getByRole("button", { name: "Añadir contacto" }).click();
    await expect(form.getByTestId("contact-picker-value")).toHaveText("Seguros Mar");
    await form.getByLabel("Empieza el").fill(day(-300));
    await form.getByLabel(/^Prima de todo el periodo/).fill("320");
    await expectNoOverflow(page);
    await save(page, "policy-form");
    await expect(page.getByTestId("policy-state")).toHaveText("Vigente");
    await expect(page.locator('a[href="tel:900100200"]').first()).toBeVisible();
    await expect(page.getByTestId("cost-badge").getByRole("link", { name: "Ver gasto" })).toBeVisible();
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-24: al renovarla se escribe solo la prima, y se compara con la anterior", async () => {
    await page.getByTestId("policy-renew").click();
    const form = page.getByTestId("policy-form");
    await expect(form.getByTestId("contact-picker-value")).toHaveText("Seguros Mar");
    const premium = form.getByLabel(/^Prima de todo el periodo/);
    await expect(premium).toHaveValue("");
    await premium.fill("350");
    await expect(form.getByLabel(/^Fecha de pago/)).not.toHaveValue("");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Renovar", exact: true }).click();
    await expect(page.getByTestId("policy-state")).toHaveText("Aún no ha empezado");
    await expect(page.getByTestId("policy-page")).toContainText("más que el periodo anterior");
    await expectNoOverflow(page);
    await page.goto(`${car}/insurance`);
    await expect(page.getByTestId("policy-item")).toHaveCount(2);
  });

  await test.step("RF-VEH-04: vendido, queda en solo lectura con su historial, y se puede recuperar", async () => {
    await page.goto(`${car}/edit`);
    await page.getByTestId("vehicle-archive").click();
    await page.getByRole("dialog").getByRole("button", { name: "Archivar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${car}$`));
    await expect(page.getByTestId("vehicle-archived")).toBeVisible();
    await expect(page.getByTestId("vehicle-actions")).toHaveCount(0);
    await page.goto(`${car}/insurance`);
    await expect(page.getByTestId("policy-item")).toHaveCount(2);
    await expect(page.getByTestId("policy-new")).toHaveCount(0);
    await page.goto(car);
    await page.getByTestId("vehicle-restore").click();
    await expect(page.getByTestId("vehicle-actions")).toBeVisible();
    await expectNoOverflow(page);
  });

  expect(problems).toEqual([]);
});

test("RF-VEH-05, RF-VEH-15, RF-VEH-18, RF-VEH-19, RF-VEH-25, RF-VEH-27 a 29 y RF-VEH-40 (web): avería reparada, multa, impuesto y aparcamiento suman en el coste total, y se borra para siempre", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  await narrow(page);
  const home = await createHome(page, `Coste ${testInfo.project.name} ${testInfo.retry}`);
  const car = await addCar(page, home, "Berlingo");
  const origin = new URL(page.url()).origin;

  await test.step("RF-VEH-18: una avería que impide circular se ve en la ficha y en el garaje", async () => {
    await page.goto(`${car}/issues/new`);
    const form = page.getByTestId("issue-form");
    await form.getByLabel("Qué le pasa").fill("No arranca");
    await form.getByLabel("Gravedad").selectOption("IMMOBILIZED");
    await expectNoOverflow(page);
    await save(page, "issue-form");
    await expect(page.getByTestId("issue-page")).toContainText("No arranca");
    await expectNoOverflow(page);
    await page.goto(`${home}/vehicles`);
    await expect(page.getByTestId("open-issues-badge")).toBeVisible();
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-19: registrar la reparación la resuelve", async () => {
    await page.goto(`${car}/issues`);
    await page.getByTestId("issue-item").getByRole("link").first().click();
    await page.getByTestId("issue-repair").click();
    const form = page.getByTestId("service-record-form");
    await expect(form.getByLabel("Qué se ha hecho")).toHaveValue("No arranca");
    await form.getByLabel(/^Importe/).fill("90");
    await save(page, "service-record-form");
    await page.getByTestId("service-record-issue-link").click();
    await expect(page.getByTestId("issue-status")).toHaveText("Resuelta");
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-27 y RF-VEH-28: la multa se paga con el pronto pago y no va a Gastos salvo que se marque", async () => {
    await page.goto(`${car}/fines/new`);
    const form = page.getByTestId("fine-form");
    await form.getByLabel("Motivo").fill("Zona azul");
    await form.getByLabel(/^Importe completo/).fill("80");
    await form.getByLabel("Fecha de la notificación").fill(day(0));
    await expect(form.getByLabel(/^Importe con pronto pago/)).toHaveValue(/^40/);
    await expectNoOverflow(page);
    await save(page, "fine-form");
    await page.getByTestId("fine-pay").click();
    const pay = page.getByTestId("payment-form");
    await expect(pay.getByLabel(/^Importe pagado/)).toHaveValue(/^40/);
    await expect(pay.getByTestId("cost-add-to-expenses")).not.toBeChecked();
    await expectNoOverflow(page);
    await pay.locator('button[type="submit"]').click();
    await expect(page.getByTestId("fine-status")).toHaveText("Pagada");
  });

  await test.step("RF-VEH-25: pagar el impuesto deja apuntado el del año que viene", async () => {
    await page.goto(`${car}/taxes/new`);
    const form = page.getByTestId("tax-form");
    await form.getByLabel("Ya está pagado").check();
    await form.getByLabel(/^Importe/).fill("60");
    await expectNoOverflow(page);
    await save(page, "tax-form");
    await expect(page.getByTestId("tax-page")).toContainText("60,00");
    await page.goto(`${car}/taxes`);
    await expect(page.getByTestId("tax-item")).toHaveCount(2);
    await expectNoOverflow(page);
  });

  await test.step("RF-VEH-29 y RF-VEH-40: el coste total suma cada cosa una vez, y sin multas baja lo suyo", async () => {
    const other = await page.request.post(`/api/v1${car.replace("/h/", "/households/").replace("/vehicles/", "/vehicles/vehicles/")}/other-costs`, { headers: { origin }, data: { kind: "PARKING", description: "Aeropuerto", amountCents: 1_250, costDate: day(0) } });
    expect(other.status()).toBe(201);
    await page.goto(`${car}/costs`);
    await expect(page.getByTestId("tco-total")).toContainText("202,50");
    await expect(page.getByTestId("tco-missing")).toBeVisible();
    await expectNoOverflow(page);
    await page.getByLabel("Contar las multas").uncheck();
    await expect(page.getByTestId("tco-total")).toContainText("162,50");
  });

  await test.step("RF-NUC-174 CA11: imputar un gasto igual a uno que ya tiene avisa y deja seguir", async () => {
    const created = await page.request.post(`/api/v1/households/${home.slice("/h/".length)}/expenses/expenses`, { headers: { origin }, data: { description: "Parking", amountCents: 1_250 } });
    expect(created.status()).toBe(201);
    await page.goto(`${home}/expenses/${((await created.json()) as { id: string }).id}`);
    await page.getByTestId("expense-allocate").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("allocation-target").filter({ hasText: "Berlingo" }).click();
    await expect(dialog.getByTestId("allocation-similar")).toContainText("Aeropuerto");
    await expectNoOverflow(page);
    await dialog.getByRole("button", { name: "Imputar de todos modos" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("expense-allocation")).toContainText("Berlingo");
  });

  await test.step("RF-VEH-31 y el historial: todo lo apuntado, sin desbordarse", async () => {
    await page.goto(car);
    for (const tab of ["history", "papers", "costs", "maintenance"]) {
      await page.getByTestId(`vehicle-tab-${tab}`).click();
      await expectNoOverflow(page);
    }
    await page.getByTestId("vehicle-tab-history").click();
    await expect(page.getByTestId("timeline-item")).toHaveCount(5);
  });

  await test.step("RF-VEH-05: borrar exige escribir el nombre; por defecto sus gastos se conservan", async () => {
    const expenses = async () => {
      const reply = await page.request.get(`/api/v1/households/${home.slice("/h/".length)}/expenses/expenses`);
      return ((await reply.json()) as { items: { description: string }[] }).items.map((item) => item.description).sort();
    };
    const before = await expenses();
    // El imputado a mano y, además, los que creó el vehículo.
    expect(before).toContain("Parking");
    expect(before.length).toBeGreaterThan(1);
    await page.goto(`${car}/edit`);
    await page.getByTestId("vehicle-remove").click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Borrar para siempre", exact: true });
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByLabel("Borrar también sus gastos")).not.toBeChecked();
    await expect(dialog).toContainText("cambian los saldos entre miembros");
    await dialog.getByLabel("Escribe «Berlingo» para confirmarlo").fill("Berlingo");
    await expectNoOverflow(page);
    await confirm.click();
    await expect(page.getByTestId("garage-empty")).toBeVisible();
    expect(await expenses()).toEqual(before);
    await page.goto(car);
    await expect(page.getByTestId("vehicle-header")).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});

test("RF-VEH-08, RF-VEH-13 y RF-VEH-16 (permisos) (web): un miembro limitado registra repostajes y lo demás solo lo ve", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const origin = String(baseURL);
  const octet = (testInfo.project.name === "mobile" ? 160 : 150) + testInfo.retry;
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  await narrow(page);
  const home = await createHome(page, "Limitado");
  const car = await addCar(page, home, "Panda");
  await page.goto(`${car}/service-plans/new`);
  await page.getByLabel("Qué hay que hacer").fill("Filtros");
  await page.getByLabel("Cada cuántos meses").fill("12");
  await save(page, "plan-form");
  await expect(page.getByTestId("plan-item")).toHaveCount(1);
  await expect(page.getByTestId("plan-estimated")).toBeVisible();

  const person = { name: "Leo", email: `leo-${unique}@fogarr.test`, password: "e2e-contraseña-de-la-cuenta" };
  const invite = await page.request.post(`/api/v1${home.replace("/h/", "/households/")}/invites`, { headers: { origin }, data: { role: "LIMITED", expiresAt: new Date(Date.now() + 86_400_000).toISOString() } });
  expect(invite.status()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
  const registered = await page.request.post("/api/v1/register", { headers: { origin, "x-forwarded-for": `192.0.2.${octet}` }, data: { ...person, inviteToken: token } });
  expect(registered.status()).toBe(202);

  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  await narrow(own);
  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own).not.toHaveURL(/\/login/);

  await test.step("RF-VEH-13 (permisos): ve el plan, sin «Hecho», «Editar» ni «Añadir»", async () => {
    await own.goto(`${car}/service-plans`);
    await expect(own.getByTestId("plan-item")).toContainText("Filtros");
    for (const id of ["plan-new", "plan-done", "plan-edit"]) await expect(own.getByTestId(id)).toHaveCount(0);
    await expectNoOverflow(own);
  });

  await test.step("RF-VEH-16 (permisos): ni registra intervenciones, tampoco escribiendo la dirección", async () => {
    await own.goto(`${car}/service-records`);
    await expect(own.getByTestId("service-records-empty")).toBeVisible();
    await expect(own.getByTestId("service-record-new")).toHaveCount(0);
    await own.goto(`${car}/service-records/new`);
    await expect(own.getByTestId("not-found")).toBeVisible();
  });

  await test.step("RF-VEH-08 (permisos): pero sí un repostaje", async () => {
    await own.goto(car);
    await expect(own.getByTestId("vehicle-edit")).toHaveCount(0);
    await own.getByTestId("vehicle-refuel").click();
    await fillRefuel(own, { km: "12.000", liters: "30", total: "45", date: day(0) });
    await expect(own.getByTestId("refuel-row")).toHaveCount(1);
    await expectNoOverflow(own);
  });

  await own.context().close();
  expect(problems).toEqual([]);
});
