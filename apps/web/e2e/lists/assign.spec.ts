import { expect, test, type Page } from "@playwright/test";
import { png } from "../support/images";
import { createHome } from "../support/nav";

// Asignar desde la fila (docs/spec/03-listas.md, RF-LIS-15 CA4), a 360 px y con un hogar NUEVO por prueba y
// proyecto. Lo que no es el objeto de la prueba se prepara por la API.

test.use({ viewport: { width: 360, height: 740 } });

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

const homeName = (label: string) => `${label} ${test.info().project.name} ${test.info().retry}`;
const item = (page: Page, name: string) => page.getByTestId("list-items").locator(`[data-item="${name}"]`);

async function post(page: Page, home: string, path: string, data: object): Promise<Record<string, unknown>> {
  const response = await page.request.post(`/api/v1/households/${home.slice("/h/".length)}${path}`, { headers: { origin: new URL(page.url()).origin }, data });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Record<string, unknown>;
}

async function expectNoOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

/** Una persona NUEVA se une al hogar con una invitación; no necesita entrar. */
async function addPerson(page: Page, home: string, name: string): Promise<void> {
  const { project, retry } = test.info();
  const { token } = (await post(page, home, "/invites", { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() })) as { token: string };
  const registered = await page.request.post("/api/v1/register", {
    headers: { origin: new URL(page.url()).origin, "x-forwarded-for": `198.51.100.${(project.name === "mobile" ? 212 : 206) + retry}` },
    data: { name, email: `${name.toLowerCase()}-${project.name}${retry}${Date.now().toString(36)}@fogarr.test`, password: "e2e-contraseña-de-la-cuenta", inviteToken: token },
  });
  expect(registered.status(), await registered.text()).toBe(202);
}

test("RF-LIS-15 (CA4): se asigna desde la fila con dos toques; marcar sigue siendo uno y el modo compra no cambia", async ({ page }) => {
  const home = await createHome(page, homeName("Asignar"));
  await addPerson(page, home, "Celia");
  const { id } = (await post(page, home, "/lists/lists", { name: "Compra del domingo", type: "SHOPPING" })) as { id: string };
  for (const name of ["Garbanzos cocidos", "Servilletas de papel"]) await post(page, home, `/lists/lists/${id}/items`, { name });
  await page.goto(`${home}/lists/${id}`);
  const row = item(page, "Garbanzos cocidos");
  const trigger = row.getByRole("button", { name: "Asignar «Garbanzos cocidos»" });
  const sheet = page.getByRole("dialog", { name: "¿Quién se encarga de «Garbanzos cocidos»?" });

  await test.step("44 px, y lejos del círculo de marcar", async () => {
    await expect(trigger).toBeVisible();
    const box = await trigger.boundingBox();
    const check = await row.getByRole("button", { name: "Marcar «Garbanzos cocidos»" }).boundingBox();
    if (!box || !check) throw new Error("La fila no se ve");
    expect(Math.min(box.width, box.height, check.width, check.height)).toBeGreaterThanOrEqual(44);
    expect(box.x - (check.x + check.width)).toBeGreaterThan(100);
    await expectNoOverflow(page);
  });

  await trigger.click(); // Primer toque.
  await sheet.getByRole("button", { name: "Celia" }).click(); // Segundo toque.
  await expect(sheet).toBeHidden();
  const assigned = row.getByRole("button", { name: "«Garbanzos cocidos», asignado a Celia. Cambiar" });
  await expect(assigned).toBeVisible();
  await expect(assigned).toBeFocused();
  await expect(row).toContainText("Para Celia");
  await expectNoOverflow(page);

  await test.step("está guardado, y la hoja dice quién lo tiene", async () => {
    await expect
      .poll(async () => {
        const { items } = (await (await page.request.get(`/api/v1/households/${home.slice("/h/".length)}/lists/lists/${id}`)).json()) as { items: Array<{ name: string; assignedToMemberId: string | null }> };
        return items.find((entry) => entry.name === "Garbanzos cocidos")?.assignedToMemberId ?? null;
      })
      .not.toBeNull();
    await page.reload();
    await assigned.click();
    await expect(sheet.getByRole("button", { name: "Celia" })).toHaveAttribute("aria-pressed", "true");
    await expectNoOverflow(page);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(assigned).toBeFocused();
  });

  await test.step("marcar sigue siendo un toque, y lo marcado no se asigna pero dice de quién era", async () => {
    await row.getByRole("button", { name: "Marcar «Garbanzos cocidos»" }).click();
    await expect(row).toHaveAttribute("data-checked", "true");
    await expect(row.getByTestId("item-assign")).toHaveCount(0);
    await expect(row).toContainText("Para Celia");
    await expect(item(page, "Servilletas de papel").getByTestId("item-assign")).toBeVisible();
  });

  await test.step("RF-LIS-19: el modo compra no lleva el botón", async () => {
    await page.goto(`${home}/lists/${id}/shop`);
    await expect(page.getByTestId("shop-item").filter({ hasText: "Servilletas de papel" })).toBeVisible();
    await expect(page.getByTestId("item-assign")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Asignar/ })).toHaveCount(0);
  });
});

test("RF-LIS-15 (CA4): con precio, cantidad y foto el nombre se lee a 360 px, y sin nadie más en el hogar no hay botón", async ({ page }) => {
  const home = await createHome(page, homeName("Fila estrecha"));
  const { id } = (await post(page, home, "/lists/lists", { name: "Ideas para el salón", type: "WISHLIST" })) as { id: string };
  const name = "Estantería de madera para el salón";
  await post(page, home, `/lists/lists/${id}/items`, { name, quantity: "2", estimatedPriceCents: 123_450 });
  await page.goto(`${home}/lists/${id}`);
  await expect(item(page, name)).toBeVisible();
  await expect(page.getByTestId("item-assign")).toHaveCount(0);

  await addPerson(page, home, "Mateo");
  await page.reload();
  const row = item(page, name);
  await expect(row.getByTestId("item-assign")).toBeVisible();
  await expect(row).toContainText("1234,50");
  // Cabe entero en sus dos líneas, sin puntos suspensivos.
  expect(await row.getByText(name, { exact: true }).evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  await expectNoOverflow(page);

  await row.getByRole("button", { name: `Editar «${name}»` }).click();
  await page.getByTestId("attachment-input").setInputFiles({ name: "estanteria.png", mimeType: "image/png", buffer: png(120, 80, [20, 120, 200]) });
  await expect(row.getByTestId("item-photo")).toBeVisible();
  await page.getByTestId("item-editor").getByRole("button", { name: "Cancelar" }).click();
  await expect(row.getByTestId("item-assign")).toBeVisible();
  // Con la foto queda lo justo: el nombre sigue teniendo sitio y los botones no se tapan.
  const text = await row.getByText(name, { exact: true }).boundingBox();
  const photo = await row.getByTestId("item-photo").boundingBox();
  const assign = await row.getByTestId("item-assign").boundingBox();
  if (!text || !photo || !assign) throw new Error("La fila no se ve");
  expect(text.width).toBeGreaterThan(120);
  expect(photo.x).toBeGreaterThanOrEqual(text.x + text.width);
  expect(assign.x).toBeGreaterThanOrEqual(photo.x + photo.width);
  await expectNoOverflow(page);
});
