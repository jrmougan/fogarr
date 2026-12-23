import { expect, test, type Page } from "@playwright/test";

// Cabecera del hogar a 360 px, el ancho mínimo de la web (RNF-NUC-09), con el nombre de
// hogar más largo que admite el contrato (60 caracteres). Hogar NUEVO por prueba.

const WIDTH = 360;
const NAMES = {
  "sin espacios": "Supercalifragilisticoespialidoso".repeat(2).slice(0, 60),
  "con espacios": "La casa de la playa de los abuelos de Vilagarcía de Arousa 2",
};

async function openHousehold(page: Page, origin: string, name: string): Promise<void> {
  const created = await page.request.post("/api/v1/households", { headers: { origin }, data: { name, type: "HOME" } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/h/${id}`);
  await expect(page.getByTestId("dashboard")).toBeVisible();
}

for (const [kind, name] of Object.entries(NAMES)) {
  test(`RF-NUC-63 (selector de hogar, buscador y campana), RNF-NUC-09: a 360 px un nombre de hogar largo ${kind} se recorta y no saca de la pantalla los botones de la cabecera`, async ({ page, baseURL }) => {
    expect(name).toHaveLength(60);
    await page.setViewportSize({ width: WIDTH, height: 740 });
    await openHousehold(page, String(baseURL), name);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
    const header = page.getByRole("banner");
    const controls = {
      hogar: header.getByRole("link", { name: "Cambiar de hogar" }),
      buscador: header.getByTestId("nav-search"),
      campana: header.getByTestId("nav-notifications"),
      cuenta: header.getByTestId("nav-account"),
      salir: header.getByRole("button", { name: "Cerrar sesión" }),
    };
    const rows = new Set<number>();
    for (const [control, locator] of Object.entries(controls)) {
      const box = await locator.boundingBox();
      if (!box) throw new Error(`${control}: no se ve`);
      expect(box.x, control).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, control).toBeLessThanOrEqual(WIDTH);
      expect(box.height, control).toBeGreaterThanOrEqual(44);
      rows.add(Math.round(box.y + box.height / 2));
    }
    // En una sola fila, y con sitio para leer el principio del nombre.
    expect(rows.size).toBe(1);
    const shown = await header.getByTestId("household-name").boundingBox();
    expect(shown?.width).toBeGreaterThanOrEqual(80);
    expect(shown?.height).toBeLessThan(30);
    // El nombre entero sigue en el documento.
    await expect(header.getByTestId("household-name")).toHaveText(name);
  });
}

test("RF-NUC-23, RNF-NUC-09: a 360 px el selector de hogares enseña entero un nombre largo sin espacios, sin desplazamiento horizontal", async ({ page, baseURL }) => {
  const name = NAMES["sin espacios"];
  await page.setViewportSize({ width: WIDTH, height: 740 });
  await openHousehold(page, String(baseURL), name);
  await page.goto("/households");
  const shown = page.getByTestId("households-active").getByText(name).first();
  await expect(shown).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(WIDTH);
  // Se parte en varias líneas, no se recorta.
  expect(await shown.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
