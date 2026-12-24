import { expect, test, type Page } from "@playwright/test";
import { createHome, hasBottomBar, openQuickActions, setModule } from "../support/nav";

// Botón «+» (RF-NUC-66) en un hogar NUEVO por prueba y proyecto: en `mobile` está en la barra inferior y
// en `chromium`, en la lateral. El servidor de estas pruebas lee tickets (proveedor falso), así que
// «Escanear ticket» sale. Necesita `pnpm db:seed` (categorías de Gastos).

const EXPENSE_ACTIONS = ["expenses.newExpense", "expenses.scanReceipt"];
const OTHER_ACTIONS = ["lists.addItem", "vehicles.newRefuel", "maintenance.newTask"];

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

const visibleButton = async (page: Page) => page.getByTestId((await hasBottomBar(page)) ? "nav-quick" : "nav-quick-sidebar");

/** Lo que ofrece la hoja, en orden; la deja cerrada. Espera a que se sepa si la instancia lee tickets. */
async function expectOffered(page: Page, ids: string[]): Promise<void> {
  const sheet = await openQuickActions(page);
  await expect.poll(() => sheet.locator("[data-action]").evaluateAll((links) => links.map((link) => link.getAttribute("data-action")))).toEqual(ids);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
}

async function choose(page: Page, id: string): Promise<void> {
  const sheet = await openQuickActions(page);
  await sheet.locator(`[data-action="${id}"]`).click();
  await expect(sheet).toBeHidden();
}

async function changeStatus(page: Page, home: string, open: () => Promise<void>, confirm: string): Promise<void> {
  await page.goto(`${home}/settings/danger`);
  await open();
  await page.getByRole("dialog").getByRole("button", { name: confirm }).click();
}

async function addVehicle(page: Page, home: string, data: { name: string; type: string }): Promise<string> {
  const reply = await page.request.post(`/api/v1${home.replace("/h/", "/households/")}/vehicles/vehicles`, { headers: { origin: new URL(page.url()).origin }, data });
  expect(reply.status()).toBe(201);
  return ((await reply.json()) as { id: string }).id;
}

test("RF-NUC-66 (web): desde el panel se abre y se usa cada acción, y la hoja se maneja con el teclado", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Acciones ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("RF-NUC-66: ofrece las de los módulos activos; Escape la cierra y devuelve el foco al botón", async () => {
    await expectOffered(page, [...EXPENSE_ACTIONS, ...OTHER_ACTIONS]);
    const button = await visibleButton(page);
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("quick-actions-sheet").getByRole("heading", { name: "¿Qué quieres añadir?" })).toBeVisible();
    await page.getByTestId("quick-actions-sheet").getByRole("button", { name: "Cerrar" }).click();
    await expect(button).toBeFocused();
  });

  await test.step("RF-NUC-66: «Nuevo gasto» lleva al alta y, al guardar, a Gastos", async () => {
    await choose(page, "expenses.newExpense");
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/new$`));
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Pan de molde");
    await form.getByLabel(/^Importe \(/).fill("2,10");
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await expect(page.getByText("Pan de molde").first()).toBeVisible();
  });

  await test.step("RF-NUC-66 (b): «Escanear ticket» deja el botón de la cámara a la vista y con el foco: basta un toque", async () => {
    await page.goto(home);
    await choose(page, "expenses.scanReceipt");
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/new\\?scan=1$`));
    const scan = page.getByTestId("receipt-scan");
    await expect(scan).toBeFocused();
    await expect(scan).toBeInViewport({ ratio: 1 });
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), scan.click()]);
    expect(chooser.isMultiple()).toBe(false);
  });

  await test.step("RF-NUC-66 (e): elegir otra vez «Escanear ticket» abre el selector, sin perder lo tecleado", async () => {
    const description = page.getByTestId("expense-form").getByLabel("Descripción");
    await description.fill("Cena");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), choose(page, "expenses.scanReceipt")]);
    expect(chooser.isMultiple()).toBe(false);
    await expect(page.getByTestId("receipt-scan")).toBeFocused();
    await expect(description).toHaveValue("Cena");
  });

  await test.step("RF-NUC-66: «Añadir a la lista» propone «Compra» y deja añadir varios seguidos", async () => {
    await page.goto(home);
    await choose(page, "lists.addItem");
    await expect(page).toHaveURL(new RegExp(`${home}/lists/add$`));
    const input = page.getByLabel("Añadir elemento", { exact: true });
    await expect(input).toBeFocused();
    await expect(page.getByLabel("Lista", { exact: true }).locator("option:checked")).toHaveText("Compra");
    for (const text of ["2 leche", "Tomates"]) {
      await input.fill(text);
      await input.press("Enter");
      await expect(input).toHaveValue("");
      await expect(input).toBeFocused();
    }
    await expect(page.getByTestId("add-to-list-added")).toContainText("«leche», añadido a «Compra»");
    await expect(page.getByTestId("add-to-list-added")).toContainText("«Tomates», añadido a «Compra»");
    // Otra vez la misma acción (RF-NUC-66 e): el foco vuelve al campo, con lo que hubiera escrito.
    await input.fill("Arroz");
    await choose(page, "lists.addItem");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Arroz");
    await page.getByTestId("add-to-list-open").click();
    await expect(page.getByTestId("list-items").locator('[data-item="leche"]')).toContainText("2");
    await expect(page.getByTestId("list-items").locator('[data-item="Tomates"]')).toBeVisible();
  });

  await test.step("RF-NUC-66: «Nueva tarea» lleva a su alta y, al guardar, a la tarea", async () => {
    await choose(page, "maintenance.newTask");
    await expect(page).toHaveURL(new RegExp(`${home}/maintenance/tasks/new$`));
    await page.getByTestId("task-blank").click();
    const form = page.getByTestId("task-form");
    await form.getByLabel("Título", { exact: true }).fill("Purgar radiadores");
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/maintenance/tasks/(?!new$)[0-9a-z]+$`));
    await expect(page.getByRole("heading", { name: "Purgar radiadores" })).toBeVisible();
  });

  expect(problems).toEqual([]);
});

test("RF-NUC-66, RF-LIS-19, RF-LIS-20, RF-LIS-24 (web): «Añadir a la lista» con frecuentes, secciones y modo compra", async ({ page }, testInfo) => {
  const home = await createHome(page, `Apuntar ${testInfo.project.name} ${testInfo.retry}`);
  const lists = `/api/v1${home.replace("/h/", "/households/")}/lists`;
  const headers = { origin: new URL(page.url()).origin };
  const create = async (path: string, data: Record<string, unknown>) => {
    const reply = await page.request.post(`${lists}${path}`, { headers, data });
    expect(reply.status(), await reply.text()).toBe(201);
    return (await reply.json()) as { id: string };
  };
  const packing = await create("/lists", { name: "Maleta", type: "PACKING" });
  await create(`/lists/${packing.id}/sections`, { name: "Aseo" });
  await create("/lists", { name: "Mercado", type: "SHOPPING" });

  await choose(page, "lists.addItem");
  const input = page.getByLabel("Añadir elemento", { exact: true });
  const list = page.getByLabel("Lista", { exact: true });
  const added = page.getByTestId("add-to-list-added");
  await list.selectOption({ label: "Compra" });
  await input.fill("2 leche");
  await input.press("Enter");
  await expect(added).toContainText("«leche», añadido a «Compra»");

  await test.step("RF-LIS-20: lo ya comprado se ofrece en otra lista de la compra", async () => {
    await list.selectOption({ label: "Mercado" });
    await page.getByRole("button", { name: "Frecuentes" }).click();
    await page.getByTestId("suggestions").getByRole("button", { name: /^Añadir.*leche/ }).click();
    await expect(added).toContainText("«leche», añadido a «Mercado»");
  });

  await test.step("RF-LIS-24: en una lista con secciones entra sin sección", async () => {
    await list.selectOption({ label: "Maleta" });
    await input.fill("Cargador");
    await input.press("Enter");
    await expect(added).toContainText("«Cargador», añadido a «Maleta»");
    await page.getByTestId("add-to-list-open").click();
    await expect(page.getByTestId("list-items").getByRole("region", { name: "Sin sección" }).locator('[data-item="Cargador"]')).toBeVisible();
  });

  await test.step("RF-LIS-19: lo añadido sale en el modo compra, que no lleva el botón «+»", async () => {
    await page.goto(`${home}/lists/add`);
    await list.selectOption({ label: "Compra" });
    await page.getByTestId("add-to-list-open").click();
    await expect(page.getByTestId("list-detail").getByRole("heading", { level: 1 })).toHaveText("Compra");
    await page.goto(`${new URL(page.url()).pathname}/shop`);
    await expect(page.getByTestId("shop-item")).toHaveText(/leche/);
    await expect(page.getByTestId("nav-quick")).toHaveCount(0);
    await expect(page.getByTestId("nav-quick-sidebar")).toHaveCount(0);
  });
});

test("RF-NUC-66 (web): «Nuevo repostaje» dice que falta un vehículo, con uno va a su alta sin estropear «atrás» y con varios deja elegir", async ({ page }, testInfo) => {
  const home = await createHome(page, `Repostar ${testInfo.project.name} ${testInfo.retry}`);
  await choose(page, "vehicles.newRefuel");
  await expect(page).toHaveURL(new RegExp(`${home}/vehicles/refuel$`));
  await expect(page.getByTestId("refuel-no-vehicle")).toBeVisible();
  await page.getByTestId("refuel-add-vehicle").click();
  await expect(page).toHaveURL(new RegExp(`${home}/vehicles/new$`));

  const car = await addVehicle(page, home, { name: "León", type: "CAR" });
  // Una bici no lleva repostajes: no cuenta.
  await addVehicle(page, home, { name: "Orbea", type: "BICYCLE" });
  await page.goto(home);
  await choose(page, "vehicles.newRefuel");
  await expect(page).toHaveURL(new RegExp(`${home}/vehicles/${car}/refuels/new$`));
  await expect(page.getByTestId("refuel-form")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${home}$`));
  await expect(page.getByTestId("dashboard")).toBeVisible();

  const van = await addVehicle(page, home, { name: "Berlingo", type: "VAN" });
  await page.reload();
  await choose(page, "vehicles.newRefuel");
  const vehicles = page.getByTestId("refuel-vehicles");
  await expect(vehicles.getByRole("link")).toHaveCount(2);
  await vehicles.locator('[data-vehicle="Berlingo"]').click();
  await expect(page).toHaveURL(new RegExp(`${home}/vehicles/${van}/refuels/new$`));
});

test("RF-NUC-66 (a) y (c), RF-NUC-59 (web): cambia con los módulos y con el estado del hogar; «Módulos» enlaza a los ajustes de cada uno", async ({ page }, testInfo) => {
  const home = await createHome(page, `Estados ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("RF-NUC-59: el enlace lleva a los ajustes del módulo y desaparece al desactivarlo", async () => {
    await page.goto(`${home}/settings/modules`);
    await page.getByRole("main").getByRole("link", { name: "Ajustes de Vehículos" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/vehicles/settings$`));
    await setModule(page, home, /Vehículos/, false);
    await expect(page.getByRole("main").getByRole("link", { name: "Ajustes de Vehículos" })).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("link", { name: "Ajustes de Gastos" })).toBeVisible();
  });

  await test.step("RF-NUC-66 (a): un módulo desactivado no ofrece nada", async () => {
    await expectOffered(page, [...EXPENSE_ACTIONS, "lists.addItem", "maintenance.newTask"]);
  });

  await test.step("RF-NUC-66 (a): saldando cuentas no se ofrecen gastos", async () => {
    await changeStatus(page, home, () => page.getByTestId("household-settle").click(), "Pasar a «Saldando cuentas»");
    await expect(page.getByTestId("settling-notice")).toBeVisible();
    await expectOffered(page, ["lists.addItem", "maintenance.newTask"]);
  });

  await test.step("RF-NUC-66 (c): con el hogar archivado no hay botón, y la navegación sigue", async () => {
    await changeStatus(page, home, () => page.getByRole("button", { name: "Archivar" }).click(), "Archivar");
    await expect(page.getByTestId("archived-notice")).toBeVisible();
    await expect(page.getByTestId("nav-quick")).toHaveCount(0);
    await expect(page.getByTestId("nav-quick-sidebar")).toHaveCount(0);
    await expect(page.getByTestId((await hasBottomBar(page)) ? "nav-more" : "nav-sidebar")).toBeVisible();
    // Ni entrando por la URL se ofrece el alta. Sin permiso en un hogar archivado, la ruta no existe.
    for (const path of ["/lists/add", "/vehicles/refuel"]) {
      await page.goto(`${home}${path}`);
      await expect(page.getByTestId("not-found"), path).toBeVisible();
    }
  });
});

test("RF-NUC-66 (d), RNF-NUC-09 (web): a 360 px el botón cabe en la barra, mide 44 px o más y no tapa nada", async ({ page }, testInfo) => {
  const width = 360;
  await page.setViewportSize({ width, height: 740 });
  const home = await createHome(page, `Estrecho ${testInfo.project.name} ${testInfo.retry}`);
  const bar = page.getByTestId("nav-bottom");
  const quick = page.getByTestId("nav-quick");

  const boxes = [];
  for (const control of await bar.locator("a, button").all()) {
    const box = await control.boundingBox();
    if (!box) throw new Error("un control de la barra no se ve");
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    boxes.push(box);
  }
  // «Inicio», tres módulos, «+» y «Más»: uno al lado de otro, sin pisarse ni salirse.
  expect(boxes).toHaveLength(6);
  boxes.reduce((previous, box) => {
    expect(box.x).toBeGreaterThanOrEqual(previous.x + previous.width - 1);
    return box;
  });
  expect((boxes.at(-1)?.x ?? 0) + (boxes.at(-1)?.width ?? 0)).toBeLessThanOrEqual(width);
  // Todo el botón está dentro de la barra: no flota sobre el contenido.
  const barBox = await bar.boundingBox();
  const quickBox = await quick.boundingBox();
  expect(barBox && quickBox && quickBox.y >= barBox.y && quickBox.y + quickBox.height <= barBox.y + barBox.height).toBe(true);

  await addVehicle(page, home, { name: "León", type: "CAR" });
  await addVehicle(page, home, { name: "Berlingo", type: "VAN" });
  for (const path of ["", "/expenses", "/expenses/new?scan=1", "/lists/add", "/vehicles/refuel", "/maintenance/tasks/new", "/settings/modules"]) {
    await page.goto(`${home}${path}`);
    const last = page.getByRole("main").locator("a:visible, button:visible").last();
    await expect(last).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(width);
    // Al final de la página, lo último que se puede pulsar queda por encima de la barra.
    await expect
      .poll(async () => {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const [end, top] = [await last.boundingBox(), await bar.boundingBox()];
        return end !== null && top !== null && end.y + end.height <= top.y;
      }, path)
      .toBe(true);
  }

  const sheet = await openQuickActions(page);
  await expect(sheet.locator("[data-action]")).toHaveCount(EXPENSE_ACTIONS.length + OTHER_ACTIONS.length);
  for (const action of await sheet.locator("[data-action]").all()) expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
});
