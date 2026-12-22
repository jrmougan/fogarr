import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";

// Tema claro y oscuro: según el sistema, con conmutador manual que se recuerda en el
// navegador. Los colores son los de `@fogarr/core/tokens`.

const LIGHT = "rgb(250, 250, 249)";
const DARK = "rgb(12, 10, 9)";

const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test.describe("con el sistema en oscuro", () => {
  test.use({ colorScheme: "dark" });

  test("RF-NUC-69 (tema): sigue al sistema, el conmutador manual manda y persiste al recargar, sin scripts en línea", async ({ page, context }) => {
    const problems: string[] = [];
    context.on("console", (message) => {
      if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
    });
    const html = page.locator("html");

    await test.step("sin elección manual sigue al sistema: oscuro, y claro si el sistema cambia", async () => {
      await page.goto("/account");
      await expect(page.getByTestId("theme-select")).toHaveValue("system");
      await expect(html).not.toHaveAttribute("data-theme");
      expect(await background(page)).toBe(DARK);
      await page.emulateMedia({ colorScheme: "light" });
      expect(await background(page)).toBe(LIGHT);
      await page.emulateMedia({ colorScheme: "dark" });
      expect(await background(page)).toBe(DARK);
    });

    await test.step("elegir «Claro» cambia el tema al momento aunque el sistema esté en oscuro", async () => {
      await page.getByTestId("theme-select").selectOption("light");
      await expect(html).toHaveAttribute("data-theme", "light");
      expect(await background(page)).toBe(LIGHT);
    });

    await test.step("al recargar sigue en claro, también en otra pantalla", async () => {
      await page.reload();
      await expect(page.getByTestId("theme-select")).toHaveValue("light");
      await expect(html).toHaveAttribute("data-theme", "light");
      expect(await background(page)).toBe(LIGHT);
      await page.goto("/households");
      await expect(html).toHaveAttribute("data-theme", "light");
      expect(await background(page)).toBe(LIGHT);
    });

    await test.step("lo aplica /theme.js antes de que cargue la aplicación: sin su JavaScript ya está en claro", async () => {
      // En una pestaña nueva, donde la aplicación nunca ha arrancado. En la de antes puede estar
      // cargando aún los fragmentos de /households: si se cortan, TanStack Router recarga la
      // página (`lazyRouteComponent`) y esa recarga anula la navegación de la prueba.
      const bare = await context.newPage();
      await bare.route("**/assets/**", (route) => route.abort());
      await bare.goto("/account", { waitUntil: "domcontentloaded" });
      await expect(bare.locator("html")).toHaveAttribute("data-theme", "light");
      expect(await bare.locator('head script[src="/theme.js"]').count()).toBe(1);
      expect(await bare.locator("script:not([src])").count()).toBe(0);
      await bare.close();
    });

    await test.step("elegir «Oscuro» con el sistema en claro también manda; «Según el sistema» devuelve el control", async () => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto("/account");
      await page.getByTestId("theme-select").selectOption("dark");
      await expect(html).toHaveAttribute("data-theme", "dark");
      expect(await background(page)).toBe(DARK);
      await page.getByTestId("theme-select").selectOption("system");
      await expect(html).not.toHaveAttribute("data-theme");
      expect(await background(page)).toBe(LIGHT);
      await page.reload();
      await expect(page.getByTestId("theme-select")).toHaveValue("system");
      await expect(html).not.toHaveAttribute("data-theme");
    });

    expect(problems).toEqual([]);
  });
});

test.describe("sin sesión", () => {
  test.use({ storageState: SIGNED_OUT, colorScheme: "light" });

  test("RF-NUC-69 (tema): el conmutador también está en /login y lo elegido vale al entrar", async ({ page }) => {
    await page.goto("/login");
    expect(await background(page)).toBe(LIGHT);
    await page.getByTestId("theme-select").selectOption("dark");
    expect(await background(page)).toBe(DARK);
    await page.reload();
    await expect(page.getByTestId("theme-select")).toHaveValue("dark");
    expect(await background(page)).toBe(DARK);
  });
});
