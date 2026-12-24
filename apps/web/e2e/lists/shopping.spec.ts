import { expect, test, type Page } from "@playwright/test";
import { png } from "../support/images";
import { createHome } from "../support/nav";

// «Comprar mejor» (docs/spec/03-listas.md): modo compra, sugerencias, secciones, deseos, foto y pasillos del
// hogar, a 360 px, con un hogar NUEVO por prueba y proyecto. Lo que no es el objeto de la prueba se prepara por la API.

test.use({ viewport: { width: 360, height: 640 } });

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

async function post(page: Page, home: string, path: string, data: object): Promise<{ id: string; item?: { id: string } }> {
  const response = await page.request.post(`/api/v1/households/${home.slice("/h/".length)}/lists${path}`, { headers: { origin: new URL(page.url()).origin }, data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { id: string };
}

/** Crea una lista con sus elementos y devuelve la ruta de su detalle. */
async function prepare(page: Page, home: string, type: string, name: string, items: ReadonlyArray<Record<string, unknown>> = []): Promise<string> {
  const { id } = await post(page, home, "/lists", { name, type });
  for (const item of items) await post(page, home, `/lists/${id}/items`, item);
  return `${home}/lists/${id}`;
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

const item = (page: Page, name: string) => page.getByTestId("list-items").locator(`[data-item="${name}"]`);
const homeName = (label: string) => `${label} ${test.info().project.name} ${test.info().retry}`;

test("RF-LIS-19 CA1, CA3 y CA4 (web): el modo compra ocupa la pantalla, un toque en la fila marca, y al completar propone vaciar", async ({ page }) => {
  const home = await createHome(page, homeName("Modo compra"));
  const detail = await prepare(page, home, "SHOPPING", "Compra de Nochebuena", [
    { name: "Leche semidesnatada" },
    { name: "Yogures de limón" },
    { name: "Mantequilla sin sal" },
    { name: "Tomates pera", quantity: "1.5", unit: "kg", note: "Que estén maduros, para la ensalada de mañana" },
    { name: "Manzanas reineta" },
    { name: "Pan de centeno" },
    { name: "Pilas recargables" },
    { name: "Merluza en rodajas" },
    { name: "Detergente para lavadora con un nombre larguísimo que no cabe en una sola línea" },
  ]);
  await page.goto(detail);
  await expect(page.getByTestId("nav-bottom")).toBeVisible();
  await expect(item(page, "Pilas recargables")).toBeVisible();
  await page.getByRole("link", { name: "Modo compra" }).click();
  await expect(page).toHaveURL(`${detail}/shop`);

  const row = (name: string) => page.getByTestId("shop-item").filter({ hasText: name });
  const box = (name: string) => row(name).getByRole("checkbox");
  const progress = page.getByTestId("shop-progress");

  await test.step("RF-LIS-19: sin cabecera ni navegación, sin desbordar y con «Terminar» a la vista", async () => {
    await expect(progress).toHaveText("0 de 9");
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByTestId("nav-bottom")).toHaveCount(0);
    await expect(page.getByTestId("household-name")).toHaveCount(0);
    await expectNoOverflow(page);
    await expect(page.getByRole("link", { name: "Terminar" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel("Añadir elemento", { exact: true })).toBeInViewport({ ratio: 1 });
    for (const entry of await page.getByTestId("shop-item").all()) expect((await entry.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
  });

  await test.step("RF-LIS-19 CA1: tocar el borde de la fila marca, y lo marcado baja al final de su pasillo", async () => {
    const dairy = page.getByRole("region", { name: "Lácteos y huevos" });
    await expect(dairy.getByTestId("shop-item").first()).toHaveAttribute("data-item", "Leche semidesnatada");
    await row("Leche semidesnatada").click({ position: { x: 340, y: 6 } });
    await expect(box("Leche semidesnatada")).toBeChecked();
    await expect(progress).toHaveText("1 de 9");
    await expect(dairy.getByTestId("shop-item").last()).toHaveAttribute("data-item", "Leche semidesnatada");
    await row("Leche semidesnatada").click();
    await expect(box("Leche semidesnatada")).not.toBeChecked();
    await expect(progress).toHaveText("0 de 9");
  });

  await test.step("RF-LIS-19: la cabecera del pasillo se queda arriba al desplazarse", async () => {
    const list = page.getByTestId("shop-items");
    await list.evaluate((element) => element.scrollTo(0, 90));
    const heading = await page.getByRole("heading", { name: "Fruta y verdura" }).boundingBox();
    expect(Math.abs((heading?.y ?? 0) - ((await list.boundingBox())?.y ?? -100))).toBeLessThanOrEqual(1);
    await list.evaluate((element) => element.scrollTo(0, 0));
  });

  await test.step("RF-LIS-10 (modo compra): un fallo de red al marcar se dice y se revierte", async () => {
    await page.route("**/check", (route) => route.abort());
    await row("Yogures de limón").click();
    await expect(page.getByRole("alert")).toContainText("«Yogures de limón» sigue sin marcar");
    await expect(box("Yogures de limón")).not.toBeChecked();
    await expect(progress).toHaveText("0 de 9");
    await page.unroute("**/check");
    await page.context().setOffline(true);
    await row("Yogures de limón").click();
    await expect(page.getByTestId("shop-actions").getByRole("alert")).toContainText("«Yogures de limón» sigue sin marcar");
    await expect(box("Yogures de limón")).not.toBeChecked();
    // Añadir tampoco se queda a medias: se dice y lo escrito sigue en el campo.
    const field = page.getByLabel("Añadir elemento", { exact: true });
    await field.fill("Galletas de avena");
    await field.press("Enter");
    await expect(page.getByTestId("shop-actions").getByRole("alert")).not.toContainText("Yogures");
    await expect(field).toHaveValue("Galletas de avena");
    await expect(row("Galletas de avena")).toHaveCount(0);
    await field.fill("");
    await page.context().setOffline(false);
  });

  await test.step("RF-LIS-19: se añade desde el propio modo compra", async () => {
    const input = page.getByLabel("Añadir elemento", { exact: true });
    await input.fill("2 berenjenas");
    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(page.getByRole("region", { name: "Fruta y verdura" }).getByTestId("shop-item").filter({ hasText: "berenjenas" })).toContainText("2");
  });

  await test.step("RF-LIS-19 CA3: al completar se propone «Vaciar comprados», con confirmación", async () => {
    await expect(page.getByTestId("shop-complete")).toHaveCount(0);
    const names = await page.getByTestId("shop-item").evaluateAll((rows) => rows.map((element) => element.getAttribute("data-item") ?? ""));
    for (const name of names) {
      await row(name).click();
      await expect(box(name)).toBeChecked();
    }
    await expect(progress).toHaveText("10 de 10");
    await expect(page.getByTestId("shop-complete")).toContainText("Todo comprado");
    await page.getByRole("button", { name: "Vaciar comprados" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Se borran de la lista 10 artículos comprados.");
    await dialog.getByRole("button", { name: "Vaciar comprados" }).click();
    await expect(page.getByText("No hay nada que comprar.")).toBeVisible();
    await expect(page.getByTestId("shop-item")).toHaveCount(0);
  });

  await test.step("RF-LIS-20 CA1 (modo compra): las sugerencias salen encima del campo, sin quitar «Terminar» de la vista", async () => {
    await page.getByLabel("Añadir elemento", { exact: true }).pressSequentially("ma");
    const chips = page.getByTestId("suggestions");
    await expect(chips.getByRole("listitem")).toHaveCount(2);
    await expect(page.getByRole("link", { name: "Terminar" })).toBeInViewport({ ratio: 1 });
    await expectNoOverflow(page);
    await chips.getByRole("button", { name: "Añadir «Manzanas reineta»" }).click();
    await expect(page.getByRole("region", { name: "Fruta y verdura" }).getByTestId("shop-item")).toHaveAttribute("data-item", "Manzanas reineta");
  });

  await test.step("RF-LIS-19 CA4: «Escanear ticket» solo navega al alta de Gastos, sin datos de la lista", async () => {
    await page.getByRole("link", { name: "Escanear ticket" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses/new$`));
    await expect(page.locator("main")).not.toContainText("Compra de Nochebuena");
    await page.goBack();
    await page.getByRole("link", { name: "Terminar" }).click();
    await expect(page).toHaveURL(new RegExp(`${detail}$`));
    await expect(page.getByTestId("nav-bottom")).toBeVisible();
  });
});

test("RF-LIS-19 (web): una lista de otro tipo o archivada no ofrece el modo compra, y su dirección lleva al detalle", async ({ page }) => {
  const home = await createHome(page, homeName("Sin modo compra"));
  const todo = await prepare(page, home, "TODO", "Recados de la semana");
  await page.goto(`${todo}/shop`);
  await expect(page).toHaveURL(new RegExp(`${todo}$`));
  await expect(page.getByTestId("list-detail")).toBeVisible();
  await expect(page.getByRole("link", { name: "Modo compra" })).toHaveCount(0);

  const old = await prepare(page, home, "SHOPPING", "Compra del verano");
  await page.goto(old);
  await expect(page.getByRole("link", { name: "Modo compra" })).toBeVisible();
  await page.getByRole("button", { name: "Más acciones" }).click();
  await page.getByRole("button", { name: "Archivar" }).click();
  await expect(page.getByTestId("read-only-banner")).toBeVisible();
  await expect(page.getByRole("link", { name: "Modo compra" })).toHaveCount(0);
  await page.goto(`${old}/shop`);
  await expect(page).toHaveURL(new RegExp(`${old}$`));
});

test("RF-LIS-20 CA1, CA2 y CA5 (web): sugerencias al escribir, «Frecuentes» y «No sugerir más»", async ({ page }) => {
  const home = await createHome(page, homeName("Sugerencias"));
  await prepare(page, home, "SHOPPING", "Compra anterior", [
    { name: "Mermelada de higos", unit: "tarro", quantity: "1", aisleKey: "bakery" },
    { name: "Mermelada de higos" },
    { name: "Membrillo casero" },
    { name: "Aceitunas rellenas" },
  ]);
  const detail = await prepare(page, home, "SHOPPING", "Compra nueva");
  await page.goto(detail);
  const input = page.getByLabel("Añadir elemento", { exact: true });
  const chips = page.getByTestId("suggestions");

  await test.step("RF-LIS-20 CA1: al escribir salen las que casan; tocar una la añade con su unidad y su pasillo habituales y deja el foco en el campo", async () => {
    await input.pressSequentially("2 me");
    await expect(chips.getByRole("listitem")).toHaveCount(2);
    await expect(chips.getByRole("listitem").first()).toContainText("Mermelada de higos");
    const target = chips.getByRole("button", { name: "Añadir «Mermelada de higos»" });
    expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await target.click();
    await expect(input).toHaveValue("");
    await expect(input).toBeFocused();
    await expect(item(page, "Mermelada de higos")).toContainText("2 tarro");
    await expect(page.getByRole("region", { name: "Panadería" }).locator('[data-item="Mermelada de higos"]')).toBeVisible();
  });

  await test.step("RF-LIS-20 CA2: con el campo vacío, «Frecuentes» sin lo que ya está pendiente", async () => {
    await expect(chips).toHaveCount(0);
    await page.getByRole("button", { name: "Frecuentes" }).click();
    await expect(chips.locator('[data-suggestion="Aceitunas rellenas"]')).toBeVisible();
    await expect(chips.locator('[data-suggestion="Mermelada de higos"]')).toHaveCount(0);
    await expectNoOverflow(page);
    await chips.getByRole("button", { name: "Añadir «Aceitunas rellenas»" }).click();
    await expect(item(page, "Aceitunas rellenas")).toBeVisible();
    await expect(chips.locator('[data-suggestion="Aceitunas rellenas"]')).toHaveCount(0);
  });

  await test.step("RF-LIS-20 CA5: «No sugerir más», también con el teclado, pide confirmación y no vuelve a salir", async () => {
    await page.getByRole("button", { name: "No sugerir más «Membrillo casero»" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("dialog").getByRole("button", { name: "No sugerir más" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    const answered = page.waitForResponse((response) => response.url().includes("q=membri"));
    await input.pressSequentially("membri");
    expect((await answered).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "Añadir «Membrillo casero»" })).toHaveCount(0);
    // Sigue pudiéndose escribir a mano.
    await input.press("Enter");
    await expect(item(page, "membri")).toBeVisible();
  });
});

test("RF-LIS-24 CA1 (web): secciones: crear, añadir en una, mover, renombrar, reordenar y borrar sin perder los elementos", async ({ page }) => {
  const home = await createHome(page, homeName("Secciones"));
  await page.goto(await prepare(page, home, "PACKING", "Maleta de invierno", [{ name: "Pasaporte de Noa" }]));
  const headings = page.getByTestId("list-items").locator("h2");
  await expect(item(page, "Pasaporte de Noa")).toBeVisible();
  await expect(headings).toHaveCount(0);

  for (const name of ["Ropa de abrigo", "Documentación"]) {
    await page.getByRole("button", { name: "Nueva sección" }).click();
    await page.getByLabel("Nombre de la sección").fill(name);
    await page.getByRole("button", { name: "Crear sección" }).click();
    await expect(headings.filter({ hasText: name })).toBeVisible();
  }
  await expect(headings).toHaveText(["Sin sección", "Ropa de abrigo", "Documentación"]);

  await page.getByRole("button", { name: "Añadir a «Ropa de abrigo»" }).click();
  await expect(page.getByTestId("add-target")).toContainText("Se añade a «Ropa de abrigo»");
  const input = page.getByLabel("Añadir elemento", { exact: true });
  await expect(input).toBeFocused();
  await input.fill("Bufanda gris");
  await input.press("Enter");
  await expect(page.getByRole("region", { name: "Ropa de abrigo" }).locator('[data-item="Bufanda gris"]')).toBeVisible();

  await item(page, "Pasaporte de Noa").getByRole("button", { name: "Editar «Pasaporte de Noa»" }).click();
  await page.getByTestId("item-editor").getByLabel("Sección").selectOption({ label: "Documentación" });
  await page.getByTestId("item-editor").getByRole("button", { name: "Guardar" }).click();
  await expect(page.getByRole("region", { name: "Documentación" }).locator('[data-item="Pasaporte de Noa"]')).toBeVisible();
  await expect(headings).toHaveText(["Ropa de abrigo", "Documentación"]);

  await page.getByRole("button", { name: "Opciones de la sección «Documentación»" }).click();
  const editor = page.getByTestId("section-editor");
  await expectNoOverflow(page);
  await editor.scrollIntoViewIfNeeded();
  await editor.getByRole("button", { name: "Subir la sección «Documentación»" }).click();
  await expect(headings).toHaveText(["Documentación", "Ropa de abrigo"]);
  await editor.getByLabel("Nombre de la sección").fill("Papeles importantes");
  await editor.getByRole("button", { name: "Guardar nombre" }).click();
  await expect(headings).toHaveText(["Papeles importantes", "Ropa de abrigo"]);

  await page.getByRole("button", { name: "Opciones de la sección «Papeles importantes»" }).click();
  await editor.getByRole("button", { name: "Borrar sección" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Su elemento se queda en la lista, sin sección.");
  await dialog.getByRole("button", { name: "Borrar sección" }).click();
  await expect(headings).toHaveText(["Sin sección", "Ropa de abrigo"]);
  await expect(page.getByRole("region", { name: "Sin sección" }).locator('[data-item="Pasaporte de Noa"]')).toBeVisible();
});

test("RF-LIS-25 CA1 y CA3 (web): un deseo con enlace y precio, y la suma «Estimado» de lo pendiente", async ({ page }) => {
  const home = await createHome(page, homeName("Deseos"));
  await page.goto(await prepare(page, home, "WISHLIST", "Ideas para la casa", [{ name: "Lámpara de lectura" }, { name: "Alfombra del salón", estimatedPriceCents: 12_050 }]));
  const total = page.getByTestId("estimated-total");
  await expect(total).toHaveText(/^Estimado: 120,50\s€$/);

  await item(page, "Lámpara de lectura").getByRole("button", { name: "Editar «Lámpara de lectura»" }).click();
  const editor = page.getByTestId("item-editor");
  await editor.getByLabel("Enlace").fill("javascript:alert(document.domain)");
  await expect(editor.getByRole("alert")).toContainText("No es una dirección web válida");
  await expect(editor.getByRole("button", { name: "Guardar" })).toBeDisabled();
  await editor.getByLabel("Enlace").fill("https://tienda.example/lamparas/lectura?color=verde");
  await editor.getByLabel("Precio estimado (EUR)").fill("35,9");
  await editor.scrollIntoViewIfNeeded();
  await editor.getByRole("button", { name: "Guardar" }).click();
  await expect(editor).toHaveCount(0);

  const link = item(page, "Lámpara de lectura").getByRole("link");
  await expect(link).toHaveText("tienda.example");
  await expect(link).toHaveAttribute("href", "https://tienda.example/lamparas/lectura?color=verde");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(item(page, "Lámpara de lectura")).toContainText("35,90");
  await expect(total).toHaveText(/^Estimado: 156,40\s€$/);
  await expectNoOverflow(page);

  await item(page, "Alfombra del salón").getByRole("button", { name: "Marcar «Alfombra del salón»" }).click();
  await expect(total).toHaveText(/^Estimado: 35,90\s€$/);
});

test("RF-LIS-28 CA1 (web): la foto de un elemento se sube, se ve en la fila, se amplía, se cambia y se quita", async ({ page }) => {
  const home = await createHome(page, homeName("Fotos"));
  const detail = await prepare(page, home, "SHOPPING", "Compra con foto", [{ name: "Tornillos de cabeza hueca" }]);
  await page.goto(detail);
  const row = item(page, "Tornillos de cabeza hueca");
  const editor = page.getByTestId("item-editor");
  const thumb = row.getByTestId("item-photo");
  await row.getByRole("button", { name: "Editar «Tornillos de cabeza hueca»" }).click();
  await expect(editor.getByTestId("attachment-input")).toHaveAttribute("capture", "environment");
  await editor.getByTestId("attachment-input").setInputFiles({ name: "tornillos.png", mimeType: "image/png", buffer: png(120, 80, [20, 120, 200]) });
  await expect(thumb).toBeVisible();
  const first = await thumb.locator("img").getAttribute("src");
  await expect.poll(() => thumb.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expectNoOverflow(page);
  await editor.scrollIntoViewIfNeeded();

  await editor.getByTestId("attachment-input").setInputFiles({ name: "otros.png", mimeType: "image/png", buffer: png(90, 90, [200, 60, 20]) });
  await expect(thumb.locator("img")).not.toHaveAttribute("src", first ?? "");
  await editor.getByRole("button", { name: "Cancelar" }).click();

  await thumb.click();
  const viewer = page.getByRole("dialog", { name: "Foto de «Tornillos de cabeza hueca»" });
  await expect(viewer.getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  await page.goto(`${detail}/shop`);
  await expect(page.getByTestId("shop-item").locator("img")).toBeVisible();
  await page.goto(detail);
  await row.getByRole("button", { name: "Editar «Tornillos de cabeza hueca»" }).click();
  await editor.getByRole("button", { name: "Quitar foto" }).click();
  await expect(thumb).toHaveCount(0);
});

test("RF-LIS-27 CA1 y CA2 (web): el hogar ordena, oculta y crea sus pasillos, y las listas los siguen", async ({ page }) => {
  const home = await createHome(page, homeName("Pasillos"));
  const detail = await prepare(page, home, "SHOPPING", "Compra por pasillos", [{ name: "Leche de avena" }, { name: "Lechuga romana" }, { name: "Helado de turrón" }]);
  const headings = page.getByTestId("list-items").locator("h2");
  await page.goto(detail);
  await expect(headings).toHaveText(["Fruta y verdura", "Lácteos y huevos", "Congelados"]);

  await page.goto(`${home}/lists`);
  await page.getByRole("link", { name: "Pasillos del hogar" }).click();
  await expect(page).toHaveURL(new RegExp(`${home}/lists/settings/aisles$`));
  const aisle = (name: string) => page.locator(`[data-aisle="${name}"]`);
  await expect(page.getByTestId("aisle")).toHaveCount(9);
  await expectNoOverflow(page);

  await test.step("RF-LIS-27 CA1: reordenar y ocultar", async () => {
    await page.getByRole("button", { name: "Subir «Lácteos y huevos»" }).click();
    await expect(page.getByTestId("aisle").first()).toHaveAttribute("data-aisle", "Lácteos y huevos");
    await page.getByRole("switch", { name: "Mostrar «Congelados»" }).click();
    await expect(aisle("Congelados")).toContainText("Oculto");
  });

  await test.step("RF-LIS-27 CA1: el de sistema admite palabras clave, pero no otro nombre", async () => {
    await page.getByRole("button", { name: "Editar «Panadería»" }).click();
    const form = aisle("Panadería").getByTestId("aisle-form");
    await expect(form.getByLabel("Nombre", { exact: true })).toHaveCount(0);
    await form.getByLabel("Palabras clave").fill("tortitas, obleas");
    await form.getByRole("button", { name: "Guardar" }).click();
    await expect(form).toHaveCount(0);
  });

  await test.step("RF-LIS-27 CA1: uno propio con nombre, emoji y palabras clave", async () => {
    await page.getByRole("button", { name: "Nuevo pasillo" }).click();
    const form = page.getByTestId("aisle-form");
    await form.getByLabel("Nombre", { exact: true }).fill("Comida de mascotas");
    await form.getByLabel("Emoji (opcional)").fill("perro");
    await expect(form.getByRole("alert")).toHaveText("Tiene que ser un único emoji");
    await form.getByLabel("Emoji (opcional)").fill("🐶");
    await form.getByLabel("Palabras clave").fill("pienso, arena de gato");
    await form.scrollIntoViewIfNeeded();
    await form.getByRole("button", { name: "Crear pasillo" }).click();
    await expect(aisle("Comida de mascotas")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
  });

  await test.step("RF-LIS-27 CA2: la lista sigue el orden nuevo; lo de un pasillo oculto sale en «Sin pasillo» y conserva su valor", async () => {
    await page.goto(detail);
    const input = page.getByLabel("Añadir elemento", { exact: true });
    await input.fill("Pienso para Lúa");
    await input.press("Enter");
    await expect(page.getByRole("region", { name: "Comida de mascotas" }).locator('[data-item="Pienso para Lúa"]')).toBeVisible();
    await expect(headings).toHaveText(["Lácteos y huevos", "Fruta y verdura", "Comida de mascotas", "Sin pasillo"]);
    await expect(page.getByRole("region", { name: "Sin pasillo" }).locator('[data-item="Helado de turrón"]')).toBeVisible();
    await item(page, "Helado de turrón").getByRole("button", { name: "Editar «Helado de turrón»" }).click();
    await expect(page.getByTestId("item-editor").getByLabel("Pasillo")).toHaveValue("frozen");
    await expect(page.getByTestId("item-editor").getByLabel("Pasillo").locator("option:checked")).toContainText("Congelados (oculto)");
    await page.getByTestId("item-editor").getByRole("button", { name: "Cancelar" }).click();
  });

  await test.step("RF-LIS-27: borrar uno propio deja sus artículos en «Sin pasillo»", async () => {
    await page.goto(`${home}/lists/settings/aisles`);
    await page.getByRole("button", { name: "Editar «Comida de mascotas»" }).click();
    await page.getByRole("button", { name: "Borrar pasillo" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Borrar pasillo" }).click();
    await expect(aisle("Comida de mascotas")).toHaveCount(0);
    await page.goto(detail);
    await expect(page.getByRole("region", { name: "Sin pasillo" }).locator('[data-item="Pienso para Lúa"]')).toBeVisible();
  });
});
