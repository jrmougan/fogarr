import { expect, test, type Page } from "@playwright/test";
import { png } from "../support/images";
import { createHome } from "../support/nav";
import { openFilters } from "./filters";

// Ticket y OCR de extremo a extremo en la web (docs/spec/02-gastos.md, apartado 3.3), en
// escritorio (`chromium`) y en móvil (`mobile`). El servidor lee los tickets con el proveedor
// genérico `openai-compatible` apuntando al servidor local `support/fake-ocr-server.mjs`, que
// contesta el mismo ticket de tres líneas (salvo a la foto de 700 px de ancho de CE-04, que
// recibe el de diez): ninguna prueba llama a un proveedor real.

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Importe con el formato del idioma: «30,01 €» (con espacio duro) y signo menos en cualquiera de sus formas. */
const eur = (text: string) => new RegExp(`${text.replace("-", "[-−]")}\\s€`);

async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

test("RF-GAS-21, RF-GAS-24, RF-GAS-25, RF-GAS-26, RF-GAS-27, RF-GAS-06, RF-GAS-07 (web): subir la foto de un ticket, ver las líneas, asignarlas entre tres, guardar y ver el desglose", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Tickets ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Nico");
  await addManagedMember(page, home, "Lola");

  await page.goto(`${home}/expenses/new`);
  const form = page.getByTestId("expense-form");
  const receipt = form.getByTestId("receipt-section");
  const editor = form.getByTestId("split-editor");
  const ana = editor.locator('[data-member="Ana"]');
  const nico = editor.locator('[data-member="Nico"]');
  const lola = editor.locator('[data-member="Lola"]');

  await test.step("RF-GAS-21, RF-GAS-24: la foto se sube una vez, se lee y la propuesta no toca el formulario hasta aceptarla", async () => {
    await expect(receipt.getByTestId("receipt-scan")).toHaveText("Escanear ticket");
    await nico.getByRole("checkbox").check();
    await lola.getByRole("checkbox").check();
    const uploads: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && /\/attachments$/.test(new URL(request.url()).pathname)) uploads.push(request.url());
    });
    await receipt.getByTestId("receipt-camera").setInputFiles({ name: "ticket.png", mimeType: "image/png", buffer: png(600, 900, [240, 240, 235]) });

    const detected = receipt.getByTestId("receipt-detected");
    await expect(detected).toBeVisible();
    await expect(detected).toContainText("Ticket detectado");
    await expect(detected).toContainText("ULTRAMARINOS PACA");
    await expect(detected).toContainText("3 productos");
    await expect(detected).toContainText(eur("14,25"));
    await expect(detected.getByTestId("receipt-detected-lines").locator("li")).toHaveCount(3);
    expect(uploads).toHaveLength(1);
    // Nada rellenado todavía.
    await expect(form.getByLabel("Descripción", { exact: true })).toHaveValue("");
    await expect(receipt.getByTestId("receipt-line")).toHaveCount(0);

    await detected.getByTestId("receipt-use").click();
    await expect(form.getByLabel("Descripción", { exact: true })).toHaveValue("ULTRAMARINOS PACA");
    await expect(form.getByLabel(/^Importe/)).toHaveValue("14,25");
    await expect(form.getByTestId("category-auto")).toHaveText("Auto");
    await expect(receipt.getByTestId("receipt-line")).toHaveCount(3);
    await expect(receipt.getByTestId("receipt-image")).toBeVisible();
    await expect(form.getByLabel("Cómo se reparte")).toHaveValue("ITEMIZED");
  });

  await test.step("RF-GAS-26, RF-GAS-27: asignar una línea a una persona cambia la parte de cada uno; editar una línea deja la diferencia a la vista", async () => {
    // Todo común: un solo grupo, así que es lo mismo que a partes iguales (14,25 entre tres;
    // RF-GAS-26 CA6, anexo A.3). Repartiendo línea a línea, Ana pagaba 4,76.
    await expect(ana.getByTestId("split-part")).toHaveText(eur("4,75"));
    await expect(nico.getByTestId("split-part")).toHaveText(eur("4,75"));
    await receipt.getByRole("button", { name: "Asignar la línea 2 a Nico" }).click();
    await expect(receipt.getByTestId("receipt-footer")).toContainText(/Diferencia 0,00\s€/);

    // RF-GAS-26 CA5: selección múltiple y «Asignar a…» sobre la línea 1 (Ana y Lola).
    await receipt.getByLabel("Seleccionar la línea 1").check();
    const bulk = receipt.getByTestId("receipt-bulk");
    await bulk.getByTestId("receipt-bulk-choose").click();
    await bulk.getByRole("button", { name: "Ana", exact: true }).click();
    await bulk.getByRole("button", { name: "Lola", exact: true }).click();
    await bulk.getByTestId("receipt-bulk-apply").click();
    await expect(receipt.getByRole("button", { name: "Asignar la línea 1 a Lola" })).toHaveAttribute("aria-pressed", "true");
    // Anchoas (8,50) entre Ana y Lola; vermut (6,95) de Nico; el descuento común (−1,20) entre los tres.
    await expect(ana.getByTestId("split-part")).toHaveText(eur("3,85"));
    await expect(lola.getByTestId("split-part")).toHaveText(eur("3,85"));
    await expect(nico.getByTestId("split-part")).toHaveText(eur("6,55"));
  });

  await test.step("RF-GAS-06, RF-GAS-07: al guardar, el detalle enseña la imagen, el desglose y «Común / Solo X»; el filtro «Con ticket» lo encuentra", async () => {
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await openFilters(page);
    await page.getByTestId("filter-receipt").check();
    await expect(page).toHaveURL(/receipt=yes/);
    const row = page.getByTestId("expenses-list").locator('[data-expense="ULTRAMARINOS PACA"]');
    await expect(row).toContainText("Con ticket");
    await row.getByRole("link").click();

    const shown = page.getByTestId("expense-receipt");
    await expect(shown.getByTestId("expense-receipt-image").locator("img")).toBeVisible();
    await expect(shown.getByTestId("expense-receipt-image").locator("img")).toHaveJSProperty("complete", true);
    expect(await shown.getByTestId("expense-receipt-image").locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    const lines = shown.getByTestId("expense-receipt-lines").locator("li");
    await expect(lines).toHaveCount(3);
    await expect(lines.nth(0)).toContainText(/Solo (Ana, Lola|Lola, Ana)/);
    await expect(lines.nth(1)).toContainText("Solo Nico");
    await expect(lines.nth(2)).toContainText("Común");
    const summary = shown.getByTestId("expense-receipt-summary");
    await expect(summary).toContainText("Común");
    await expect(summary).toContainText(/Solo (Ana, Lola|Lola, Ana)/);
    await expect(summary).toContainText("Solo Nico");
    await expect(page.locator('[data-member="Ana"]').first()).toContainText(eur("3,85"));
    await expect(page.locator('[data-member="Lola"]').first()).toContainText(eur("3,85"));
    await expect(page.locator('[data-member="Nico"]').first()).toContainText(eur("6,55"));
  });

  expect(problems).toEqual([]);
});
