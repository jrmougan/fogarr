import { expect, test } from "@playwright/test";
import { createHome } from "../support/nav";

// Dos pestañas editan el mismo gasto (RF-GAS-04 CA5): la segunda en guardar recibe 409
// `EXPENSE_CONFLICT`, no pisa el cambio de la primera y «Volver a cargar» le abre el formulario
// con la versión nueva, que ya se puede guardar. Necesita las categorías de sistema
// (`pnpm db:seed`).

test("RF-GAS-04 CA5 (web): tras un 409 `EXPENSE_CONFLICT`, «Volver a cargar» abre la versión nueva y la edición se puede guardar", async ({ page, context }, testInfo) => {
  const home = await createHome(page, `Conflicto ${testInfo.project.name} ${testInfo.retry}`);

  await test.step("se crea un gasto", async () => {
    await page.goto(`${home}/expenses/new`);
    const form = page.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Luz");
    await form.getByLabel(/^Importe/).fill("40");
    await form.getByRole("button", { name: "Guardar gasto" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
  });

  await page.getByTestId("expenses-list").locator('[data-expense="Luz"]').getByRole("link").click();
  await expect(page.getByTestId("expense-detail")).toBeVisible();
  const editUrl = `${page.url()}/edit`;
  const other = await context.newPage();

  await test.step("las dos pestañas abren la edición con la misma versión", async () => {
    await page.goto(editUrl);
    await other.goto(editUrl);
    await expect(page.getByTestId("expense-form").getByLabel("Descripción")).toHaveValue("Luz");
    await expect(other.getByTestId("expense-form").getByLabel("Descripción")).toHaveValue("Luz");
  });

  await test.step("la otra pestaña guarda primero", async () => {
    const form = other.getByTestId("expense-form");
    await form.getByLabel("Descripción").fill("Luz de noviembre");
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(other.getByTestId("expense-detail").getByRole("heading", { name: "Luz de noviembre" })).toBeVisible();
  });

  await test.step("esta pestaña recibe el 409, lo tecleado sigue ahí y no se ha pisado nada", async () => {
    const form = page.getByTestId("expense-form");
    // Volver a la pestaña relee el gasto, pero el formulario conserva lo tecleado y la versión abierta.
    await page.bringToFront();
    await form.getByLabel("Descripción").fill("Luz (mía)");
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("expense-form-error")).toContainText("Otra persona ha cambiado este gasto");
    await expect(form.getByLabel("Descripción")).toHaveValue("Luz (mía)");
    // Reintentar sin volver a cargar repite el 409.
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("expense-form-error")).toContainText("Otra persona ha cambiado este gasto");
  });

  await test.step("«Volver a cargar» abre la versión nueva y el cambio se guarda", async () => {
    await page.getByTestId("expense-reload").click();
    const form = page.getByTestId("expense-form");
    await expect(form.getByLabel("Descripción")).toHaveValue("Luz de noviembre");
    await expect(page.getByTestId("expense-reload")).toHaveCount(0);
    await expect(page.getByTestId("expense-form-error")).toHaveCount(0);
    await form.getByLabel(/^Importe/).fill("45");
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    const detail = page.getByTestId("expense-detail");
    await expect(detail.getByRole("heading", { name: "Luz de noviembre" })).toBeVisible();
    await expect(detail.getByTestId("expense-amount")).toHaveText(/45,00\s€/);
  });

  await other.close();
});
