import { expect, test, type Page } from "@playwright/test";
import { createHome, navLink } from "../support/nav";

// Papeles de Mascotas en la web, en un hogar NUEVO y a 360 px: la cartilla en papel volcada de una vez, un
// seguro con el pago de su prima, lo que sale impreso y el borrado definitivo, que conserva el gasto.

test.use({ timezoneId: "Europe/Madrid" });

const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(Date.now() + offset * 86_400_000);

/** Ninguna pantalla se desborda a lo ancho. */
async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test("RF-MAS-24, RF-MAS-70, RF-MAS-72, RF-MAS-23, RF-MAS-122 y RF-MAS-09 (web): de la cartilla en papel y el seguro a lo impreso y al borrado", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const home = await createHome(page, `Papeles ${testInfo.project.name} ${testInfo.retry}`);
  await (await navLink(page, `${home}/pets`)).click();
  await page.getByRole("link", { name: "Añadir tu primera mascota" }).click();
  const pet = page.getByTestId("pet-new-page");
  await pet.locator("input[required]").first().fill("Nube");
  await pet.locator("select").first().selectOption("dog");
  await pet.getByTestId("pet-save-now").click();
  await expect(page.getByTestId("pet-header")).toContainText("Nube");
  const dog = new URL(page.url()).pathname;

  await test.step("RF-MAS-24: dos vacunas de una vez", async () => {
    await page.goto(`${dog}/vaccinations/import`);
    const form = page.getByTestId("vaccinations-import-form");
    const rows = form.getByTestId("import-row");
    while ((await rows.count()) < 2) await form.getByTestId("import-add").click();
    for (const [index, name] of ["Vacuna A", "Vacuna B"].entries()) {
      await rows.nth(index).locator('input[type="date"]').fill(day(-400 + index));
      await rows.nth(index).locator('input:not([type="date"])').first().fill(name);
    }
    await expectNoOverflow(page);
    await form.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(new RegExp(`${dog}\\?`));
    await expect(page.getByTestId("health-tab")).toContainText("Vacuna A");
    await expect(page.getByTestId("health-tab")).toContainText("Vacuna B");
  });

  await test.step("RF-MAS-70 y RF-MAS-72: la póliza y el pago de su prima, con su gasto", async () => {
    await page.goto(`${home}/pets/insurance/new`);
    const form = page.getByTestId("policy-form");
    await form.locator("input[required]").first().fill("Aseguradora A");
    await form.getByLabel("Importe de cada pago").fill("90,50");
    await expectNoOverflow(page);
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    // Recién guardada se abre ella.
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Aseguradora A");
    await expectNoOverflow(page);
    await page.getByRole("button", { name: "Registrar el pago" }).click();
    await page.getByTestId("service-form").locator('button[type="submit"]').click();
    await expect(page.getByTestId("service-form")).toHaveCount(0);
    await page.goto(`${home}/expenses`);
    await expect(page.getByText("90,50").first()).toBeVisible();
  });

  await test.step("RF-MAS-112: una residencia reservada sale en la agenda y, cancelada, ya no", async () => {
    await page.goto(`${dog}?tab=costs`);
    await page.getByTestId("service-new").click();
    const form = page.getByTestId("service-form");
    await form.locator("select").first().selectOption("BOARDING");
    await form.getByLabel("Desde").fill(day(3));
    await expect(form.getByTestId("service-booking-hint")).toBeVisible();
    await expectNoOverflow(page);
    await form.locator('button[type="submit"]').click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId("service-booked")).toBeVisible();
    const booking = page.getByText("Residencia · Nube");
    await page.goto(home);
    await expect(booking).toHaveCount(1);
    await booking.click();
    await page.getByTestId("service-cancel").click();
    await page.locator("dialog[open]").getByRole("button", { name: "Cancelar la reserva" }).click();
    await expect(page.getByTestId("service-cancelled").first()).toBeVisible();
    await expectNoOverflow(page);
    await page.goto(home);
    await expect(page.getByTestId("upcoming-list").or(page.getByText("Próximamente")).first()).toBeVisible();
    await expect(booking).toHaveCount(0);
  });

  await test.step("RF-MAS-23 y RF-MAS-122: en papel sale solo la hoja, sin costes", async () => {
    for (const path of ["health-record", "care-sheet"]) {
      await page.goto(`${dog}/${path}`);
      const sheet = page.getByTestId("print-sheet");
      await expect(sheet).toContainText("Nube");
      await expectNoOverflow(page);
      await expect(page.getByRole("button", { name: "Imprimir" })).toBeVisible();
      await page.emulateMedia({ media: "print" });
      await expect(sheet).toBeVisible();
      await expect(sheet).not.toContainText("90,50");
      await expect(page.getByRole("button", { name: "Imprimir" })).toBeHidden();
      // Lo único a la vista es la hoja: ni cabecera, ni navegación.
      const outside = await page.evaluate(() => [...document.body.querySelectorAll("*")].filter((node) => !node.closest("[data-print-sheet]") && !node.querySelector("[data-print-sheet]") && node.getClientRects().length > 0).length);
      expect(outside).toBe(0);
      await page.emulateMedia({ media: null });
    }
  });

  await test.step("RF-MAS-09: hay que escribir el nombre, y el gasto se conserva", async () => {
    await page.goto(`${dog}/edit`);
    await page.getByTestId("pet-remove").click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Borrar", exact: false }).last();
    await expect(dialog.getByRole("checkbox")).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await dialog.locator('input:not([type="checkbox"])').fill("Nube");
    await confirm.click();
    await expect(page).toHaveURL(new RegExp(`${home}/pets(\\?.*)?$`));
    await expect(page.getByTestId("pets-empty")).toBeVisible();
    await page.goto(`${home}/expenses`);
    await expect(page.getByText("90,50").first()).toBeVisible();
  });
});
