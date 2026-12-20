import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";

// Recorrido de la agenda de contactos en un hogar NUEVO por proyecto: desde «Más» → vacía →
// crear uno con teléfono, correo y web → su ficha abre la aplicación del sistema → editar →
// archivar (sale de la lista y vuelve con «Ver archivados») → desarchivar → borrar
// confirmando con el número de usos.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-165 (web), RF-NUC-166 (d, e) (web): crear, ver, editar, archivar y borrar un contacto de la agenda", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Contactos ${testInfo.project.name} ${testInfo.retry}`);
  const name = "Taller Hermanos Pérez";
  const items = page.getByTestId("contact-item");

  await test.step("RF-NUC-165 (web): desde la navegación, la agenda empieza vacía", async () => {
    await (await navLink(page, `${home}/contacts`)).click();
    await expect(page).toHaveURL(new RegExp(`${home}/contacts$`));
    await expect(page.getByTestId("contacts-empty")).toContainText("La agenda está vacía");
  });

  await test.step("RF-NUC-165 (a): crear uno con tipo, teléfono, correo y web abre su ficha", async () => {
    await page.getByTestId("contact-new").click();
    await page.getByLabel("Nombre").fill(name);
    await page.getByTestId("contact-form").getByText("Vehículos", { exact: true }).click();
    await page.getByLabel("Taller", { exact: true }).check();
    await page.getByLabel("Teléfono", { exact: true }).fill("+34 910 000 000");
    await page.getByLabel("Correo").fill("taller@example.com");
    await page.getByLabel("Web").fill("https://example.com/taller");
    await page.getByLabel("Favorito").check();
    await page.getByRole("button", { name: "Añadir contacto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/contacts/[0-9a-z]+$`));
    await expect(page.getByRole("heading", { level: 1 })).toContainText(name);
  });

  await test.step("RF-NUC-165 (f): teléfono, correo y web se abren con la aplicación del sistema", async () => {
    await expect(page.getByTestId("contact-phone")).toHaveAttribute("href", "tel:+34910000000");
    await expect(page.getByTestId("contact-email")).toHaveAttribute("href", "mailto:taller@example.com");
    await expect(page.getByTestId("contact-website")).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.getByTestId("contact-website")).toHaveAttribute("target", "_blank");
    await expect(page.getByTestId("contact-usages")).toContainText("No se usa en ninguna ficha");
  });

  await test.step("RF-NUC-165 (e): editar cambia solo lo tocado", async () => {
    await page.getByTestId("contact-edit").click();
    await page.getByLabel("Teléfono", { exact: true }).fill("911 111 111");
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByTestId("contact-phone")).toHaveText("911 111 111");
    await expect(page.getByTestId("contact-email")).toHaveText("taller@example.com");
  });

  await test.step("RF-NUC-165 (b): la lista marca el favorito, busca sin tildes y filtra por tipo", async () => {
    await page.getByRole("link", { name: "← Contactos" }).click();
    await expect(items).toHaveCount(1);
    await expect(items.first().getByTestId("contact-favorite")).toBeVisible();
    await page.getByLabel("Buscar").fill("perez");
    await expect(items).toHaveCount(1);
    await page.getByLabel("Buscar").fill("");
    await page.getByLabel("Tipo").selectOption("plumber");
    await expect(page.getByTestId("contacts-empty")).toBeVisible();
    await page.getByLabel("Tipo").selectOption("");
    await expect(items).toHaveCount(1);
  });

  await test.step("RF-NUC-165 (b): archivado sale de la lista y vuelve con «Ver archivados»", async () => {
    await items.first().getByRole("link", { name }).click();
    await page.getByTestId("contact-archive").click();
    await expect(page.getByTestId("contact-archived")).toBeVisible();
    await page.getByRole("link", { name: "← Contactos" }).click();
    await expect(page.getByTestId("contacts-empty")).toBeVisible();
    await page.getByLabel("Ver archivados").check();
    await expect(items.first()).toContainText("Archivado");
    await items.first().getByRole("link", { name }).click();
    await page.getByTestId("contact-unarchive").click();
    await expect(page.getByTestId("contact-archived")).toHaveCount(0);
  });

  await test.step("RF-NUC-166 (e): borrar confirma con el número de usos", async () => {
    await page.getByTestId("contact-remove").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("No se usa en ninguna ficha.");
    await dialog.getByRole("button", { name: "Borrar contacto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/contacts$`));
    await expect(page.getByTestId("contacts-empty")).toBeVisible();
  });

  expect(problems).toEqual([]);
});
