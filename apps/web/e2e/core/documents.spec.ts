import { expect, test, type Page } from "@playwright/test";
import { png } from "../support/images";
import { createHome, navLink } from "../support/nav";

// Recorrido del archivador en un hogar NUEVO por proyecto: desde «Más» → vacío → alta de una
// póliza con emisor creado en línea desde el selector, caducidad próxima, una foto y un PDF →
// se abre (`?open=`) con su galería → «Caduca pronto» → su recordatorio de caducidad → el
// emisor dice dónde se usa → archivar → borrar.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** «Hoy» + `days` en la zona del navegador, que es la que toma el hogar al crearse. */
async function dayFromToday(page: Page, days: number): Promise<string> {
  const today = await page.evaluate(() => new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Un PDF mínimo de verdad (el servidor decide el tipo por el contenido). */
function pdf(): Buffer {
  const body = "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n";
  return Buffer.from(body, "latin1");
}

test("RF-NUC-76 (web), RF-NUC-75 (web), RF-NUC-73 (<AttachmentGallery> en la web), RF-NUC-166 (a, b, d) (web): archivar un documento con emisor, caducidad, foto y PDF", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Documentos ${testInfo.project.name} ${testInfo.retry}`);
  const title = "Póliza del hogar";
  const issuer = "Seguros Atlántico";
  const entry = page.locator(`[data-testid="archive-entry"][data-document="${title}"]`);
  const detail = page.getByTestId("document-detail");

  await test.step("RF-NUC-76 (web): desde la navegación, el archivador empieza vacío", async () => {
    await (await navLink(page, `${home}/documents`)).click();
    await expect(page).toHaveURL(new RegExp(`${home}/documents$`));
    await expect(page.getByTestId("documents-empty")).toContainText("El archivador está vacío");
  });

  await test.step("RF-NUC-76 (a), RF-NUC-166 (a, b): alta con emisor nuevo desde el selector, caducidad y dos ficheros", async () => {
    await page.getByTestId("document-new").click();
    const form = page.getByTestId("document-form");
    await form.getByLabel("Título").fill(title);
    await form.getByLabel("Tipo").selectOption("policy");
    await form.getByLabel("Número").fill("POL-2027-001");
    await form.getByTestId("contact-picker-open").click();
    await form.getByLabel("Buscar en la agenda").fill(issuer);
    await form.getByTestId("contact-picker-new").click();
    // Una póliza propone aseguradoras: el tipo ya viene marcado.
    await expect(form.getByLabel("Aseguradora")).toBeChecked();
    await expect(form.getByLabel("Nombre", { exact: true })).toHaveValue(issuer);
    await form.getByRole("button", { name: "Añadir contacto" }).click();
    await expect(form.getByTestId("contact-picker-value")).toHaveText(issuer);
    await form.getByLabel("Fecha de caducidad").fill(await dayFromToday(page, 10));
    const input = form.getByTestId("attachment-input");
    await input.setInputFiles({ name: "portada.png", mimeType: "image/png", buffer: png(40, 30, [200, 30, 30]) });
    await expect(form.getByTestId("document-form-files")).toContainText("portada.png");
    await input.setInputFiles({ name: "condiciones.pdf", mimeType: "application/pdf", buffer: pdf() });
    await expect(form.getByTestId("document-form-files")).toContainText("condiciones.pdf");
    await form.getByRole("button", { name: "Guardar documento" }).click();
    await expect(page).toHaveURL(/[?&]open=[0-9a-z]+/);
  });

  await test.step("RF-NUC-73 (web): el documento abierto enseña la foto y el PDF", async () => {
    await expect(detail.getByRole("heading", { name: new RegExp(title) })).toBeVisible();
    await expect(detail.getByTestId("document-expiry")).toContainText("Caduca el");
    await expect(detail.getByRole("link", { name: issuer })).toBeVisible();
    const items = detail.getByTestId("attachment-gallery-item");
    await expect(items).toHaveCount(2);
    // La miniatura la sirve la API de verdad (WebP), con la sesión del navegador.
    const thumb = detail.locator('[data-kind="image"] img');
    await expect.poll(() => thumb.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
    await expect(detail.getByTestId("attachment-gallery-file")).toHaveAttribute("target", "_blank");
    await detail.getByRole("button", { name: /a tamaño completo/ }).click();
    await expect(page.getByTestId("attachment-viewer").getByRole("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await detail.getByTestId("document-close").click();
    await expect(page).toHaveURL(new RegExp(`${home}/documents$`));
  });

  await test.step("RF-NUC-76 (d): «Caduca pronto» y la búsqueda por número lo encuentran", async () => {
    await expect(entry.getByTestId("document-expiry")).toHaveAttribute("data-state", "soon");
    await page.getByLabel("Caduca pronto").check();
    await expect(entry).toBeVisible();
    await page.getByLabel("Caduca pronto").uncheck();
    await page.getByLabel("Buscar").fill("pol-2027");
    await expect(entry).toBeVisible();
    await page.getByLabel("Buscar").fill("nada parecido");
    await expect(page.getByTestId("documents-empty")).toBeVisible();
    await page.getByLabel("Buscar").fill("");
  });

  await test.step("RF-NUC-75 (b): la caducidad crea su recordatorio", async () => {
    await page.goto(`${home}/reminders`);
    await expect(page.getByTestId("reminder-item").filter({ hasText: `Caduca «${title}»` })).toBeVisible();
  });

  await test.step("RF-NUC-166 (d): la ficha del emisor dice dónde se usa y enlaza al documento", async () => {
    await page.goto(`${home}/contacts`);
    await page.getByTestId("contact-item").getByRole("link", { name: issuer }).click();
    const usages = page.getByTestId("contact-usages");
    await expect(usages.getByRole("heading", { name: "Documentos" })).toBeVisible();
    await usages.getByRole("link", { name: title }).click();
    await expect(page).toHaveURL(/\/documents\?open=/);
    await expect(detail.getByRole("heading", { name: new RegExp(title) })).toBeVisible();
  });

  await test.step("RF-NUC-76 (d, g): archivado no sale salvo que se pida; borrar pide confirmación", async () => {
    await detail.getByTestId("document-archive").click();
    await expect(detail.getByTestId("document-archived")).toBeVisible();
    await detail.getByTestId("document-close").click();
    await expect(page.getByTestId("documents-empty")).toBeVisible();
    await page.getByLabel("Ver archivados").check();
    await entry.getByTestId("archive-open").click();
    await detail.getByTestId("document-remove").click();
    await page.getByRole("dialog").getByRole("button", { name: "Borrar documento" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/documents$`));
    await expect(page.getByTestId("documents-empty")).toBeVisible();
  });

  expect(problems).toEqual([]);
});
