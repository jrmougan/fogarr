import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";
import { createHome } from "../support/nav";

// Exportación del hogar, en un hogar NUEVO por proyecto: la propietaria la pide, espera a que
// el trabajo del servidor la termine, descarga el ZIP y sigue el aviso de la bandeja; una
// persona con rol de miembro no tiene la sección.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-134: la propietaria prepara la exportación del hogar → la descarga como ZIP → el aviso de la bandeja lleva a ella", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const problems: string[] = [];
  watch(page, problems);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const home = await createHome(page, `Exportar ${unique}`);
  const status = page.getByTestId("export-status");

  await test.step("RF-NUC-134: la pestaña «Exportación» explica qué lleva el ZIP y deja pedirlo", async () => {
    await page.goto(`${home}/settings`);
    await page.getByRole("link", { name: "Exportación", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/settings/export$`));
    await expect(page.getByTestId("settings-export")).toContainText("Las listas privadas de otras personas");
    await expect(status).toHaveAttribute("data-status", "NONE");
    await page.getByRole("button", { name: "Preparar exportación" }).click();
    // Sin recargar: la pantalla sondea. Si la cola no la coge al momento, hay un pase cada minuto.
    await expect(status).toHaveAttribute("data-status", "READY", { timeout: 90_000 });
    await expect(page.getByTestId("export-incomplete")).toHaveCount(0);
  });

  await test.step("RF-NUC-134: la descarga es un ZIP con manifest.json y core.json", async () => {
    const downloading = page.waitForEvent("download");
    await page.getByTestId("export-download").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^fogarr-\d{4}-\d{2}-\d{2}\.zip$/);
    const zip = await readFile(await download.path());
    expect(zip.subarray(0, 4).toString("latin1")).toBe("PK\u0003\u0004");
    // Los nombres de las entradas van sin comprimir.
    for (const name of ["manifest.json", "core.json"]) expect(zip.includes(name), name).toBe(true);
  });

  await test.step("RF-NUC-134: preparar otra avisa de que sustituye a la actual; cancelar la conserva", async () => {
    await page.getByTestId("export-request").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("La exportación actual se borrará");
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(page.getByTestId("export-download")).toBeVisible();
  });

  await test.step("RF-NUC-134: la bandeja enseña el aviso y su enlace abre la exportación", async () => {
    await page.goto(`${home}/notifications`);
    const item = page.getByTestId("notifications-list").locator('[data-type="core.export.completed"]');
    await expect(item).toHaveCount(1);
    await item.getByRole("link", { name: "Tu exportación está lista" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/settings/export$`));
    await expect(page.getByTestId("export-download")).toBeVisible();
  });

  expect(problems).toEqual([]);
});

test("RF-NUC-134 (permiso): quien es miembro no ve la pestaña «Exportación» y su URL directa es «no encontrado»", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const origin = String(baseURL);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const household = `Sin exportar ${unique}`;
  const home = await createHome(page, household);
  await page.goto(`${home}/settings/invites`);
  await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
  const link = await page.getByTestId("invite-link").inputValue();

  // Con su propia IP: el registro tiene un límite por IP que comparten todas las pruebas.
  const ip = `198.51.100.${(testInfo.project.name === "mobile" ? 235 : 230) + testInfo.retry}`;
  const context = await browser.newContext({ baseURL: origin, storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const member = await context.newPage();
  watch(member, problems);
  await member.goto(link);
  const form = member.getByTestId("register-form");
  await form.getByLabel("Tu nombre").fill("Leo");
  await form.getByLabel("Correo electrónico").fill(`leo-export-${unique}@fogarr.test`);
  await form.getByLabel("Contraseña").fill("e2e-otra-contraseña-larga");
  await form.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(member.getByTestId("household-name")).toHaveText(household);

  await member.goto(`${home}/settings`);
  await expect(member.getByRole("link", { name: "Miembros", exact: true })).toBeVisible();
  await expect(member.getByRole("link", { name: "Exportación", exact: true })).toHaveCount(0);
  await member.goto(`${home}/settings/export`);
  await expect(member.getByTestId("not-found")).toBeVisible();
  await expect(member.getByTestId("settings-export")).toHaveCount(0);
  await context.close();
  expect(problems).toEqual([]);
});
