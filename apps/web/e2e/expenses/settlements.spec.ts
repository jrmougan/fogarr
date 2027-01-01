import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";
import { createHome } from "../support/nav";
import { openFilters } from "./filters";

// Liquidaciones de extremo a extremo en la web: dos personas con saldo, una salda, el saldo
// queda a cero y el pago se ve en el historial y en la cronología; después se anula. Hogar
// NUEVO por prueba y proyecto (`chromium`, escritorio; `mobile`, Pixel 7). Necesita las
// categorías de sistema (`pnpm db:seed`).

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Importe con el formato del idioma: «15,00 €» (con espacio duro) y signo menos en cualquiera de sus formas. */
const eur = (text: string) => new RegExp(`${text.replace("-", "[-−]")}\\s€`);

async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

/** Un gasto de 30,00 € pagado por Ana y repartido a partes iguales con otra persona (Nico): debe 15,00 €. */
async function addSharedExpense(page: Page, home: string, name = "Nico"): Promise<void> {
  await page.goto(`${home}/expenses/new`);
  const form = page.getByTestId("expense-form");
  await form.getByLabel("Descripción").fill("Compra e2e");
  await form.getByLabel(/^Importe/).fill("30");
  await form.getByTestId("split-editor").locator(`[data-member="${name}"]`).getByRole("checkbox").check();
  await form.getByRole("button", { name: "Guardar gasto" }).click();
  await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
}

const balanceOf = (page: Page, name: string) => page.getByTestId("balance-list").locator(`[data-member="${name}"]`).getByTestId("balance-amount");

test("RF-GAS-36, RF-GAS-37, RF-GAS-40, RF-GAS-41, RF-GAS-43 (web): saldar una deuda deja el saldo a cero, el pago se ve en el historial y en la cronología, y anularlo devuelve la deuda", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Pagos ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Nico");
  await addSharedExpense(page, home);

  await test.step("RF-GAS-36: el plan dice que Nico paga 15,00 € a Ana", async () => {
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Saldos" }).click();
    await expect(balanceOf(page, "Nico")).toHaveText(eur("-15,00"));
    await expect(balanceOf(page, "Ana")).toHaveText(eur("15,00"));
    await expect(page.getByTestId("payment-plan").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("payment-plan")).toContainText("Nico paga a Ana");
    await expect(page.getByTestId("pending-empty")).toBeVisible();
  });

  await test.step("RF-GAS-41: «Me han pagado» propone el importe del plan y el pago nace confirmado: saldo a cero y «Todo en orden»", async () => {
    await page.getByTestId("payment-plan").getByRole("button", { name: "Me han pagado" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Quién paga")).toHaveValue(/.+/);
    await expect(dialog.getByLabel(/^Importe/)).toHaveValue("15,00");
    await dialog.getByLabel("Método").selectOption("BIZUM");
    await dialog.getByRole("button", { name: "Registrar pago" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("plan-empty")).toHaveText("Todo en orden");
    await expect(balanceOf(page, "Nico")).toHaveText(eur("0,00"));
    await expect(balanceOf(page, "Ana")).toHaveText(eur("0,00"));
    await expect(page.getByTestId("pending-empty")).toBeVisible();
  });

  let detailUrl = "";
  await test.step("RF-GAS-43, RF-GAS-07: el pago está en el historial, con su estado, y en la cronología de Gastos", async () => {
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Pagos" }).click();
    const row = page.getByTestId("settlements-list").locator("li");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Nico te pagó");
    await expect(row).toContainText(eur("15,00"));
    await expect(row).toContainText("Bizum");
    await expect(row.getByTestId("settlement-status")).toHaveText("Confirmado");

    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Gastos", exact: true }).click();
    await expect(page.getByTestId("expenses-list").locator("[data-settlement]")).toHaveCount(1);
    await page.getByTestId("expenses-list").locator("[data-settlement]").getByRole("link").click();
    await expect(page.getByTestId("settlement-detail")).toHaveAttribute("data-status", "CONFIRMED");
    await expect(page.getByTestId("settlement-from")).toHaveText("Nico");
    await expect(page.getByTestId("settlement-to")).toHaveText("Ana");
    await expect(page.getByTestId("settlement-registered-by")).toHaveText("Ana");
    await expect(page.getByTestId("settlement-resolved-by")).toContainText("Ana");
    detailUrl = new URL(page.url()).pathname;
  });

  await test.step("RF-GAS-40: anular el pago, con confirmación; queda en el historial como anulado y la deuda vuelve", async () => {
    await page.getByTestId("settlement-actions").getByRole("button", { name: "Anular" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("¿Anular este pago?");
    await dialog.getByRole("button", { name: "Anular" }).click();
    await expect(page.getByTestId("settlement-detail")).toHaveAttribute("data-status", "VOIDED");
    await expect(page.getByTestId("settlement-status")).toHaveText("Anulado");
    await expect(page.getByTestId("settlement-actions")).toHaveCount(0);

    await page.goto(`${home}/expenses/settlements`);
    await expect(page.getByTestId("settlements-list").locator("li").getByTestId("settlement-status")).toHaveText("Anulado");
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Saldos" }).click();
    await expect(balanceOf(page, "Nico")).toHaveText(eur("-15,00"));
    await expect(page.getByTestId("payment-plan")).toContainText("Nico paga a Ana");
    // Un pago anulado ya no sale en la cronología.
    await page.goto(`${home}/expenses`);
    await expect(page.getByTestId("expenses-list").locator("[data-expense]")).toHaveCount(1);
    await expect(page.getByTestId("expenses-list").locator("[data-settlement]")).toHaveCount(0);
    expect(detailUrl).toContain("/expenses/settlements/");
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-35, RF-GAS-37, RF-GAS-38, RF-GAS-39, RF-GAS-56 (web): un pago declarado queda pendiente sin tocar el saldo, se ve en el panel y se rechaza con motivo o se cancela", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Pendientes ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Nico");
  await addSharedExpense(page, home);
  await page.goto(`${home}/expenses/balances`);

  const declare = async (amount: string) => {
    await page.getByTestId("settle-actions").getByRole("button", { name: "Pagar" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Quién cobra").selectOption({ label: "Nico" });
    await dialog.getByLabel(/^Importe/).fill(amount);
    await dialog.getByRole("button", { name: "Registrar pago" }).click();
    await expect(dialog).toBeHidden();
  };

  await test.step("RF-GAS-37, RF-GAS-35: el pago de Ana a Nico nace pendiente; el saldo confirmado no cambia y lo pendiente se ve junto a él", async () => {
    await declare("5");
    const pending = page.getByTestId("pending-settlements").locator("li");
    await expect(pending).toHaveCount(1);
    await expect(pending).toContainText("Has dicho que pagaste a Nico");
    await expect(pending.getByTestId("settlement-status")).toHaveText("Pendiente de confirmación");
    await expect(balanceOf(page, "Ana")).toHaveText(eur("15,00"));
    await expect(page.getByTestId("balance-list").locator('[data-member="Ana"]').getByTestId("balance-state")).toContainText(eur("5,00"));
    // El plan descuenta lo pendiente: Nico pasaría a deber 20,00 €.
    await expect(page.getByTestId("payment-plan")).toContainText(eur("20,00"));
  });

  await test.step("RF-GAS-56: el panel del hogar enseña el pago en «Pagos por confirmar»", async () => {
    await page.goto(home);
    const widget = page.locator('[data-widget="expenses.pendingSettlements"]');
    await expect(widget.getByTestId("widget-pending").locator("li")).toHaveCount(1);
    await expect(widget).toContainText(eur("5,00"));
  });

  await test.step("RF-GAS-38: rechazarlo con motivo lo deja rechazado y el saldo sigue igual", async () => {
    await page.goto(`${home}/expenses/balances`);
    await page.getByTestId("pending-settlements").getByRole("button", { name: "Rechazar" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Motivo (opcional)").fill("No lo he recibido");
    await dialog.getByRole("button", { name: "Rechazar" }).click();
    await expect(page.getByTestId("pending-empty")).toBeVisible();
    await expect(balanceOf(page, "Ana")).toHaveText(eur("15,00"));
    await page.getByTestId("expenses-tabs").getByRole("link", { name: "Pagos" }).click();
    const row = page.getByTestId("settlements-list").locator("li");
    await expect(row.getByTestId("settlement-status")).toHaveText("Rechazado");
    await row.getByRole("link").click();
    await expect(page.getByTestId("settlement-detail")).toContainText("No lo he recibido");
  });

  await test.step("RF-GAS-39: otro pago pendiente se cambia y se cancela desde su detalle", async () => {
    await page.goto(`${home}/expenses/balances`);
    await declare("7");
    await page.getByTestId("pending-settlements").locator("li").getByRole("link").click();
    await page.getByTestId("settlement-actions").getByRole("button", { name: "Cambiar" }).click();
    const edit = page.getByRole("dialog");
    await edit.getByLabel(/^Importe/).fill("8,50");
    await edit.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(edit).toBeHidden();
    await expect(page.getByTestId("settlement-amount")).toHaveText(eur("8,50"));
    await page.getByTestId("settlement-actions").getByRole("button", { name: "Cancelar pago" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancelar pago" }).click();
    await expect(page.getByTestId("settlement-detail")).toHaveAttribute("data-status", "CANCELLED");
    await page.goto(`${home}/expenses/balances`);
    await expect(page.getByTestId("pending-empty")).toBeVisible();
    await expect(balanceOf(page, "Nico")).toHaveText(eur("-15,00"));
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-37, RF-GAS-38, RF-GAS-39 CA4 (web, §10.2 punto 5): liquidar y confirmar entre dos personas con cuenta; si el pago cambia mientras el receptor lo mira, «Confirmar» avisa, enseña el importe nuevo y confirma ese", async ({ page, browser }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const home = await createHome(page, `Saldar ${testInfo.project.name} ${testInfo.retry}`);
  const leo = { name: `Leo ${testInfo.project.name}`, email: `leo-pagos-${unique}@fogarr.test`, password: "e2e-otra-contraseña-larga" };
  // Quien se registra se presenta con su propia IP: el registro tiene un límite por IP que
  // comparten todas las pruebas (127.0.0.1).
  const ip = `198.51.100.${(testInfo.project.name === "mobile" ? 150 : 50) + testInfo.retry}`;
  const context = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const debtor = await context.newPage();
  watchCsp(debtor, problems);

  await test.step("Leo se une al hogar con una invitación y Ana paga un gasto de 30,00 € a medias con él", async () => {
    await page.goto(`${home}/settings/invites`);
    await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
    const link = await page.getByTestId("invite-link").inputValue();
    await debtor.goto(link);
    const form = debtor.getByTestId("register-form");
    await form.getByLabel("Tu nombre").fill(leo.name);
    await form.getByLabel("Correo electrónico").fill(leo.email);
    await form.getByLabel("Contraseña").fill(leo.password);
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(debtor.getByTestId("household-name")).toBeVisible();
    await addSharedExpense(page, home, leo.name);
  });

  await test.step("RF-GAS-37: Leo declara desde el plan el pago de 15,00 € a Ana; queda pendiente y el saldo no cambia", async () => {
    await debtor.goto(`${home}/expenses/balances`);
    await debtor.getByTestId("payment-plan").getByRole("button", { name: "Pagar" }).click();
    const dialog = debtor.getByRole("dialog");
    await expect(dialog.getByLabel(/^Importe/)).toHaveValue("15,00");
    await dialog.getByRole("button", { name: "Registrar pago" }).click();
    await expect(dialog).toBeHidden();
    await expect(debtor.getByTestId("pending-settlements").locator("li")).toHaveCount(1);
    await expect(debtor.getByTestId("pending-settlements")).toContainText("Has dicho que pagaste a Ana");
    await expect(balanceOf(debtor, leo.name)).toHaveText(eur("-15,00"));
  });

  await test.step("RF-GAS-38 CA5, RF-GAS-39 CA4: Ana tiene el pago delante; Leo lo corrige a 12,00 €; «Confirmar» de Ana no se aplica, avisa y enseña el importe nuevo", async () => {
    await page.goto(`${home}/expenses/balances`);
    const pending = page.getByTestId("pending-settlements").locator("li");
    await expect(pending).toHaveCount(1);
    await expect(pending).toContainText(`${leo.name} dice que te ha pagado`);
    await expect(pending).toContainText(eur("15,00"));

    await debtor.getByTestId("pending-settlements").locator("li").getByRole("link").click();
    await debtor.getByTestId("settlement-actions").getByRole("button", { name: "Cambiar" }).click();
    const edit = debtor.getByRole("dialog");
    await edit.getByLabel(/^Importe/).fill("12");
    await edit.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(edit).toBeHidden();
    await expect(debtor.getByTestId("settlement-amount")).toHaveText(eur("12,00"));

    await pending.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByTestId("settlement-action-error")).toContainText("Este pago ha cambiado mientras lo mirabas");
    await expect(pending).toContainText(eur("12,00"));
    await expect(balanceOf(page, "Ana")).toHaveText(eur("15,00"));
  });

  await test.step("RF-GAS-38: Ana confirma el importe que ahora ve; el saldo baja 12,00 € y el pago queda confirmado para los dos", async () => {
    await page.getByTestId("pending-settlements").locator("li").getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByTestId("pending-empty")).toBeVisible();
    await expect(balanceOf(page, "Ana")).toHaveText(eur("3,00"));
    await expect(balanceOf(page, leo.name)).toHaveText(eur("-3,00"));
    await expect(page.getByTestId("payment-plan")).toContainText(eur("3,00"));

    await debtor.reload();
    await expect(debtor.getByTestId("settlement-detail")).toHaveAttribute("data-status", "CONFIRMED");
    await expect(debtor.getByTestId("settlement-resolved-by")).toContainText("Ana");
    await expect(debtor.getByTestId("settlement-actions")).toHaveCount(0);
  });

  await context.close();
  expect(problems).toEqual([]);
});

test("RF-GAS-03, RF-GAS-06, RF-GAS-07 (web): `?household=personal` lleva al hogar personal, sin reparto, saldos ni pagos; el detalle enseña la actividad y el periodo rápido filtra por fechas", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Alta ${testInfo.project.name} ${testInfo.retry}`);

  let personal = "";
  await test.step("RF-GAS-03 CA3: el alta deja elegir el hogar; con `?household=personal` abre la del hogar personal, sin editor de reparto", async () => {
    await page.goto(`${home}/expenses/new`);
    await expect(page.getByTestId("expense-new-page").getByLabel("Hogar")).toHaveValue(home.replace("/h/", ""));
    await expect(page.getByTestId("split-editor")).toBeVisible();

    await page.goto(`${home}/expenses/new?household=personal`);
    await expect(page).not.toHaveURL(new RegExp(`${home}/`));
    await expect(page).toHaveURL(/\/h\/[0-9a-z]+\/expenses\/new$/);
    personal = new URL(page.url()).pathname.replace("/expenses/new", "");
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Descripción")).toBeVisible();
    await expect(page.getByTestId("split-editor")).toHaveCount(0);
    const description = `Solo mío ${testInfo.project.name} ${testInfo.retry} ${Date.now()}`;
    await form.getByLabel("Descripción").fill(description);
    await form.getByLabel(/^Importe/).fill("12,34");
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${personal}/expenses$`));

    // En el hogar personal no hay pestañas de saldos ni de pagos.
    const tabs = page.getByTestId("expenses-tabs");
    await expect(tabs.getByRole("link", { name: "Gastos", exact: true })).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Saldos" })).toHaveCount(0);
    await expect(tabs.getByRole("link", { name: "Pagos" })).toHaveCount(0);

    await test.step("RF-GAS-06: el detalle enseña la actividad del gasto", async () => {
      await page.getByTestId("expenses-list").locator(`[data-expense="${description}"]`).getByRole("link").click();
      await page.getByTestId("entity-timeline-toggle").click();
      await expect(page.getByTestId("entity-activity").getByTestId("activity-entry")).toHaveCount(1);
    });
  });

  await test.step("RF-GAS-07: el periodo «Este mes» rellena el rango en la URL y «Todos» lo quita", async () => {
    await page.goto(`${personal}/expenses`);
    await openFilters(page);
    await page.getByLabel("Periodo", { exact: true }).selectOption("month");
    await expect(page).toHaveURL(/from=\d{4}-\d{2}-01/);
    await expect(page).toHaveURL(/to=\d{4}-\d{2}-(28|29|30|31)/);
    await expect(page.getByLabel("Periodo", { exact: true })).toHaveValue("month");
    await page.getByLabel("Periodo", { exact: true }).selectOption("");
    await expect(page).not.toHaveURL(/from=/);
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-79 (web): pagar solo un gasto desde su detalle: queda «Pagado», el saldo baja en su parte y el pago enlaza el gasto", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Alquiler ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Nico");
  await addSharedExpense(page, home);
  await addSharedExpense(page, home);

  await page.getByTestId("expenses-list").locator("[data-expense]").first().getByRole("link").click();
  const row = page.getByTestId("expense-splits").locator('[data-member="Nico"]');
  await row.getByRole("button", { name: "Me han pagado" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel(/^Importe/)).toHaveValue("15,00");
  await dialog.getByRole("button", { name: "Registrar pago" }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByTestId("expense-payment-state")).toHaveText("Pagado");
  await expect(row.getByRole("button")).toHaveCount(0);

  await page.goto(`${home}/expenses/balances`);
  await expect(balanceOf(page, "Nico")).toHaveText(eur("-15,00"));
  await page.goto(`${home}/expenses/settlements`);
  await expect(page.getByTestId("settlements-list").locator("li")).toContainText("por «Compra e2e»");
  await page.getByTestId("settlements-list").locator("li").getByRole("link").click();
  await page.getByTestId("settlement-expense").getByRole("link").click();
  await expect(page.getByTestId("expense-detail")).toBeVisible();
  expect(problems).toEqual([]);
});
