import { expect, test, type Page } from "@playwright/test";
import { createHome, hasBottomBar, moduleNav, openMore } from "../support/nav";

// Personalizar el panel y la barra inferior (RF-NUC-65) contra el servidor real, en un hogar NUEVO por
// prueba y proyecto. La barra solo se ve en `mobile`; lo que se guarda es lo mismo en los dos.

const ORIGINAL = [
  "core.upcoming",
  "expenses.balance",
  "expenses.pendingSettlements",
  "expenses.monthSummary",
  "expenses.recent",
  "lists.overview",
  "pets.today",
  "pets.upcoming",
  "vehicles.upcoming",
  "maintenance.pending",
  "maintenance.openIssues",
  "core.activity",
];

const widgetIds = (page: Page) => page.locator("[data-widget]").evaluateAll((slots) => slots.map((slot) => slot.getAttribute("data-widget")));
const rowIds = (page: Page) => page.locator("[data-customize-widget]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-customize-widget")));
const barModules = (page: Page) => page.getByTestId("nav-bottom").locator("a[data-module]").evaluateAll((links) => links.map((link) => link.getAttribute("data-module")));
const goHome = (page: Page) => moduleNav(page).getByRole("link", { name: "Inicio" }).click();

async function save(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(page.getByTestId("customize-saved")).toHaveText("Panel guardado");
}

test("RF-NUC-65 (web): ocultar, reordenar con el teclado y elegir la barra se conserva al recargar, y se vuelve al original", async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const home = await createHome(page, `Panel propio ${testInfo.project.name} ${testInfo.retry}`);
  const mobile = await hasBottomBar(page);
  await expect.poll(() => widgetIds(page)).toEqual(ORIGINAL);

  await page.getByRole("main").getByRole("link", { name: "Personalizar" }).click();
  await expect(page).toHaveURL(new RegExp(`${home}/customize$`));
  await expect.poll(() => rowIds(page)).toEqual(ORIGINAL);

  await test.step("RF-NUC-65 (web, teclado): el foco sigue en el bloque que se mueve, también al llegar arriba", async () => {
    const up = page.getByRole("button", { name: "Subir «Pagos por confirmar»" });
    await up.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect.poll(() => rowIds(page)).toEqual(["expenses.pendingSettlements", "core.upcoming", "expenses.balance", ...ORIGINAL.slice(3)]);
    await expect(up).toBeFocused();
    await expect(up).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("customize-moved")).toHaveText("«Pagos por confirmar» está ahora en el puesto 1 de 12");
    // Al bajar cambia de sitio en el documento la propia fila: el foco tampoco se pierde.
    const down = page.getByRole("button", { name: "Bajar «Saldo»" });
    await down.focus();
    await page.keyboard.press("Space");
    await expect(down).toBeFocused();
    await expect.poll(() => rowIds(page)).toEqual(["expenses.pendingSettlements", "core.upcoming", "expenses.monthSummary", "expenses.balance", ...ORIGINAL.slice(4)]);
  });

  await page.getByRole("switch", { name: "Mostrar «Resumen del mes»" }).uncheck();
  await page.getByLabel("Hueco 1").selectOption({ label: "Vehículos" });
  await page.getByLabel("Hueco 2").selectOption({ label: "Mascotas" });
  // «Mascotas» estaba en el hueco 3: se intercambian.
  await expect(page.getByLabel("Hueco 3")).toHaveValue("lists");
  await save(page);

  const chosen = ["expenses.pendingSettlements", "core.upcoming", "expenses.balance", ...ORIGINAL.slice(4)];
  await test.step("RF-NUC-65 (web): el panel y la barra cambian sin recargar, y siguen igual al recargar", async () => {
    if (mobile) await expect.poll(() => barModules(page)).toEqual(["vehicles", "pets", "lists"]);
    await goHome(page);
    await expect.poll(() => widgetIds(page)).toEqual(chosen);
    await page.reload();
    await expect.poll(() => widgetIds(page)).toEqual(chosen);
    if (mobile) {
      expect(await barModules(page)).toEqual(["vehicles", "pets", "lists"]);
      // Lo que ha salido de la barra sigue a mano en «Más».
      await expect((await openMore(page)).locator(`a[href="${home}/expenses"]`)).toBeVisible();
    }
  });

  await test.step("RF-NUC-65 (web, volver): el panel y la barra recuperan lo de siempre", async () => {
    await page.goto(`${home}/customize`);
    await page.getByRole("button", { name: "Volver al panel original" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Volver al panel original" }).click();
    await expect(page.getByTestId("customize-saved")).toHaveText("Panel guardado");
    await expect.poll(() => rowIds(page)).toEqual(ORIGINAL);
    if (mobile) await expect.poll(() => barModules(page)).toEqual(["expenses", "lists", "pets"]);
    await goHome(page);
    await expect.poll(() => widgetIds(page)).toEqual(ORIGINAL);
  });

  expect(problems).toEqual([]);
});

test("RF-NUC-65 (g) (web): con cambios sin guardar pregunta antes de salir, también con «atrás» y al recargar", async ({ page }, testInfo) => {
  const home = await createHome(page, `Sin guardar ${testInfo.project.name} ${testInfo.retry}`);
  await page.getByRole("main").getByRole("link", { name: "Personalizar" }).click();
  const toggle = page.getByRole("switch", { name: "Mostrar «Resumen del mes»" });
  await toggle.uncheck();
  const question = page.getByRole("dialog", { name: "¿Salir sin guardar?" });
  const stay = async () => {
    await question.getByRole("button", { name: "Seguir aquí" }).click();
    await expect(question).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`${home}/customize$`));
    await expect(toggle).not.toBeChecked();
  };

  await goHome(page);
  await expect(question).toBeVisible();
  await stay();
  await page.evaluate(() => window.history.back());
  await expect(question).toBeVisible();
  await stay();

  await test.step("RF-NUC-65 (g): al recargar pregunta el navegador; si se cancela, todo sigue ahí", async () => {
    const [asked] = await Promise.all([page.waitForEvent("dialog"), page.evaluate(() => void setTimeout(() => window.location.reload()))]);
    expect(asked.type()).toBe("beforeunload");
    await asked.dismiss();
    await expect(toggle).not.toBeChecked();
  });

  await goHome(page);
  await question.getByRole("button", { name: "Salir sin guardar" }).click();
  await expect.poll(() => widgetIds(page)).toEqual(ORIGINAL);

  // Guardado, ya no hay nada que preguntar.
  await page.getByRole("main").getByRole("link", { name: "Personalizar" }).click();
  await toggle.uncheck();
  await save(page);
  await goHome(page);
  await expect.poll(() => widgetIds(page)).toEqual(ORIGINAL.filter((id) => id !== "expenses.monthSummary"));
});

test("RF-NUC-65 (web, panel): con todo oculto, el panel lo dice y enlaza a personalizar", async ({ page }, testInfo) => {
  const home = await createHome(page, `Oculto ${testInfo.project.name} ${testInfo.retry}`);
  await page.goto(`${home}/customize`);
  await expect(page.locator("[data-customize-widget]")).toHaveCount(ORIGINAL.length);
  for (const toggle of await page.getByRole("switch").all()) await toggle.uncheck();
  await save(page);
  await goHome(page);
  await expect(page.getByTestId("dashboard-all-hidden")).toHaveText("Has ocultado todos los bloques del panel");
  await expect(page.locator("[data-widget]")).toHaveCount(0);
  await page.getByRole("main").getByRole("link", { name: "Personalizar" }).click();
  await expect(page).toHaveURL(new RegExp(`${home}/customize$`));
});

test("RF-NUC-65 (web), RNF-NUC-09: a 360 px, sin desplazamiento horizontal y con botones de 44 px", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const created = await page.request.post("/api/v1/households", { headers: { origin: String(baseURL) }, data: { name: "Supercalifragilisticoespialidoso".repeat(2).slice(0, 60), type: "HOME" } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/h/${id}`);
  await expect(page.getByRole("link", { name: "Personalizar" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.goto(`/h/${id}/customize`);
  const rows = page.locator("[data-customize-widget]");
  await expect(rows).toHaveCount(ORIGINAL.length);
  // El título más largo que podría traer un bloque, sin espacios: se parte, no empuja los botones.
  await rows.first().locator("span").first().evaluate((element) => (element.textContent = "Supercalifragilisticoespialidoso".repeat(2)));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  for (const row of [rows.first(), rows.last()]) {
    for (const control of await row.locator("button, label").all()) {
      const box = await control.boundingBox();
      if (!box) throw new Error("un control no se ve");
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
    }
  }
});
