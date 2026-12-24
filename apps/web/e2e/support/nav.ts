import { expect, type Locator, type Page } from "@playwright/test";

// La navegación del hogar tiene dos formas (RF-NUC-62): barra lateral en escritorio y, por
// debajo de 1024 px, barra inferior con «Más». Estas ayudas dejan que una misma prueba
// valga para los dos proyectos (`chromium` y `mobile`).

/** La navegación de módulos que se ve: la barra lateral o la barra inferior. */
export function moduleNav(page: Page): Locator {
  return page.getByRole("navigation", { name: "Módulos" });
}

/** `true` si la página se está viendo con la barra inferior (móvil). */
export async function hasBottomBar(page: Page): Promise<boolean> {
  await expect(moduleNav(page)).toBeVisible();
  return page.getByTestId("nav-bottom").isVisible();
}

/** Abre la hoja «Más» (solo existe con la barra inferior) y la devuelve. */
export async function openMore(page: Page): Promise<Locator> {
  const sheet = page.getByTestId("nav-more-sheet");
  if (!(await sheet.isVisible())) await page.getByTestId("nav-more").click();
  await expect(sheet).toBeVisible();
  return sheet;
}

export async function closeMore(page: Page): Promise<void> {
  const sheet = page.getByTestId("nav-more-sheet");
  if (await sheet.isVisible()) await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
}

/**
 * Enlace visible a una ruta del hogar: en la barra lateral, en la barra inferior o, si no
 * cabe en ella, en la hoja «Más» (que se abre).
 */
export async function navLink(page: Page, href: string): Promise<Locator> {
  const link = moduleNav(page).locator(`a[href="${href}"]`);
  if (!(await hasBottomBar(page)) || (await link.count()) > 0) return link;
  // La barra se repinta tras activar un módulo (y cargar sus textos): se le da un momento
  // antes de darlo por ausente y buscarlo en «Más».
  try {
    await link.first().waitFor({ state: "attached", timeout: 1500 });
    return link;
  } catch {
    return (await openMore(page)).locator(`a[href="${href}"]`);
  }
}

/** Comprueba que NO hay enlace a una ruta del hogar, tampoco dentro de «Más». */
export async function expectNoNavLink(page: Page, href: string): Promise<void> {
  await expect(moduleNav(page).locator(`a[href="${href}"]`)).toHaveCount(0);
  if (!(await hasBottomBar(page))) return;
  await expect((await openMore(page)).locator(`a[href="${href}"]`)).toHaveCount(0);
  await closeMore(page);
}

/** Abre los ajustes del hogar desde la navegación. */
export async function openSettings(page: Page): Promise<void> {
  if (await hasBottomBar(page)) await (await openMore(page)).getByTestId("more-settings").click();
  else await page.getByTestId("nav-settings").click();
}

/** Crea un hogar de tipo «Casa» (todos los módulos) y devuelve su ruta `/h/<id>`. */
export async function createHome(page: Page, name: string): Promise<string> {
  await page.goto("/households/new");
  await page.getByLabel("Nombre del hogar").fill(name);
  await expect(page.getByLabel("Tipo de hogar")).toHaveValue("HOME");
  await page.getByRole("button", { name: "Crear hogar" }).click();
  await expect(page).toHaveURL(/\/h\/[0-9a-z]+$/);
  await expect(page.getByTestId("household-name")).toHaveText(name);
  return new URL(page.url()).pathname;
}

/** Abre la hoja del botón «+» (en la barra inferior o en la lateral, la que se vea) y la devuelve. */
export async function openQuickActions(page: Page): Promise<Locator> {
  await page.getByTestId((await hasBottomBar(page)) ? "nav-quick" : "nav-quick-sidebar").click();
  const sheet = page.getByTestId("quick-actions-sheet");
  await expect(sheet).toBeVisible();
  return sheet;
}

/** Activa o desactiva un módulo desde `/h/{id}/settings/modules` (desactivar pide confirmación). */
export async function setModule(page: Page, home: string, label: RegExp, enabled: boolean): Promise<void> {
  if (new URL(page.url()).pathname !== `${home}/settings/modules`) await page.goto(`${home}/settings/modules`);
  const toggle = page.getByRole("switch", { name: label });
  await expect(toggle).toBeChecked({ checked: !enabled });
  await toggle.click();
  if (!enabled) await page.getByRole("dialog").getByRole("button", { name: "Desactivar" }).click();
  await expect(toggle).toBeChecked({ checked: enabled });
}
