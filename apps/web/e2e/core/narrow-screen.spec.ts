import { expect, test } from "@playwright/test";

// La web en el móvil más estrecho que se admite (360 px; docs/arquitectura/04-convenciones.md, «Interfaz»).
test.use({ viewport: { width: 360, height: 740 } });

test("RF-NUC-62, RF-NUC-67: a 360 px la pestaña abierta queda a la vista, también al cambiar de una a otra", async ({ page }) => {
  await page.goto("/account/api-keys");
  const tabs = page.getByRole("navigation", { name: "Secciones de la cuenta" });
  await expect(tabs.getByRole("link", { name: "Claves de API" })).toBeInViewport({ ratio: 1 });
  await expect(tabs.getByRole("link", { name: "Perfil" })).not.toBeInViewport();

  await tabs.getByRole("link", { name: "Perfil" }).evaluate((link: HTMLElement) => link.click());
  await expect(page).toHaveURL(/\/account$/);
  await expect(tabs.getByRole("link", { name: "Perfil" })).toBeInViewport({ ratio: 1 });
});

test("RF-NUC-63: a 360 px la cabecera del hogar cabe en una fila, sin desbordar", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("household-name")).toBeVisible();
  const header = await page.getByRole("banner").boundingBox();
  expect(header?.height).toBeLessThanOrEqual(72);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});
