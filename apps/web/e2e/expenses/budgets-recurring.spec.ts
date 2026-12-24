import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";
import { paintedColor } from "../support/pixels";

// Presupuestos y gastos recurrentes de extremo a extremo en la web. Hogar NUEVO por prueba y
// proyecto (`chromium`, escritorio; `mobile`, Pixel 7). Necesita las categorías de sistema
// (`pnpm db:seed`).

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

const CATEGORY = "Comida";
const tab = (page: Page, name: string) => page.getByTestId("expenses-tabs").getByRole("link", { name, exact: true });
const budget = (page: Page) => page.getByTestId("budgets-list").locator(`[data-budget="${CATEGORY}"]`);

test("RF-GAS-48, RF-GAS-49 (web): fijar un presupuesto, ver cómo avanza al añadir un gasto y cambiar de mes", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Presupuestos ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("RF-GAS-48: sin presupuestos, todas las categorías están en «Sin presupuesto»; se fija uno de 100,00 €", async () => {
    await page.goto(`${home}/expenses`);
    await tab(page, "Presupuestos").click();
    await expect(page.getByTestId("budgets-empty")).toBeVisible();
    const row = page.getByTestId("unbudgeted-list").locator(`[data-category="${CATEGORY}"]`);
    await row.getByRole("button", { name: `Fijar presupuesto de ${CATEGORY}` }).click();
    await row.getByTestId("budget-form").getByRole("textbox").fill("100");
    await row.getByRole("button", { name: "Guardar" }).click();
    await expect(budget(page)).toHaveAttribute("data-status", "OK");
    await expect(budget(page).getByTestId("budget-percent")).toContainText("0 %");
    await expect(budget(page).getByTestId("budget-spent")).toHaveText(/0,00\s€ de 100,00\s€/);
    await expect(budget(page).getByTestId("budget-status")).toHaveText("Dentro del presupuesto");
    await expect(page.getByTestId("unbudgeted-list").locator(`[data-category="${CATEGORY}"]`)).toHaveCount(0);
  });

  await test.step("RF-GAS-48: un gasto de 85,00 € en esa categoría lleva la barra al 85 % y el estado a «Cerca del límite»", async () => {
    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Compra del mes");
    await form.getByLabel(/^Importe/).fill("85");
    await form.getByTestId("category-picker").getByRole("button", { name: CATEGORY }).click();
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await tab(page, "Presupuestos").click();
    await expect(budget(page)).toHaveAttribute("data-status", "WARNING");
    await expect(budget(page).getByTestId("budget-percent")).toContainText("85 %");
    await expect(budget(page).getByTestId("budget-spent")).toHaveText(/85,00\s€ de 100,00\s€/);
    await expect(budget(page).getByTestId("budget-status")).toHaveText("Cerca del límite");
    await expect(budget(page).getByRole("progressbar")).toHaveAttribute("value", "85");
  });

  await test.step("RF-GAS-49: el mes anterior no tenía presupuesto y no se puede tocar; el siguiente lo conserva, sin gasto; se vuelve al mes actual", async () => {
    const month = page.getByTestId("budget-month");
    const current = await month.getAttribute("data-month");
    await page.getByRole("button", { name: "Mes anterior" }).click();
    await expect(month).not.toHaveAttribute("data-month", String(current));
    await expect(page).toHaveURL(/month=\d{4}-\d{2}/);
    await expect(page.getByTestId("budgets-empty")).toBeVisible();
    await expect(page.getByText("Los meses pasados son histórico")).toBeVisible();
    await expect(page.getByRole("button", { name: `Fijar presupuesto de ${CATEGORY}` })).toHaveCount(0);

    await page.getByRole("button", { name: "Ir al mes actual" }).click();
    await expect(month).toHaveAttribute("data-month", String(current));
    await expect(budget(page).getByTestId("budget-percent")).toContainText("85 %");

    await page.getByRole("button", { name: "Mes siguiente" }).click();
    await expect(month).not.toHaveAttribute("data-month", String(current));
    await expect(budget(page).getByTestId("budget-spent")).toHaveText(/0,00\s€ de 100,00\s€/);
    await page.getByRole("button", { name: "Ir al mes actual" }).click();
    await expect(page).not.toHaveURL(/month=/);
  });

  await test.step("RF-GAS-49: quitar el presupuesto, con confirmación, lo devuelve a «Sin presupuesto»", async () => {
    await budget(page).getByRole("button", { name: `Quitar el presupuesto de ${CATEGORY}` }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`¿Quitar el presupuesto de «${CATEGORY}»?`);
    await dialog.getByRole("button", { name: "Quitar" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("budgets-empty")).toBeVisible();
    await expect(page.getByTestId("unbudgeted-list").locator(`[data-category="${CATEGORY}"]`)).toContainText(/85,00\s€/);
  });

  expect(problems).toEqual([]);
});

// Los valores de `@fogarr/core/tokens`: `OK` verde, `WARNING` ámbar, `OVER` rojo y el fondo de la barra.
const BAR_COLORS = {
  light: { OK: "rgb(21, 128, 61)", WARNING: "rgb(180, 83, 9)", OVER: "rgb(185, 28, 28)", track: "rgb(231, 229, 228)" },
  dark: { OK: "rgb(74, 222, 128)", WARNING: "rgb(245, 158, 11)", OVER: "rgb(248, 113, 113)", track: "rgb(68, 64, 60)" },
} as const;

test("RF-GAS-48 (web, semáforo): la barra se PINTA verde por debajo del 80 %, ámbar desde el 80 % y roja por encima del 100 %, en claro y en oscuro", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Semáforo ${testInfo.project.name} ${testInfo.retry}`);
  const api = `/api/v1/households/${home.slice("/h/".length)}/expenses`;
  const headers = { origin: new URL(page.url()).origin };
  const { items: categories } = (await (await page.request.get(`${api}/categories`)).json()) as { items: { id: string; name: string }[] };
  const cases = [
    { status: "OK", amountCents: 5000 },
    { status: "WARNING", amountCents: 9000 },
    { status: "OVER", amountCents: 15000 },
  ] as const;
  for (const [index, { amountCents }] of cases.entries()) {
    const categoryId = categories[index]?.id;
    const budgeted = await page.request.put(`${api}/budgets/${categoryId}`, { headers, data: { amountCents: 10000 } });
    expect(budgeted.status()).toBe(200);
    const spent = await page.request.post(`${api}/expenses`, { headers, data: { description: "Compra", amountCents, categoryId } });
    expect(spent.status()).toBe(201);
  }

  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(`${home}/expenses/budgets`);
    for (const { status } of cases) {
      const bar = page.getByTestId("budgets-list").locator(`[data-status="${status}"]`).getByRole("progressbar");
      expect(await paintedColor(bar, 0.25), `${theme}, ${status}: relleno`).toBe(BAR_COLORS[theme][status]);
      // Lo que falta para el límite se ve como fondo; superado, la barra está llena.
      expect(await paintedColor(bar, 0.95), `${theme}, ${status}: resto`).toBe(BAR_COLORS[theme][status === "OVER" ? "OVER" : "track"]);
    }
  }
  expect(problems).toEqual([]);
});

test("RF-GAS-51 (web): un gasto se marca como recurrente al crearlo, su serie aparece en «Recurrentes» y se puede terminar", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Recurrentes ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("sin series, la pantalla explica cómo se crea una", async () => {
    await page.goto(`${home}/expenses/recurring`);
    await expect(page.getByTestId("recurring-empty")).toBeVisible();
  });

  await test.step("RF-GAS-51: «Repetir: Cada mes» en «Más opciones» del gasto nuevo", async () => {
    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Alquiler e2e");
    await form.getByLabel(/^Importe/).fill("650");
    await form.getByLabel("Repetir").selectOption("MONTH");
    await expect(form.getByTestId("expense-recurrence")).toContainText("fogarr creará el gasto solo en cada fecha");
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await expect(page.getByTestId("expenses-list").locator('[data-expense="Alquiler e2e"]')).toHaveCount(1);
  });

  await test.step("RF-GAS-51: la serie está en la lista, con su periodicidad, su importe y su próxima fecha; el gasto dice que se repite", async () => {
    await tab(page, "Recurrentes").click();
    const series = page.getByTestId("recurring-list").locator('[data-series="Alquiler e2e"]');
    await expect(series).toHaveAttribute("data-status", "ACTIVE");
    await expect(series).toContainText("Cada mes");
    await expect(series).toContainText("Próximo:");
    await expect(series).toContainText(/650,00\s€/);

    await tab(page, "Gastos").click();
    await page.getByTestId("expenses-list").locator('[data-expense="Alquiler e2e"]').getByRole("link").first().click();
    await expect(page.getByTestId("expense-recurrence")).toContainText("Cada mes · próximo:");
    await page.getByTestId("expense-recurrence").getByRole("link", { name: "Ver gastos recurrentes" }).click();
    await expect(page.getByTestId("recurring-list").locator('[data-series="Alquiler e2e"]')).toBeVisible();
  });

  await test.step("RF-GAS-51 CA8: terminar la serie, con confirmación; pasa a «Terminados» y el gasto se conserva", async () => {
    await page.getByTestId("series-more").locator("summary").click();
    await page.getByRole("button", { name: "Terminar «Alquiler e2e»" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("No se crearán más gastos de esta serie");
    await dialog.getByRole("button", { name: "Terminar" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("recurring-ended").locator('[data-series="Alquiler e2e"]')).toHaveAttribute("data-status", "ENDED");
    await expect(page.getByTestId("recurring-list")).toHaveCount(0);
    await tab(page, "Gastos").click();
    await expect(page.getByTestId("expenses-list").locator('[data-expense="Alquiler e2e"]')).toHaveCount(1);
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-51 CA12 (web): «Terminar y crear otra igual» abre el alta precargada con la serie y la próxima fecha pendiente; cancelar no cambia nada y guardar sustituye la serie sin crear ningún gasto", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Sustituir serie ${testInfo.project.name} ${testInfo.retry}`);
  const name = "Seguro e2e";

  await test.step("una serie mensual creada hoy con un importe equivocado", async () => {
    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill(name);
    await form.getByLabel(/^Importe/).fill("45");
    await form.getByTestId("category-picker").getByRole("button", { name: CATEGORY }).click();
    await form.getByLabel("Repetir").selectOption("MONTH");
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
  });

  let firstDate = "";
  await test.step("desde el detalle del gasto: el formulario trae la serie, con la próxima fecha pendiente como primera fecha y sin ticket; cancelar no la termina", async () => {
    await page.getByTestId("expenses-list").locator(`[data-expense="${name}"]`).getByRole("link").first().click();
    await expect(page.getByTestId("expense-recurrence")).toContainText("Cada mes · próximo:");
    await page.getByTestId("expense-recreate-series").click();
    await expect(page.getByTestId("recurring-recreate-page")).toBeVisible();
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Descripción")).toHaveValue(name);
    await expect(form.getByLabel(/^Importe/)).toHaveValue("45,00");
    await expect(form.getByTestId("category-picker").getByRole("button", { name: CATEGORY })).toHaveAttribute("aria-pressed", "true");
    await expect(form.getByLabel("Repetir")).toHaveValue("MONTH");
    const start = form.getByLabel("Primera fecha");
    firstDate = await start.inputValue();
    expect(firstDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // La primera fecha es la próxima pendiente: no se puede elegir una anterior.
    await expect(start).toHaveAttribute("min", firstDate);
    await expect(form.getByText("Las fechas anteriores ya tienen su gasto")).toBeVisible();
    await expect(form.getByRole("button", { name: /ticket/i })).toHaveCount(0);
    await form.getByRole("button", { name: "Cancelar" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/recurring$`));
    await expect(page.getByTestId("recurring-list").locator(`[data-series="${name}"]`)).toHaveAttribute("data-status", "ACTIVE");
  });

  await test.step("desde la lista: se corrige el importe y se guarda; la antigua pasa a «Terminados» y la nueva queda activa con el importe nuevo", async () => {
    await page.getByTestId("series-more").locator("summary").click();
    await page.getByRole("link", { name: `Terminar «${name}» y crear otra igual` }).click();
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Primera fecha")).toHaveValue(firstDate);
    await form.getByLabel(/^Importe/).fill("47,50");
    await form.getByRole("button", { name: "Terminar y crear la nueva" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/recurring$`));
    const live = page.getByTestId("recurring-list").locator(`[data-series="${name}"]`);
    await expect(live).toHaveCount(1);
    await expect(live).toHaveAttribute("data-status", "ACTIVE");
    await expect(live).toContainText(/47,50\s€/);
    const ended = page.getByTestId("recurring-ended").locator(`[data-series="${name}"]`);
    await expect(ended).toHaveCount(1);
    await expect(ended).toContainText(/45,00\s€/);
  });

  await test.step("no se ha creado ningún gasto: el de hoy sigue siendo el único", async () => {
    await tab(page, "Gastos").click();
    await expect(page.getByTestId("expenses-list").locator(`[data-expense="${name}"]`)).toHaveCount(1);
  });

  expect(problems).toEqual([]);
});

/** Crea por la API un gasto mensual de hoy y devuelve su serie. */
async function monthlySeries(page: Page, home: string, description: string, amountCents: number): Promise<{ id: string; nextRunDate: string }> {
  const api = `/api/v1/households/${home.slice("/h/".length)}/expenses`;
  const created = await page.request.post(`${api}/expenses`, { headers: { origin: new URL(page.url()).origin }, data: { description, amountCents, recurrence: { unit: "MONTH" } } });
  expect(created.status()).toBe(201);
  const { items } = (await (await page.request.get(`${api}/recurring`)).json()) as { items: { id: string; description: string; nextRunDate: string }[] };
  const series = items.find((item) => item.description === description);
  if (!series) throw new Error(`No hay ninguna serie «${description}»`);
  return series;
}

const liveSeries = (page: Page, name: string) => page.getByTestId("recurring-list").locator(`[data-series="${name}"]`);

test("RF-GAS-52 CA1 (web): editar una serie, ponerle fecha de fin, pausarla y reanudarla; el gasto ya creado no cambia", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Gestionar serie ${testInfo.project.name} ${testInfo.retry}`);
  const { nextRunDate } = await monthlySeries(page, home, "Gimnasio e2e", 3000);

  await test.step("desde el detalle del gasto: el formulario trae la serie y dice la próxima fecha, que no se cambia ahí", async () => {
    await page.goto(`${home}/expenses`);
    await page.getByTestId("expenses-list").locator('[data-expense="Gimnasio e2e"]').getByRole("link").first().click();
    await page.getByTestId("expense-edit-series").click();
    await expect(page.getByTestId("recurring-edit-intro")).toContainText("Los gastos ya creados no cambian. El próximo se creará el");
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Descripción")).toHaveValue("Gimnasio e2e");
    await expect(form.locator('input[type="date"]')).toHaveCount(1);
    await expect(page.getByTestId("recurring-edit-recreate")).toBeVisible();
  });

  await test.step("se cambian el importe y cada cuánto, y se pone una fecha de fin", async () => {
    const form = page.getByTestId("expense-form");
    await form.getByLabel(/^Importe/).fill("35");
    await form.getByLabel("Se repite cada").fill("2");
    await expect(form.getByTestId("series-rule-summary")).toContainText("Cada 2 meses. La próxima fecha no se mueve");
    // El día antes de la próxima fecha no vale.
    const before = new Date(`${nextRunDate}T00:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 1);
    await form.getByLabel("Fecha de fin").fill(before.toISOString().slice(0, 10));
    await expect(form.getByText("No puede ser anterior a la próxima fecha")).toBeVisible();
    await expect(form.getByRole("button", { name: "Guardar", exact: true })).toBeDisabled();
    await form.getByLabel("Fecha de fin").fill(nextRunDate);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/recurring$`));
    const series = liveSeries(page, "Gimnasio e2e");
    await expect(series).toContainText("Cada 2 meses");
    await expect(series).toContainText("Próximo:");
    await expect(series).toContainText("Hasta el");
    await expect(series).toContainText(/35,00\s€/);
  });

  await test.step("pausar avisa de que lo de la pausa no se recupera y quita la próxima fecha; reanudar la devuelve", async () => {
    const series = liveSeries(page, "Gimnasio e2e");
    await series.getByRole("button", { name: "Pausar «Gimnasio e2e»" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("tampoco se crearán después");
    await dialog.getByRole("button", { name: "Pausar" }).click();
    await expect(dialog).toBeHidden();
    await expect(series).toHaveAttribute("data-status", "PAUSED");
    await expect(series).not.toContainText("Próximo");
    await expect(series.getByTestId("series-status")).toContainText("no se crea ningún gasto hasta que la reanudes");
    await series.getByRole("button", { name: "Reanudar «Gimnasio e2e»" }).click();
    await expect(series).toHaveAttribute("data-status", "ACTIVE");
    await expect(series).toContainText("Próximo:");
  });

  await test.step("se quita la fecha de fin y el gasto de hoy sigue con su importe", async () => {
    await liveSeries(page, "Gimnasio e2e").getByRole("link", { name: "Editar «Gimnasio e2e»" }).click();
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Fecha de fin")).toHaveValue(nextRunDate);
    await form.getByRole("button", { name: "Quitar la fecha de fin" }).click();
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(liveSeries(page, "Gimnasio e2e")).toBeVisible();
    await expect(liveSeries(page, "Gimnasio e2e")).not.toContainText("Hasta el");
    await tab(page, "Gastos").click();
    const expense = page.getByTestId("expenses-list").locator('[data-expense="Gimnasio e2e"]');
    await expect(expense).toHaveCount(1);
    await expect(expense).toContainText(/30,00\s€/);
  });

  expect(problems).toEqual([]);
});

test("RF-GAS-52 (web): dos pestañas editan la misma serie; la segunda no pisa a la primera, conserva lo tecleado y puede volver a cargar", async ({ page, context }, testInfo) => {
  const home = await createHome(page, `Serie en conflicto ${testInfo.project.name} ${testInfo.retry}`);
  const { id } = await monthlySeries(page, home, "Internet e2e", 4000);
  const url = `${home}/expenses/recurring/${id}/edit`;
  const other = await context.newPage();
  await page.goto(url);
  await other.goto(url);
  await expect(page.getByTestId("expense-form").getByLabel("Descripción")).toHaveValue("Internet e2e");
  await expect(other.getByTestId("expense-form").getByLabel("Descripción")).toHaveValue("Internet e2e");

  const theirs = other.getByTestId("expense-form");
  await theirs.getByLabel("Descripción").fill("Internet y móvil");
  await theirs.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(liveSeries(other, "Internet y móvil")).toBeVisible();

  await page.bringToFront();
  const form = page.getByTestId("expense-form");
  await form.getByLabel(/^Importe/).fill("45");
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByTestId("expense-form-error")).toContainText("La serie ha cambiado");
  await expect(form.getByLabel(/^Importe/)).toHaveValue("45");
  await expect(form.getByLabel("Descripción")).toHaveValue("Internet e2e");

  await page.getByTestId("expense-reload").click();
  await expect(form.getByLabel("Descripción")).toHaveValue("Internet y móvil");
  await expect(page.getByTestId("expense-form-error")).toHaveCount(0);
  await form.getByLabel(/^Importe/).fill("45");
  await form.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(liveSeries(page, "Internet y móvil")).toContainText(/45,00\s€/);
  await other.close();
});

test("RF-GAS-50 CA1 (web): un presupuesto despliega quién ha gastado, con la parte y el importe de cada uno", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Quién gasta ${testInfo.project.name} ${testInfo.retry}`);
  const household = `/api/v1/households/${home.slice("/h/".length)}`;
  const headers = { origin: new URL(page.url()).origin };
  const { items: categories } = (await (await page.request.get(`${household}/expenses/categories`)).json()) as { items: { id: string; name: string }[] };
  const categoryId = categories.find((category) => category.name === CATEGORY)?.id;
  const { items: members } = (await (await page.request.get(`${household}/members`)).json()) as { items: { id: string; isSelf: boolean; displayName: string }[] };
  const self = members.find((member) => member.isSelf);
  const added = await page.request.post(`${household}/members`, { headers, data: { displayName: "Bruno" } });
  expect(added.ok()).toBe(true);
  const { id: brunoId } = (await added.json()) as { id: string };
  expect((await page.request.put(`${household}/expenses/budgets/${categoryId}`, { headers, data: { amountCents: 20000 } })).status()).toBe(200);
  const spent = await page.request.post(`${household}/expenses/expenses`, {
    headers,
    data: { description: "Compra", amountCents: 10000, categoryId, split: { strategy: "PERCENT", participants: [{ memberId: self?.id, value: 7500 }, { memberId: brunoId, value: 2500 }] } },
  });
  expect(spent.status()).toBe(201);

  await page.goto(`${home}/expenses/budgets`);
  const details = budget(page).getByTestId("budget-members");
  await expect(details.locator('[data-member="Bruno"]')).toBeHidden();
  await details.locator("summary").click();
  await expect(details.locator(`[data-member="${self?.displayName}"]`)).toContainText(/75\s%\s*75,00\s€/);
  await expect(details.locator('[data-member="Bruno"]')).toContainText(/25\s%\s*25,00\s€/);
  expect(problems).toEqual([]);
});
