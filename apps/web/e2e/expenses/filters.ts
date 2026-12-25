import { expect, type Page } from "@playwright/test";

/** Despliega los filtros del inicio de Gastos (siempre empiezan plegados), si no lo están ya. */
export async function openFilters(page: Page): Promise<void> {
  const toggle = page.getByTestId("filters-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("filter-receipt")).toBeVisible();
}
