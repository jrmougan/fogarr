import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";
import { createHome } from "../support/nav";

// Listas de extremo a extremo en la web, con la sesión de la administradora y un hogar NUEVO
// por prueba y proyecto (`chromium`, escritorio; `mobile`, Pixel 7).

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Crea una lista desde el índice y deja la página en su detalle. */
async function createList(page: Page, home: string, name: string, options: { type?: string; private?: boolean } = {}): Promise<string> {
  await page.goto(`${home}/lists`);
  await page.getByTestId("new-list").click();
  const form = page.getByTestId("list-form-create");
  await form.getByLabel("Nombre").fill(name);
  if (options.type) await form.getByLabel("Tipo").selectOption(options.type);
  if (options.private) await form.getByLabel("Quién la ve").selectOption("PRIVATE");
  await form.getByRole("button", { name: "Crear lista" }).click();
  await expect(page.getByTestId("list-detail").getByRole("heading", { level: 1 })).toHaveText(name);
  return new URL(page.url()).pathname;
}

const item = (page: Page, name: string) => page.getByTestId("list-items").locator(`[data-item="${name}"]`);

async function quickAdd(page: Page, text: string): Promise<void> {
  const input = page.getByLabel("Añadir elemento", { exact: true });
  await input.fill(text);
  await input.press("Enter");
  // El campo se vacía y conserva el foco para seguir añadiendo (RF-LIS-07 CA1).
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
}

test("RF-LIS-01, RF-LIS-03, RF-LIS-05, RF-LIS-07, RF-LIS-08, RF-LIS-09, RF-LIS-10, RF-LIS-11, RF-LIS-14 (web): crear una lista, añadir con cantidad, ver los pasillos, marcar y desmarcar, editar, borrar con «Deshacer», vaciar, archivar y borrar", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Listas ${testInfo.project.name} ${testInfo.retry}`);
  const listName = `Súper ${testInfo.project.name}`;
  let detail = "";

  await test.step("RF-LIS-06 CA3: el hogar nuevo ya trae «Compra», vacía; RF-LIS-01: con solo el nombre nace una lista de la compra", async () => {
    await page.goto(`${home}/lists`);
    const index = page.getByTestId("lists-index");
    await expect(index.locator("[data-list]")).toHaveCount(1);
    await expect(index.locator('[data-list="Compra"]')).toContainText("0 de 0");
    detail = await createList(page, home, listName);
    await expect(page.getByText("0 de 0 marcados")).toBeVisible();
  });

  await test.step("RF-LIS-07 CA2, RF-LIS-08, RF-LIS-14 CA2, CA5: la captura rápida reconoce la cantidad y el pasillo se asigna solo, con cabeceras por pasillo", async () => {
    await quickAdd(page, "2 leche");
    await quickAdd(page, "1,5 kg tomates");
    await quickAdd(page, "Pan");
    await quickAdd(page, "Regalo sorpresa");
    await expect(item(page, "leche")).toContainText("2");
    await expect(item(page, "tomates")).toContainText("1,5 kg");
    const sections = page.getByTestId("list-items").locator("section");
    await expect(sections.locator("h2")).toHaveText(["Fruta y verdura", "Lácteos y huevos", "Panadería", "Sin pasillo"]);
    await expect(page.getByRole("region", { name: "Lácteos y huevos" }).locator('[data-item="leche"]')).toBeVisible();
  });

  await test.step("RF-LIS-07 CA4: un pendiente con el mismo nombre avisa sin bloquear y deja añadirlo igualmente", async () => {
    const input = page.getByLabel("Añadir elemento", { exact: true });
    await input.fill("LECHE");
    await input.press("Enter");
    await expect(page.getByText("«leche» ya está en la lista")).toBeVisible();
    await page.getByRole("button", { name: "Añadir igualmente" }).click();
    await expect(page.getByTestId("list-items").locator('[data-item="LECHE"]')).toBeVisible();
  });

  await test.step("RF-LIS-10: marcar y desmarcar al instante; el marcado baja al final de su pasillo y se ve quién lo marcó", async () => {
    await item(page, "Pan").getByRole("button", { name: "Marcar «Pan»" }).click();
    await expect(item(page, "Pan")).toHaveAttribute("data-checked", "true");
    await expect(item(page, "Pan")).toContainText("Marcado por");
    await expect(page.getByText("1 de 5 marcados")).toBeVisible();
    await item(page, "Pan").getByRole("button", { name: "Desmarcar «Pan»" }).click();
    await expect(item(page, "Pan")).toHaveAttribute("data-checked", "false");
    await page.reload();
    await expect(item(page, "Pan")).toHaveAttribute("data-checked", "false");
    await item(page, "leche").getByRole("button", { name: "Marcar «leche»" }).click();
    await expect(item(page, "leche")).toHaveAttribute("data-checked", "true");
    // Los marcados van detrás de los pendientes de su pasillo.
    await expect(page.getByRole("region", { name: "Lácteos y huevos" }).getByTestId("list-item").last()).toHaveAttribute("data-item", "leche");
  });

  await test.step("RF-LIS-09 CA1: editar un elemento (nombre, nota y pasillo)", async () => {
    await item(page, "Regalo sorpresa").getByRole("button", { name: "Editar «Regalo sorpresa»" }).click();
    const editor = page.getByTestId("item-editor");
    await editor.getByLabel("Nombre").fill("Galletas");
    await editor.getByLabel("Nota").fill("de chocolate");
    await editor.getByLabel("Pasillo").selectOption("pantry");
    await editor.getByRole("button", { name: "Guardar" }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Despensa" }).locator('[data-item="Galletas"]')).toContainText("de chocolate");
  });

  await test.step("RF-LIS-09 CA2: borrar no pide confirmación y deja «Deshacer» 5 s; deshacer lo recupera y dejarlo pasar lo borra", async () => {
    await item(page, "Galletas").getByRole("button", { name: "Editar «Galletas»" }).click();
    await page.getByTestId("item-editor").getByRole("button", { name: "Borrar elemento" }).click();
    await expect(item(page, "Galletas")).toHaveCount(0);
    await page.getByTestId("undo-toast").getByRole("button", { name: "Deshacer" }).click();
    await expect(item(page, "Galletas")).toBeVisible();

    await item(page, "Galletas").getByRole("button", { name: "Editar «Galletas»" }).click();
    await page.getByTestId("item-editor").getByRole("button", { name: "Borrar elemento" }).click();
    await expect(page.getByTestId("undo-toast")).toBeVisible();
    await expect(page.getByTestId("undo-toast")).toHaveCount(0, { timeout: 10_000 });
    await page.reload();
    await expect(page.getByTestId("list-items").getByTestId("list-item")).toHaveCount(4);
    await expect(item(page, "Galletas")).toHaveCount(0);
  });

  await test.step("RF-LIS-11: «Vaciar marcados» pide confirmación con el número y borra los marcados", async () => {
    await page.getByRole("button", { name: "Más acciones" }).click();
    await page.getByRole("button", { name: "Vaciar marcados" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Se borra 1 elemento marcado.");
    await dialog.getByRole("button", { name: "Vaciar marcados" }).click();
    await expect(page.getByText("Se borró 1 elemento")).toBeVisible();
    await expect(item(page, "leche")).toHaveCount(0);
    await expect(page.getByTestId("list-items").getByTestId("list-item")).toHaveCount(3);
  });

  await test.step("RF-LIS-05: el índice enseña el progreso de la lista", async () => {
    await page.goto(`${home}/lists`);
    await expect(page.getByTestId("lists-index").locator(`[data-list="${listName}"]`)).toContainText("0 de 3");
  });

  await test.step("RF-LIS-03 CA2, RF-LIS-32 CA1: archivar la saca del índice y la deja de solo lectura; restaurarla la devuelve", async () => {
    await page.goto(detail);
    await page.getByRole("button", { name: "Más acciones" }).click();
    await page.getByRole("button", { name: "Archivar" }).click();
    await expect(page.getByTestId("read-only-banner")).toHaveText("Lista archivada: solo lectura");
    await expect(page.getByLabel("Añadir elemento", { exact: true })).toHaveCount(0);
    await expect(item(page, "Pan").getByRole("button", { name: "Marcar «Pan»" })).toBeDisabled();
    await page.goto(`${home}/lists`);
    await expect(page.getByTestId("lists-index").locator(`[data-list="${listName}"]`)).toHaveCount(0);
    await page.getByRole("link", { name: "Ver archivadas" }).click();
    await page.getByTestId("lists-archived").locator(`[data-list="${listName}"]`).getByRole("button", { name: "Restaurar" }).click();
    await expect(page.getByText("No hay listas archivadas")).toBeVisible();
    await page.goto(`${home}/lists`);
    await expect(page.getByTestId("lists-index").locator(`[data-list="${listName}"]`)).toBeVisible();
  });

  await test.step("RF-LIS-03 CA3: borrar la lista exige confirmación y vuelve al índice", async () => {
    await page.goto(detail);
    await page.getByRole("button", { name: "Más acciones" }).click();
    await page.getByRole("button", { name: "Borrar lista" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Se borra la lista con sus 3 elementos.");
    await dialog.getByRole("button", { name: "Borrar lista" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/lists$`));
    await expect(page.getByTestId("lists-index").locator(`[data-list="${listName}"]`)).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});

test("RF-LIS-12, RF-LIS-08 CA3 (web): en una lista de equipaje no hay unidad ni pasillos y «Desmarcar todo» reinicia la lista", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Equipaje ${testInfo.project.name} ${testInfo.retry}`);
  await createList(page, home, "Maleta", { type: "PACKING" });
  await quickAdd(page, "3 camisetas");
  await quickAdd(page, "2 kg ropa");
  await expect(item(page, "camisetas")).toContainText("3");
  // Sin unidad en este tipo: todo el texto es el nombre.
  await expect(item(page, "2 kg ropa")).toBeVisible();
  await expect(page.getByTestId("list-items").locator("h2")).toHaveCount(0);

  await item(page, "camisetas").getByRole("button", { name: "Marcar «camisetas»" }).click();
  await item(page, "2 kg ropa").getByRole("button", { name: "Marcar «2 kg ropa»" }).click();
  await expect(page.getByText("2 de 2 marcados")).toBeVisible();
  await page.getByRole("button", { name: "Más acciones" }).click();
  await expect(page.getByRole("button", { name: "Vaciar marcados" })).toHaveCount(0);
  await page.getByRole("button", { name: "Desmarcar todo" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Desmarcar todo" }).click();
  await expect(page.getByText("0 de 2 marcados")).toBeVisible();
  expect(problems).toEqual([]);
});

test("RF-LIS-02 (web): una lista privada solo la ve quien la crea; otro miembro del hogar no la ve en el índice y por su dirección recibe «no existe»", async ({ page, browser }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const home = await createHome(page, `Privadas ${unique}`);
  const shared = await createList(page, home, "Compra común");
  const secret = await createList(page, home, "Regalo de cumpleaños", { private: true });
  await expect(page.getByTestId("private-badge")).toBeVisible();
  await page.goto(`${home}/lists`);
  await expect(page.getByTestId("lists-index").locator('[data-list="Regalo de cumpleaños"]')).toContainText("Privada");

  // Una invitación de miembro y una segunda persona que se registra con ella.
  await page.goto(`${home}/settings/invites`);
  const form = page.getByTestId("invite-create");
  await form.getByLabel("Rol que tendrá").selectOption("MEMBER");
  await form.getByRole("button", { name: "Crear enlace" }).click();
  const link = await page.getByTestId("invite-link").inputValue();

  const context = await browser.newContext({ storageState: SIGNED_OUT });
  const visitor = await context.newPage();
  watch(visitor, problems);
  await visitor.goto(link);
  const register = visitor.getByTestId("register-form");
  await register.getByLabel("Tu nombre").fill(`Bruno ${testInfo.project.name}`);
  await register.getByLabel("Correo electrónico").fill(`bruno-${unique}@fogarr.test`);
  await register.getByLabel("Contraseña").fill("e2e-otra-contraseña-larga");
  await register.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(visitor).toHaveURL(new RegExp(`${home}$`));

  await visitor.goto(`${home}/lists`);
  await expect(visitor.getByTestId("lists-index").locator('[data-list="Compra común"]')).toBeVisible();
  await expect(visitor.getByTestId("lists-index").locator('[data-list="Regalo de cumpleaños"]')).toHaveCount(0);
  await expect(visitor.getByTestId("lists-home")).not.toContainText("Regalo");

  await visitor.goto(secret);
  await expect(visitor.getByTestId("list-not-found")).toContainText("Esa lista no existe o no la puedes ver");
  await expect(visitor.locator("body")).not.toContainText("Regalo de cumpleaños");

  // La lista común sí la usa: añade y marca.
  await visitor.goto(shared);
  await quickAdd(visitor, "Aceite");
  await item(visitor, "Aceite").getByRole("button", { name: "Marcar «Aceite»" }).click();
  await expect(item(visitor, "Aceite")).toHaveAttribute("data-checked", "true");
  // Y la propietaria lo ve al volver a la lista.
  await page.goto(shared);
  await expect(item(page, "Aceite")).toHaveAttribute("data-checked", "true");

  await context.close();
  expect(problems).toEqual([]);
});
