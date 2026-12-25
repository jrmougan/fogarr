import { expect, test, type Browser, type Page } from "@playwright/test";
import { createHome } from "../support/nav";
import { fillSignIn, ownPage } from "../support/person";

// «Organizar» (docs/spec/03-listas.md): listas para algunas personas, plantillas, fechas, repetición y volver a
// sugerir, a 360 px, con un hogar NUEVO por prueba y proyecto. Lo que no es el objeto de la prueba se prepara por la API.

// La zona del hogar es la del navegador, y `day` cuenta en esa.
test.use({ viewport: { width: 360, height: 640 }, timezoneId: "Europe/Madrid" });

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

async function post(page: Page, home: string, path: string, data: object): Promise<Record<string, unknown>> {
  const response = await page.request.post(`/api/v1/households/${home.slice("/h/".length)}${path}`, { headers: { origin: new URL(page.url()).origin }, data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Record<string, unknown>;
}

/** Crea una lista con sus elementos: la ruta de su detalle y los ids de los elementos. */
async function prepare(page: Page, home: string, type: string, name: string, items: ReadonlyArray<Record<string, unknown>> = []): Promise<{ detail: string; itemIds: string[] }> {
  const { id } = (await post(page, home, "/lists/lists", { name, type })) as { id: string };
  const itemIds: string[] = [];
  for (const entry of items) itemIds.push(((await post(page, home, `/lists/lists/${id}/items`, entry)) as { item: { id: string } }).item.id);
  return { detail: `${home}/lists/${id}`, itemIds };
}

/** Una persona NUEVA se une al hogar con una invitación y entra en su propio navegador, también a 360 px. */
async function joinAs(page: Page, browser: Browser, home: string, name: string, unique: string, ip: string): Promise<Page> {
  const { token } = (await post(page, home, "/invites", { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })) as { token: string };
  const person = { name, email: `${name.toLowerCase()}-${unique}@fogarr.test`, password: "e2e-contraseña-de-la-cuenta" };
  const registered = await page.request.post("/api/v1/register", { headers: { origin: new URL(page.url()).origin, "x-forwarded-for": ip }, data: { ...person, inviteToken: token } });
  expect(registered.status(), await registered.text()).toBe(202);
  const own = await ownPage(browser, ip, problems);
  await own.setViewportSize({ width: 360, height: 640 });
  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own).not.toHaveURL(/\/login/);
  return own;
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

async function fromMenu(page: Page, action: string): Promise<void> {
  await page.getByRole("button", { name: "Más acciones" }).click();
  await page.getByRole("button", { name: action, exact: true }).click();
}

const item = (page: Page, name: string) => page.getByTestId("list-items").locator(`[data-item="${name}"]`);
const names = (page: Page) => page.getByTestId("list-items").getByTestId("list-item").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-item")));
const homeName = (label: string) => `${label} ${test.info().project.name} ${test.info().retry}`;
/** «Hoy» del hogar de las pruebas (Europe/Madrid) más unos días, como fecha civil. */
const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date(Date.now() + offset * 24 * 60 * 60 * 1000));

test("RF-LIS-26 CA1 y CA2, RF-LIS-15 CA2 (web): una lista compartida con una persona la ve ella y no otra, hasta que se cambia", async ({ page, browser }, testInfo) => {
  test.slow();
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const base = (testInfo.project.name === "mobile" ? 230 : 220) + testInfo.retry * 2;
  const home = await createHome(page, homeName("Compartir"));
  const celia = await joinAs(page, browser, home, "Celia", unique, `198.51.100.${base}`);
  const mateo = await joinAs(page, browser, home, "Mateo", unique, `198.51.100.${base + 1}`);

  await page.goto(`${home}/lists`);
  await page.getByTestId("new-list").click();
  const form = page.getByTestId("list-form-create");
  await form.getByLabel("Nombre").fill("Cumpleaños de Mateo");
  await form.getByLabel("Tipo").selectOption("TODO");
  await form.getByLabel("Quién la ve").selectOption("RESTRICTED");
  await form.getByRole("checkbox", { name: "Celia" }).check();
  await expectNoOverflow(page);
  await form.getByRole("button", { name: "Crear lista" }).click();
  await expect(page.getByTestId("shared-badge")).toHaveText("Compartida con Celia");
  const detail = new URL(page.url()).pathname;

  await celia.goto(`${home}/lists`);
  await expect(celia.getByTestId("lists-index").locator('[data-list="Cumpleaños de Mateo"]')).toContainText("Compartida con Ana");
  await mateo.goto(`${home}/lists`);
  await expect(mateo.getByTestId("lists-index").locator('[data-list="Compra"]')).toBeVisible();
  await expect(mateo.locator("body")).not.toContainText("Cumpleaños de Mateo");
  await mateo.goto(detail);
  await expect(mateo.getByTestId("list-not-found")).toContainText("Esa lista no existe o no la puedes ver");

  await test.step("RF-LIS-15 CA2: solo se asigna a quien la ve", async () => {
    await page.getByLabel("Añadir elemento", { exact: true }).fill("Encargar la tarta de queso");
    await page.keyboard.press("Enter");
    await item(page, "Encargar la tarta de queso").getByRole("button", { name: /^Editar/ }).click();
    await expect(page.getByTestId("item-editor").getByLabel("Para").locator("option")).toHaveText(["Nadie", "Ana", "Celia"]);
    await page.getByTestId("item-editor").getByRole("button", { name: "Cancelar" }).click();
  });

  await test.step("RF-LIS-26 CA2: quien no la creó no puede cambiar a las personas; quien la creó, sí", async () => {
    await celia.goto(detail);
    await celia.getByRole("button", { name: "Más acciones" }).click();
    await expect(celia.getByRole("button", { name: "Quién está en la lista" })).toHaveCount(0);
    await fromMenu(page, "Quién está en la lista");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox", { name: "Celia" }).uncheck();
    await dialog.getByRole("checkbox", { name: "Mateo" }).check();
    await dialog.getByRole("button", { name: "Guardar" }).click();
    await expect(page.getByTestId("shared-badge")).toHaveText("Compartida con Mateo");
    await celia.goto(detail);
    await expect(celia.getByTestId("list-not-found")).toBeVisible();
    await mateo.goto(detail);
    await expect(item(mateo, "Encargar la tarta de queso")).toBeVisible();
  });

  await test.step("RF-LIS-26 CA3: quien está incluido solo puede abrirla a todo el hogar cuando quien la creó ya no está, y antes se le dice", async () => {
    await mateo.goto(`${home}/lists`);
    await mateo.getByTestId("new-list").click();
    const own = mateo.getByTestId("list-form-create");
    await own.getByLabel("Nombre").fill("Mudanza al ático");
    await own.getByLabel("Quién la ve").selectOption("RESTRICTED");
    await own.getByRole("checkbox", { name: "Celia" }).check();
    await own.getByRole("button", { name: "Crear lista" }).click();
    await expect(mateo.getByTestId("shared-badge")).toHaveText("Compartida con Celia");
    const shared = new URL(mateo.url()).pathname;

    const edit = celia.getByTestId("list-form-edit");
    await celia.goto(shared);
    await fromMenu(celia, "Editar lista");
    await expect(edit.getByTestId("visibility-fixed")).toContainText("Solo puede cambiarlo quien creó la lista");
    await expect(edit.getByLabel("Quién la ve")).toHaveCount(0);

    await page.goto(`${home}/settings/members`);
    await page.getByRole("button", { name: "Expulsar a Mateo" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Expulsar" }).click();
    await expect(page.getByTestId("members-former")).toContainText("Mateo");

    await celia.goto(shared);
    await fromMenu(celia, "Editar lista");
    await expect(edit.getByLabel("Quién la ve").locator("option")).toHaveText(["Todo el hogar", "Algunas personas"]);
    await expect(edit.getByTestId("visibility-opens")).toHaveCount(0);
    await edit.getByLabel("Quién la ve").selectOption("HOUSEHOLD");
    await expect(edit.getByTestId("visibility-opens")).toContainText("los verá todo el hogar");
    await expectNoOverflow(celia);
    await edit.getByRole("button", { name: "Guardar" }).click();
    await expect(celia.getByTestId("shared-badge")).toHaveCount(0);
    await page.goto(shared);
    await expect(page.getByRole("heading", { name: "Mudanza al ático" })).toBeVisible();
  });

  await celia.context().close();
  await mateo.context().close();
});

test("RF-LIS-21 CA1 a CA4 (web): una lista se guarda como plantilla, aplicarla dos veces no repite, y con ella empieza otra", async ({ page }) => {
  const home = await createHome(page, homeName("Plantillas"));
  const { detail } = await prepare(page, home, "PACKING", "Escapada a la sierra", [{ name: "Botas de monte" }, { name: "Cantimplora", quantity: "2" }]);
  await page.goto(detail);
  await fromMenu(page, "Guardar como plantilla");
  await page.getByRole("dialog").getByLabel("Nombre de la plantilla").fill("Montaña");
  await page.getByRole("dialog").getByRole("button", { name: "Guardar plantilla" }).click();
  await expect(page.getByText("Plantilla «Montaña» guardada")).toBeVisible();

  const other = await prepare(page, home, "PACKING", "Puente de mayo", [{ name: "cantimplora" }]);
  await page.goto(other.detail);
  const apply = async (result: string) => {
    await fromMenu(page, "Añadir desde plantilla");
    await expect(page.getByRole("dialog").getByLabel("Plantilla")).toHaveValue(/.+/);
    await page.getByRole("dialog").getByRole("button", { name: "Añadir a la lista" }).click();
    await expect(page.getByText(result, { exact: true })).toBeVisible();
  };
  await apply("1 añadido, 1 ya estaba");
  await apply("No se ha añadido nada, 2 ya estaban");
  await expect(page.getByTestId("list-items").getByTestId("list-item")).toHaveCount(2);

  await test.step("RF-LIS-21 CA4: se edita y se borra en su página", async () => {
    await page.goto(`${home}/lists`);
    await page.getByRole("link", { name: "Plantillas" }).click();
    await page.getByRole("button", { name: "Editar «Montaña»" }).click();
    await page.getByLabel("Añadir a la plantilla").fill("3 barritas de cereales");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Quitar «Botas de monte»" }).click();
    await expectNoOverflow(page);
    await page.getByRole("button", { name: "Guardar plantilla" }).click();
    await expect(page.getByTestId("template")).toContainText("Equipaje · 2 elementos");
  });

  await test.step("RF-LIS-21 CA2: una lista nueva empieza con sus elementos", async () => {
    await page.goto(`${home}/lists`);
    await page.getByTestId("new-list").click();
    const form = page.getByTestId("list-form-create");
    await form.getByLabel("Empezar desde una plantilla").selectOption({ label: "Montaña (Equipaje)" });
    await expect(form.getByLabel("Tipo")).toHaveValue("PACKING");
    await form.getByLabel("Nombre").fill("Refugio en febrero");
    await form.getByRole("button", { name: "Crear lista" }).click();
    await expect(page.getByTestId("list-items").getByTestId("list-item")).toHaveCount(2);
    await expect(item(page, "barritas de cereales")).toContainText("3");
  });

  await page.goto(`${home}/lists/templates`);
  await page.getByRole("button", { name: "Borrar «Montaña»" }).click();
  await expect(page.getByRole("dialog")).toContainText("quedan en pausa hasta que se elija otra");
  await page.getByRole("dialog").getByRole("button", { name: "Borrar plantilla" }).click();
  await expect(page.getByTestId("template")).toHaveCount(0);
});

test("RF-LIS-23 CA4 (web): una tarea con fecha: se añade, se ordena por fecha, avisa de la vencida y su enlace la señala en su lista", async ({ page }) => {
  const home = await createHome(page, homeName("Con fecha"));
  const { detail, itemIds } = await prepare(page, home, "TODO", "Gestiones de enero", [{ name: "Archivar facturas viejas" }, { name: "Renovar el carné de biblioteca", dueDate: day(-4) }]);
  await page.goto(detail);
  await expect(item(page, "Renovar el carné de biblioteca").getByTestId("item-due")).toContainText("Vencida");

  await page.getByRole("button", { name: "Poner fecha" }).click();
  await page.getByLabel("Fecha de lo que añadas ahora").fill(day(1));
  await page.getByLabel("Añadir elemento", { exact: true }).fill("Llamar a la gestoría");
  await page.getByLabel("Añadir elemento", { exact: true }).press("Enter");
  await expect(item(page, "Llamar a la gestoría").getByTestId("item-due")).toHaveText("Mañana");
  await page.getByRole("button", { name: "Por fecha" }).click();
  await expect.poll(() => names(page)).toEqual(["Renovar el carné de biblioteca", "Llamar a la gestoría", "Archivar facturas viejas"]);
  await expectNoOverflow(page);

  await item(page, "Renovar el carné de biblioteca").getByRole("button", { name: /^Editar/ }).click();
  await page.getByTestId("item-editor").getByLabel("Fecha").fill(day(0));
  await page.getByTestId("item-editor").getByRole("button", { name: "Guardar" }).click();
  await expect(item(page, "Renovar el carné de biblioteca").getByTestId("item-due")).toHaveText("Hoy");

  await test.step("RF-LIS-23: el enlace de su aviso abre la lista con la tarea señalada; el de una borrada, lo dice", async () => {
    await page.goto(`${home}/lists/items/${itemIds[1]}`);
    await expect(page).toHaveURL(`${detail}?item=${itemIds[1]}`);
    await expect(item(page, "Renovar el carné de biblioteca")).toHaveAttribute("aria-current", "true");
    await expect(item(page, "Renovar el carné de biblioteca")).toContainText("Es este");
    await expect(item(page, "Renovar el carné de biblioteca")).toBeInViewport();
    await page.goto(`${home}/lists/items/noexiste`);
    await expect(page.getByTestId("list-not-found")).toContainText("Esa lista no existe o no la puedes ver");
  });
});

test("RF-LIS-22 CA1, CA4 y CA5 (web): una lista se repite, se pausa, se queda sin plantilla y deja de repetirse", async ({ page }) => {
  const home = await createHome(page, homeName("Repetir"));
  const { detail } = await prepare(page, home, "TODO", "Limpieza del sábado", [{ name: "Pasar la mopa" }]);
  const { id: templateId } = (await post(page, home, "/lists/templates", { name: "Zafarrancho", type: "TODO", items: [{ name: "Limpiar cristales" }] })) as { id: string };
  await page.goto(detail);
  const line = page.getByTestId("recurrence-line");
  const dialog = page.getByRole("dialog");
  await fromMenu(page, "Repetir");
  await dialog.getByLabel("Cada", { exact: true }).fill("2");
  await dialog.getByLabel("Desde el día").fill("2040-01-07");
  await expect(dialog.getByTestId("recurrence-next")).toContainText("7 ene 2040, a las 06:00");
  await dialog.getByRole("button", { name: "Guardar repetición" }).click();
  await expect(line).toContainText("Se desmarca todo cada 2 semanas. Próxima vez: sáb, 7 ene 2040");
  await expectNoOverflow(page);

  await fromMenu(page, "Repetir");
  await dialog.getByRole("switch", { name: /En pausa/ }).check();
  await dialog.getByRole("button", { name: "Guardar repetición" }).click();
  await expect(line).toContainText("En pausa.");

  await fromMenu(page, "Repetir");
  await dialog.getByRole("radio", { name: "Añadir una plantilla" }).check();
  await dialog.getByLabel("Plantilla", { exact: true }).selectOption({ label: "Zafarrancho" });
  await dialog.getByRole("switch", { name: /En pausa/ }).uncheck();
  await dialog.getByRole("button", { name: "Guardar repetición" }).click();
  await expect(line).toContainText("Se añade la plantilla «Zafarrancho» cada 2 semanas.");
  const removed = await page.request.delete(`/api/v1/households/${home.slice("/h/".length)}/lists/templates/${templateId}`, { headers: { origin: new URL(page.url()).origin } });
  expect(removed.status()).toBe(200);
  await page.reload();
  await expect(line).toContainText("Se ha borrado la plantilla");
  await page.getByRole("button", { name: "Elige otra" }).click();
  await dialog.getByRole("button", { name: "Dejar de repetir" }).click();
  await expect(page.getByText("La lista ya no se repite")).toBeVisible();
  await expect(line).toHaveCount(0);
});

test("RF-LIS-20 CA5 (web): un artículo que se dejó de sugerir se vuelve a sugerir desde los ajustes de Listas", async ({ page }) => {
  const home = await createHome(page, homeName("Volver a sugerir"));
  await prepare(page, home, "SHOPPING", "Compra de otoño", [{ name: "Regaliz negro" }]);
  const { detail } = await prepare(page, home, "SHOPPING", "Compra de invierno");
  await page.goto(detail);
  await page.getByRole("button", { name: "Frecuentes" }).click();
  await page.getByRole("button", { name: "No sugerir más «Regaliz negro»" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "No sugerir más" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto(`${home}/lists`);
  await page.getByRole("link", { name: "Artículos que ya no se sugieren" }).click();
  await expectNoOverflow(page);
  await page.getByRole("button", { name: "Volver a sugerir «Regaliz negro»" }).click();
  await expect(page.getByText("No hay ninguno: se sugiere todo lo que usa el hogar.")).toBeVisible();
  await page.goto(detail);
  await page.getByRole("button", { name: "Frecuentes" }).click();
  await expect(page.getByTestId("suggestions").locator('[data-suggestion="Regaliz negro"]')).toBeVisible();
});

test("RF-LIS-30 CA1 (web): el widget enseña lo pendiente y «Asignado a mí»", async ({ page }) => {
  const home = await createHome(page, homeName("Widget de listas"));
  const widget = page.locator('[data-widget="lists.overview"]');
  await page.goto(home);
  await expect(widget).toContainText("Todo al día");
  const { items } = (await (await page.request.get(`/api/v1/households/${home.slice("/h/".length)}/members`)).json()) as { items: Array<{ id: string }> };
  await prepare(page, home, "TODO", "Recados del barrio", [{ name: "Recoger el paquete", assignedToMemberId: items[0]?.id }, { name: "Devolver el taladro" }]);
  await page.reload();
  await expect(widget.getByTestId("widget-lists")).toContainText("Recados del barrio");
  await expect(widget).toContainText("2 pendientes");
  await expect(widget.getByTestId("widget-lists-mine")).toHaveText("Asignado a mí: 1");
});
