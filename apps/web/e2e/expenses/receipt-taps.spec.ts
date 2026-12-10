import { expect, test, type Locator, type Page } from "@playwright/test";
import { png } from "../support/images";
import { createHome } from "../support/nav";

// CE-04 (docs/spec/00-vision-y-alcance.md): en viewport MÓVIL, desde «Nuevo gasto» hasta el
// gasto guardado con líneas asignadas, con un ticket de DIEZ líneas leído por el OCR falso
// (`support/fake-ocr-server.mjs` lo devuelve para una foto de `TEN_LINE_WIDTH` px de ancho).
// Límite: 8 toques como máximo y menos de 60 s.
//
// Qué cuenta como toque: cada pulsación en la página y el disparo de la cámara del sistema
// (en la prueba, elegir el fichero). No se teclea nada. El tiempo es el de la máquina, sin las
// pausas de una persona: mide que la interfaz y la lectura no hacen esperar, no la destreza.

/** Ancho que pide el ticket de diez líneas al OCR falso (el mismo valor está en `fake-ocr-server.mjs`). */
const TEN_LINE_WIDTH = 700;
const MAX_TAPS = 8;
const MAX_MS = 60_000;

async function addManagedMember(page: Page, home: string, name: string): Promise<void> {
  await page.goto(`${home}/settings/members`);
  const form = page.getByTestId("member-add");
  await form.getByLabel("Nombre").fill(name);
  await form.getByRole("button", { name: "Añadir" }).click();
  await expect(page.getByTestId("members-active").locator(`[data-member="${name}"]`)).toBeVisible();
}

test("CE-04, RF-GAS-21, RF-GAS-24, RF-GAS-26 (web, móvil): ticket de 10 líneas desde «Nuevo gasto» hasta guardado con líneas asignadas en 8 toques y menos de 60 s", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "CE-04 se mide en viewport móvil (proyecto `mobile`)");
  const home = await createHome(page, `Toques ${testInfo.project.name} ${testInfo.retry}`);
  await addManagedMember(page, home, "Nico");
  await page.goto(`${home}/expenses`);
  await expect(page.getByTestId("expense-new")).toBeVisible();

  let taps = 0;
  const tap = async (target: Locator) => {
    taps += 1;
    await target.click();
  };
  const started = Date.now();

  // 1. «Nuevo gasto».
  await tap(page.getByTestId("expense-new"));
  const form = page.getByTestId("expense-form");
  const receipt = form.getByTestId("receipt-section");
  // 2. «Escanear ticket» abre la cámara del sistema; 3. el disparo (aquí, la foto elegida).
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), tap(receipt.getByTestId("receipt-scan"))]);
  taps += 1;
  await chooser.setFiles({ name: "ticket.png", mimeType: "image/png", buffer: png(TEN_LINE_WIDTH, 1400, [245, 245, 240]) });

  const detected = receipt.getByTestId("receipt-detected");
  await expect(detected).toContainText("MERCADO DE ABASTOS");
  await expect(detected).toContainText("10 productos");
  // 4. «Usar estos datos»: importe, descripción, categoría, fecha y «Por líneas».
  await tap(detected.getByTestId("receipt-use"));
  await expect(form.getByLabel(/^Importe \(/)).toHaveValue("45,85");
  await expect(receipt.getByTestId("receipt-line")).toHaveCount(10);
  // 5. Nico participa (un miembro sin cuenta no entra en el reparto por defecto, RF-GAS-18).
  await tap(form.getByTestId("split-editor").locator('[data-member="Nico"]').getByRole("checkbox"));
  // 6 y 7. El vino y la cerveza, solo para Nico; el resto queda común.
  await tap(receipt.getByRole("button", { name: "Asignar la línea 9 a Nico" }));
  await tap(receipt.getByRole("button", { name: "Asignar la línea 10 a Nico" }));
  await expect(receipt.getByTestId("receipt-footer")).toContainText(/Diferencia 0,00\s€/);
  // 8. «Guardar gasto».
  await tap(form.getByRole("button", { name: "Guardar gasto" }));
  await expect(page).toHaveURL(new RegExp(`${home}/expenses$`));
  const elapsed = Date.now() - started;

  testInfo.annotations.push({ type: "CE-04", description: `${taps} toques en ${(elapsed / 1000).toFixed(1)} s (límite: ${MAX_TAPS} toques y ${MAX_MS / 1000} s)` });
  expect(taps, "toques desde «Nuevo gasto» hasta guardar").toBeLessThanOrEqual(MAX_TAPS);
  expect(elapsed, "milisegundos desde «Nuevo gasto» hasta guardar").toBeLessThan(MAX_MS);

  // El gasto guardado conserva las diez líneas: dos «Solo Nico» y ocho comunes.
  await page.getByTestId("expenses-list").locator('[data-expense="MERCADO DE ABASTOS"]').getByRole("link").click();
  const lines = page.getByTestId("expense-receipt").getByTestId("expense-receipt-lines").locator("li");
  await expect(lines).toHaveCount(10);
  await expect(lines.filter({ hasText: "Solo Nico" })).toHaveCount(2);
  await expect(lines.filter({ hasText: "Común" })).toHaveCount(8);
});
