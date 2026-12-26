import { expect, test, type Page } from "@playwright/test";
import { createHome } from "../support/nav";
import { runSql } from "../support/sql";
import { openFilters } from "./filters";

// «Gasto asociado» visto desde Gastos (RF-GAS-57, RF-NUC-128). Ningún módulo origina costes
// todavía: el vehículo, la procedencia del gasto y su coste enlazado se preparan por SQL; todo
// lo demás va por la web y la API. Hogar NUEVO por proyecto. Necesita `pnpm db:seed`.

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

const eur = (text: string) => new RegExp(`${text}\\s€`);

interface CostRow {
  id: string;
  status: string;
  amountCents: number;
  link: { href: string } | null;
}

test("RF-GAS-57, RF-GAS-07 (origen), RF-NUC-128 (web): procedencia, filtro por origen, y editar o borrar el gasto actualiza su coste", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const origin = baseURL as string;
  const home = await createHome(page, `Costes ${testInfo.project.name} ${testInfo.retry}`);
  const householdId = home.slice("/h/".length);
  const api = `/api/v1/households/${householdId}`;
  const vehicleId = `veh-${householdId}`;
  const costId = `cost-${householdId}`;

  const readCosts = async (): Promise<CostRow[]> => {
    const response = await page.request.get(`${api}/costs?subjectModule=vehicles&subjectType=vehicle&subjectId=${vehicleId}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: CostRow[] }).items;
  };

  await test.step("preparación: Vehículos activo, dos gastos y el coste enlazado a uno de ellos", async () => {
    const enabled = await page.request.put(`${api}/modules/vehicles`, { headers: { origin }, data: { enabled: true } });
    expect(enabled.status()).toBe(200);
    const created = await page.request.post(`${api}/expenses/expenses`, { headers: { origin }, data: { description: "Repostaje", amountCents: 4200 } });
    expect(created.status()).toBe(201);
    const expense = (await created.json()) as { id: string; date: string; paidByMemberId: string };
    const other = await page.request.post(`${api}/expenses/expenses`, { headers: { origin }, data: { description: "Pan", amountCents: 150 } });
    expect(other.status()).toBe(201);
    runSql([
      { text: `INSERT INTO "vehicles_vehicle" ("id", "householdId", "type", "name") VALUES ($1, $2, 'CAR', 'León')`, values: [vehicleId, householdId] },
      {
        text: `UPDATE "expenses_expense" SET "originModule" = 'vehicles', "originType" = 'vehicle', "originId" = $1 WHERE "id" = $2 AND "householdId" = $3`,
        values: [vehicleId, expense.id, householdId],
      },
      {
        text: `INSERT INTO "core_cost" ("id", "householdId", "sourceModule", "sourceType", "sourceId", "subjectModule", "subjectType", "subjectId", "amountCents", "currency", "date", "description", "paidByMemberId", "providerModule", "providerRefId", "status", "createdByMemberId")
          VALUES ($1, $2, 'vehicles', 'vehicle', $3, 'vehicles', 'vehicle', $3, 4200, 'EUR', $4::date, 'Repostaje', $5, 'expenses', $6, 'LINKED', $5)`,
        values: [costId, householdId, vehicleId, expense.date, expense.paidByMemberId, expense.id],
      },
    ]);
    expect(await readCosts()).toMatchObject([{ id: costId, status: "LINKED", amountCents: 4200, link: { href: `${home}/expenses/${expense.id}` } }]);
  });

  const list = page.getByTestId("expenses-list");

  await test.step("RF-GAS-07: el filtro «Vinculado a» vive en la URL y deja solo los gastos de ese módulo", async () => {
    await page.goto(`${home}/expenses`);
    await expect(list.locator("[data-expense]")).toHaveCount(2);
    await openFilters(page);
    await page.getByLabel("Vinculado a", { exact: true }).selectOption({ label: "Vehículos" });
    await expect(page).toHaveURL(/[?&]origin=vehicles/);
    await expect(list.locator("[data-expense]")).toHaveCount(1);
    await expect(list.locator('[data-expense="Repostaje"]')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Vinculado a", { exact: true })).toHaveValue("vehicles");
    await expect(list.locator("[data-expense]")).toHaveCount(1);
  });

  await test.step("RF-GAS-57 CA1: el detalle dice de qué vehículo viene, con su enlace", async () => {
    await list.locator('[data-expense="Repostaje"]').getByRole("link").click();
    const from = page.getByTestId("expense-origin").getByRole("link", { name: "León" });
    await expect(from).toHaveAttribute("href", `${home}/vehicles/${vehicleId}`);
    await expect(page.getByTestId("expense-origin-note")).toBeVisible();
  });

  await test.step("RF-NUC-128: cambiar el importe en Gastos cambia el coste", async () => {
    await page.getByTestId("expense-edit").click();
    const form = page.getByTestId("expense-form");
    await form.getByLabel(/^Importe/).fill("50,25");
    await form.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("expense-amount")).toHaveText(eur("50,25"));
    expect(await readCosts()).toMatchObject([{ id: costId, status: "LINKED", amountCents: 5025 }]);
  });

  await test.step("RF-NUC-128: borrar el gasto deja el coste sin gasto y con su último importe", async () => {
    await page.getByTestId("expense-delete").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("expense-origin-delete-note")).toBeVisible();
    await dialog.getByRole("button", { name: "Eliminar" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
    await expect(list.locator('[data-expense="Pan"]')).toBeVisible();
    await expect(list.locator('[data-expense="Repostaje"]')).toHaveCount(0);
    expect(await readCosts()).toMatchObject([{ id: costId, status: "DETACHED", amountCents: 5025, link: null }]);
  });

  expect(problems).toEqual([]);
});
