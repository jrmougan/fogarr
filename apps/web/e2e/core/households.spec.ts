import { expect, test } from "@playwright/test";
import { ADMIN } from "../support/account";
import { closeMore, expectNoNavLink, moduleNav, navLink, openSettings } from "../support/nav";

// Recorrido de hogares con la sesión del administrador: cambiar de hogar → crear un hogar
// → desactivar y activar un módulo → ajustes (datos, miembros, archivar y reabrir). Todo
// ocurre en un hogar NUEVO con nombre propio de cada proyecto: no toca el del asistente,
// que usan en paralelo las demás pruebas.

test("RF-NUC-23 (hogares del usuario y último hogar), RF-NUC-56: cambiar de hogar → crear hogar → desactivar y activar un módulo → ajustes", async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const name = `Piso ${testInfo.project.name} ${testInfo.retry}`;
  const nav = moduleNav(page);

  await test.step("RF-NUC-23 (hogares del usuario y último hogar): el selector lista mis hogares y cambia de uno a otro; `/` recuerda el último", async () => {
    await page.goto("/");
    await expect(page.getByTestId("household-name")).toHaveText(ADMIN.household);
    await page.getByRole("link", { name: "Cambiar de hogar" }).click();
    await expect(page).toHaveURL(/\/households$/);
    const active = page.getByTestId("households-active");
    await expect(active.getByRole("link", { name: new RegExp(ADMIN.household) })).toContainText("Propietario");
    await active.getByRole("link", { name: /^Personal/ }).click();
    await expect(page).toHaveURL(/\/h\/[0-9a-z]+$/);
    await expect(page.getByTestId("household-name")).toHaveText("Personal");
    // El hogar personal nace solo con Gastos y Listas.
    await expect(nav.locator('a[data-module][data-placement="primary"]')).toHaveCount(2);
    await page.goto("/");
    await expect(page.getByTestId("household-name")).toHaveText("Personal");
  });

  let home = "";
  await test.step("RF-NUC-21 (alta; sin evento ni efímeros): crear un hogar deja dentro de él, como propietario, con los módulos por defecto", async () => {
    await page.getByRole("link", { name: "Cambiar de hogar" }).click();
    await page.getByRole("link", { name: "Crear hogar" }).click();
    await expect(page).toHaveURL(/\/households\/new$/);
    await page.getByLabel("Nombre del hogar").fill(name);
    await expect(page.getByLabel("Tipo de hogar")).toHaveValue("HOME");
    await page.getByRole("button", { name: "Crear hogar" }).click();
    await expect(page).toHaveURL(/\/h\/[0-9a-z]+$/);
    await expect(page.getByTestId("household-name")).toHaveText(name);
    await expect(page.getByTestId("dashboard")).toBeVisible();
    home = new URL(page.url()).pathname;
    for (const module of ["expenses", "lists", "pets", "vehicles", "maintenance"]) {
      await expect(await navLink(page, `${home}/${module}`)).toBeVisible();
    }
    await closeMore(page);
  });

  await test.step("RF-NUC-58 (API, navegación y datos): desactivar un módulo pide confirmación y lo quita de la navegación y de las rutas", async () => {
    await openSettings(page);
    await expect(page).toHaveURL(new RegExp(`${home}/settings$`));
    await page.getByRole("link", { name: "Módulos", exact: true }).click();
    const pets = page.getByRole("switch", { name: /Mascotas/ });
    await expect(pets).toBeChecked();
    await pets.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("¿Desactivar Mascotas?");
    await expect(dialog).toContainText("Sus datos se conservan");
    // Cancelar no cambia nada.
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(pets).toBeChecked();
    await pets.click();
    await dialog.getByRole("button", { name: "Desactivar" }).click();
    await expect(pets).not.toBeChecked();
    await expectNoNavLink(page, `${home}/pets`);
    await page.goto(`${home}/pets`);
    await expect(page.getByTestId("not-found")).toBeVisible();
  });

  await test.step("RF-NUC-57 (estado, lifecycle y API; sin evento): activarlo de nuevo lo devuelve sin recargar la página", async () => {
    await page.goto(`${home}/settings/modules`);
    const pets = page.getByRole("switch", { name: /Mascotas/ });
    await expect(pets).not.toBeChecked();
    await pets.click();
    await expect(pets).toBeChecked();
    await expect(nav.locator(`a[href="${home}/pets"]`)).toBeVisible();
    await nav.locator(`a[href="${home}/pets"]`).click();
    await expect(page.getByTestId("module-pets")).toBeVisible();
  });

  await test.step("RF-NUC-24 (sin moneda): cambiar el nombre del hogar se ve en la cabecera", async () => {
    await openSettings(page);
    await page.getByLabel("Nombre del hogar").fill(`${name} bis`);
    await page.getByRole("button", { name: "Guardar" }).click();
    await expect(page.getByTestId("settings-saved")).toBeVisible();
    await expect(page.getByTestId("household-name")).toHaveText(`${name} bis`);
  });

  await test.step("RF-NUC-30 (lista y orden; sin correo) y RF-NUC-32 (nombre y rol): la lista de miembros me muestra como propietario y admite un miembro sin cuenta", async () => {
    await page.getByRole("link", { name: "Miembros", exact: true }).click();
    const members = page.getByTestId("members-active");
    await expect(members.locator("li")).toHaveCount(1);
    await expect(members).toContainText(ADMIN.name);
    await expect(members).toContainText("Propietario");
    await page.getByTestId("member-add").getByLabel("Nombre").fill("Nico");
    await page.getByTestId("member-add").getByRole("button", { name: "Añadir" }).click();
    await expect(members.locator("li")).toHaveCount(2);
    await expect(members.locator('[data-member="Nico"]')).toContainText("Sin cuenta");
    // RF-NUC-38: expulsarlo pide confirmación.
    await page.getByRole("button", { name: "Expulsar a Nico" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Expulsar" }).click();
    await expect(members.locator("li")).toHaveCount(1);
    await expect(page.getByTestId("members-former")).toContainText("Nico");
  });

  await test.step("RF-NUC-25 (SETTLING), RF-NUC-63 (franja de estado), RF-GAS-09: pasar a «Saldando cuentas» pide confirmación y enseña la franja y el aviso de Gastos, sin «Nuevo gasto» ni formulario de alta; «Volver a activo» lo devuelve", async () => {
    await page.getByRole("link", { name: "Zona de peligro" }).click();
    await page.getByTestId("household-settle").click();
    await page.getByRole("dialog").getByRole("button", { name: "Pasar a «Saldando cuentas»" }).click();
    await expect(page.getByTestId("settling-notice")).toBeVisible();
    await expect(page.getByTestId("household-resume")).toBeVisible();
    await page.goto(`${home}/expenses`);
    await expect(page.getByTestId("expenses-settling-notice")).toBeVisible();
    await expect(page.getByTestId("expense-new")).toHaveCount(0);
    // Ni entrando por la URL: el alta no pinta el formulario, avisa y solo deja volver.
    await page.goto(`${home}/expenses/new`);
    await expect(page.getByTestId("expense-form-not-writable")).toBeVisible();
    await expect(page.getByTestId("expense-form")).toHaveCount(0);
    await page.goto(`${home}/settings/danger`);
    await page.getByTestId("household-resume").click();
    await page.getByRole("dialog").getByRole("button", { name: "Volver a activo" }).click();
    await expect(page.getByTestId("settling-notice")).toHaveCount(0);
    await expect(page.getByTestId("household-settle")).toBeVisible();
  });

  await test.step("RF-NUC-25 (ACTIVE y ARCHIVED): archivar deja el hogar en solo lectura y sin la sección de módulos; reabrir lo devuelve", async () => {
    await page.getByRole("link", { name: "Zona de peligro" }).click();
    await page.getByRole("button", { name: "Archivar" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Archivar" }).click();
    await expect(page.getByTestId("archived-notice")).toBeVisible();
    await expect(page.getByRole("link", { name: "Módulos", exact: true })).toHaveCount(0);
    // RF-NUC-67: la URL directa de una sección sin permiso es «no encontrado».
    await page.goto(`${home}/settings/modules`);
    await expect(page.getByTestId("not-found")).toBeVisible();
    await page.goto("/households");
    await expect(page.getByTestId("households-archived")).toContainText(`${name} bis`);
    await page.goto(`${home}/settings/danger`);
    await page.getByRole("button", { name: "Reabrir" }).click();
    await expect(page.getByTestId("archived-notice")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Módulos", exact: true })).toBeVisible();
  });

  expect(problems).toEqual([]);
});
