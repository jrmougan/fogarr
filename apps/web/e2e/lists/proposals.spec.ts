import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";
import { runSql } from "../support/sql";

// Propuestas a listas en la web (RF-LIS-36, RF-NUC-171). Ningún módulo propone todavía: las
// propuestas se preparan por SQL; decidirlas y comprobar el resultado va por la web y la API.
// Hogar NUEVO por proyecto (nace con la lista «Compra», el destino predeterminado).

function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

interface Proposal {
  id: string;
  status: string;
}

test("RF-LIS-36 (CA3, CA6, CA7), RF-NUC-171 (web): la franja «N propuestas», añadir con la cantidad corregida y descartar sin tocar la lista", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const home = await createHome(page, `Propuestas ${testInfo.project.name} ${testInfo.retry}`);
  const householdId = home.slice("/h/".length);
  const strip = page.getByTestId("list-proposals");
  const proposal = (text: string) => strip.locator(`[data-proposal="${text}"]`);
  const item = (name: string) => page.getByTestId("list-items").locator(`[data-item="${name}"]`);

  await test.step("preparación: tres propuestas pendientes de un suministro de Mascotas", async () => {
    const insert = (suffix: string, text: string, quantity: string | null) => ({
      text: `INSERT INTO "core_list_proposal" ("id", "householdId", "sourceModule", "sourceType", "sourceId", "text", "quantity", "dedupeKey")
        VALUES ($1, $2, 'pets', 'supply', $3, $4, $5, $6)`,
      values: [`prop-${suffix}-${householdId}`, householdId, `supply-${suffix}`, text, quantity, `pets.supply.${suffix}`],
    });
    runSql([insert("a", "Pienso", "1 saco"), insert("b", "Sal del descalcificador", null), insert("c", "pienso", null)]);
  });

  await test.step("RF-LIS-36 CA6: el índice enseña la franja con su recuento; ninguna lista ha cambiado", async () => {
    await page.goto(`${home}/lists`);
    await expect(strip.getByRole("heading")).toHaveText("3 propuestas");
    await expect(proposal("Pienso")).toContainText("1 saco");
    await expect(page.getByTestId("lists-index").locator('[data-list="Compra"]')).toContainText("Vacía");
  });

  await test.step("RF-LIS-36 CA3: «Añadir» con la cantidad corregida añade UN elemento a la lista predeterminada", async () => {
    await proposal("Pienso").getByRole("button", { name: "Añadir «Pienso» a una lista" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Lista")).toHaveValue(/.+/);
    await expect(dialog.getByLabel("Lista").locator("option:checked")).toHaveText("Compra");
    await expect(dialog.getByLabel("Nombre")).toHaveValue("Pienso");
    // Texto libre: Listas lo separa en cantidad y unidad (`splitProposedQuantity`).
    await dialog.getByLabel("Cantidad").fill("2 sacos");
    await dialog.getByRole("button", { name: "Añadir", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(strip.getByRole("heading")).toHaveText("2 propuestas");
    await expect(page.getByText("«Pienso» se ha añadido a «Compra»")).toBeVisible();
    await expect(page.getByTestId("lists-index").locator('[data-list="Compra"]')).toContainText("0 de 1");
  });

  await test.step("RF-LIS-36 CA6: el detalle de la lista destino tiene el elemento y la franja", async () => {
    await page.getByTestId("lists-index").locator('[data-list="Compra"]').getByRole("link").click();
    await expect(item("Pienso")).toContainText("2 sacos");
    await expect(strip.getByRole("heading")).toHaveText("2 propuestas");
  });

  await test.step("RF-LIS-36 CA7: si la lista ya tiene ese elemento pendiente, la confirmación avisa sin bloquear", async () => {
    await proposal("pienso").getByRole("button", { name: "Añadir «pienso» a una lista" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("proposal-duplicate")).toHaveText("«Pienso» ya está en la lista");
    await expect(dialog.getByRole("button", { name: "Añadir", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toBeHidden();
    await expect(strip.getByRole("heading")).toHaveText("2 propuestas");
  });

  await test.step("RF-NUC-171 (e): «Descartar» la retira sin añadir nada; con cero propuestas no hay franja", async () => {
    await proposal("Sal del descalcificador").getByRole("button", { name: "Descartar «Sal del descalcificador»" }).click();
    await expect(proposal("Sal del descalcificador")).toHaveCount(0);
    await proposal("pienso").getByRole("button", { name: "Descartar «pienso»" }).click();
    await expect(strip).toHaveCount(0);
    await expect(page.getByTestId("list-items").locator("[data-item]")).toHaveCount(1);
    const response = await page.request.get(`/api/v1/households/${householdId}/list-proposals?status=DISMISSED`);
    expect(response.status()).toBe(200);
    expect(((await response.json()) as { items: Proposal[] }).items.map((entry) => entry.id).sort()).toEqual([`prop-b-${householdId}`, `prop-c-${householdId}`]);
  });

  expect(problems).toEqual([]);
});
