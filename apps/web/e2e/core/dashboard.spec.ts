import { expect, test, type Page } from "@playwright/test";
import { closeMore, createHome, expectNoNavLink, hasBottomBar, moduleNav, navLink, openMore, setModule } from "../support/nav";

// Navegación y panel del hogar con la sesión de la administradora, en un hogar NUEVO por
// prueba y proyecto (no toca el del asistente, que usan en paralelo las demás). El proyecto
// `chromium` ve la barra lateral; el proyecto `mobile`, la barra inferior con «Más».

const MODULES = ["expenses", "lists", "pets", "vehicles", "maintenance"] as const;

/** Módulos enlazados (su entrada principal), en orden, dentro de un contenedor de navegación. */
async function modulesIn(page: Page, testId: string): Promise<string[]> {
  return page.getByTestId(testId).locator('a[data-module][data-placement="primary"]').evaluateAll((links) => links.map((link) => link.getAttribute("data-module") ?? ""));
}

/** Entradas secundarias (`data-nav`), en orden, dentro de un contenedor de navegación. */
async function secondaryIn(page: Page, testId: string): Promise<string[]> {
  return page.getByTestId(testId).locator('a[data-placement="secondary"]').evaluateAll((links) => links.map((link) => link.getAttribute("data-nav") ?? ""));
}

/** Los apartados con pantalla de cada módulo (`data-nav`), en su orden. */
const SECTIONS: Record<(typeof MODULES)[number], string[]> = {
  expenses: ["expenses.balances", "expenses.budgets", "expenses.recurring", "expenses.categories", "expenses.settings"],
  lists: [],
  pets: ["pets.care", "pets.supplies", "pets.insurance", "pets.settings"],
  vehicles: ["vehicles.settings"],
  maintenance: ["maintenance.assets", "maintenance.issues", "maintenance.contracts", "maintenance.tasks", "maintenance.chores"],
};

/** Lo marcado como página actual dentro de un contenedor de navegación. */
async function currentIn(page: Page, testId: string): Promise<string[]> {
  return page.getByTestId(testId).locator("[aria-current]").evaluateAll((links) => links.map((link) => link.getAttribute("data-nav") ?? link.textContent?.trim() ?? ""));
}

/** Identificadores de los widgets del panel, en el orden en que se pintan. */
async function widgetIds(page: Page): Promise<string[]> {
  await expect(page.getByTestId("dashboard")).toBeVisible();
  return page.locator("[data-widget]").evaluateAll((slots) => slots.map((slot) => slot.getAttribute("data-widget") ?? ""));
}

function watchCsp(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-62 (web), RF-NUC-64 (sin «Primeros pasos»): la navegación y el panel salen de los módulos activos y cambian al activar o desactivar uno", async ({ page }, testInfo) => {
  const problems: string[] = [];
  watchCsp(page, problems);
  const home = await createHome(page, `Panel ${testInfo.project.name} ${testInfo.retry}`);
  const mobile = await hasBottomBar(page);

  await test.step("RF-NUC-62 (web): escritorio, barra lateral con los módulos; móvil, barra inferior con «Inicio», 3 módulos y «Más»", async () => {
    if (mobile) {
      await expect(page.getByTestId("nav-sidebar")).toBeHidden();
      expect(await modulesIn(page, "nav-bottom")).toEqual(["expenses", "lists", "pets"]);
      await expect(page.getByTestId("nav-bottom").getByRole("link", { name: "Inicio" })).toBeVisible();
      const sheet = await openMore(page);
      expect(await modulesIn(page, "nav-more-sheet")).toEqual(["vehicles", "maintenance"]);
      // «Más» lleva los apartados de todos los módulos, sin abrir ninguno; la barra, ninguno.
      expect(await secondaryIn(page, "nav-bottom")).toEqual([]);
      expect(await secondaryIn(page, "nav-more-sheet")).toEqual(Object.values(SECTIONS).flat());
      // Los de un módulo que está en la barra van bajo su nombre.
      await expect(sheet.getByRole("list", { name: "Gastos" }).getByRole("link")).toHaveCount(SECTIONS.expenses.length);
      await expect(sheet.getByRole("list", { name: "Vehículos" }).getByRole("link")).toHaveCount(SECTIONS.vehicles.length);
      await expect(sheet.getByRole("link", { name: "Ajustes", exact: true })).toBeVisible();
      // Un módulo de «Más» se abre desde la hoja, que se cierra al navegar.
      await sheet.locator(`a[href="${home}/vehicles"]`).click();
      await expect(page.getByTestId("module-vehicles")).toBeVisible();
      await expect(sheet).toBeHidden();
      await page.getByTestId("nav-bottom").getByRole("link", { name: "Inicio" }).click();
    } else {
      await expect(page.getByTestId("nav-bottom")).toBeHidden();
      await expect(page.getByTestId("nav-more")).toBeHidden();
      expect(await modulesIn(page, "nav-sidebar")).toEqual([...MODULES]);
      expect(await secondaryIn(page, "nav-sidebar")).toEqual([]);
      await expect(page.getByTestId("nav-sidebar").getByRole("link", { name: "Inicio" })).toBeVisible();
      await expect(page.getByTestId("nav-sidebar").getByRole("link", { name: "Ajustes", exact: true })).toBeVisible();
    }
  });

  await test.step("RF-NUC-64 (c), RF-NUC-64 (d): el panel pinta los widgets de los módulos activos, por orden, entre «Próximamente» y «Actividad reciente», del núcleo", async () => {
    const ids = await widgetIds(page);
    expect(ids).toEqual([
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
    ]);
    // `small` ocupa media anchura; `wide`, la anchura completa.
    const small = await page.locator('[data-widget="expenses.balance"]').boundingBox();
    const wide = await page.locator('[data-widget="expenses.recent"]').boundingBox();
    expect(small && wide && small.width < wide.width / 2 + 1 && small.width > wide.width / 2 - 16).toBe(true);
  });

  await test.step("RF-NUC-62 (web): desactivar un módulo lo quita de la navegación y del panel en la siguiente navegación", async () => {
    await setModule(page, home, /Gastos/, false);
    await expectNoNavLink(page, `${home}/expenses`);
    if (mobile) {
      // «Vehículos» sube a la barra y «Más» se queda con «Mantenimiento».
      expect(await modulesIn(page, "nav-bottom")).toEqual(["lists", "pets", "vehicles"]);
      await openMore(page);
      expect(await modulesIn(page, "nav-more-sheet")).toEqual(["maintenance"]);
      await closeMore(page);
    } else {
      expect(await modulesIn(page, "nav-sidebar")).toEqual(["lists", "pets", "vehicles", "maintenance"]);
      expect(await secondaryIn(page, "nav-sidebar")).toEqual([]);
    }
    await moduleNav(page).getByRole("link", { name: "Inicio" }).click();
    const ids = await widgetIds(page);
    expect(ids.filter((id) => id.startsWith("expenses."))).toEqual([]);
    expect(ids.slice(0, 2)).toEqual(["core.upcoming", "lists.overview"]);
  });

  await test.step("RF-NUC-62 (web): activarlo de nuevo lo devuelve a su sitio", async () => {
    await setModule(page, home, /Gastos/, true);
    await expect(await navLink(page, `${home}/expenses`)).toBeVisible();
    expect(await modulesIn(page, mobile ? "nav-bottom" : "nav-sidebar")).toEqual(mobile ? ["expenses", "lists", "pets"] : [...MODULES]);
  });

  await test.step("RF-NUC-64 (a) (solo «Actividad reciente»): el widget del núcleo enseña las últimas entradas, la más reciente primero", async () => {
    await moduleNav(page).getByRole("link", { name: "Inicio" }).click();
    const activity = page.locator('[data-widget="core.activity"]');
    await expect(activity.getByRole("heading", { name: "Actividad reciente" })).toBeVisible();
    const entries = activity.getByTestId("activity-list").getByRole("listitem");
    await expect(entries.first()).toContainText("Se activó el módulo Gastos");
    await expect(entries.nth(1)).toContainText("Se desactivó el módulo Gastos");
    expect(await entries.count()).toBeLessThanOrEqual(5);
  });

  await test.step("RF-NUC-64 (e): con todos los módulos desactivados, el panel lo explica y enlaza a «Módulos»", async () => {
    for (const label of [/Gastos/, /Listas/, /Mascotas/, /Vehículos/, /Mantenimiento/]) await setModule(page, home, label, false);
    await moduleNav(page).getByRole("link", { name: "Inicio" }).click();
    await expect(page.getByTestId("dashboard-empty")).toBeVisible();
    expect(await widgetIds(page)).toEqual(["core.upcoming", "core.activity"]);
    expect(await modulesIn(page, mobile ? "nav-bottom" : "nav-sidebar")).toEqual([]);
    // «Más» sigue existiendo aunque no quede ningún módulo.
    if (mobile) {
      await expect((await openMore(page)).getByRole("link", { name: "Ajustes", exact: true })).toBeVisible();
      await closeMore(page);
    }
    await page.getByRole("main").getByRole("link", { name: "Módulos" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/settings/modules$`));
  });

  expect(problems).toEqual([]);
});

test("RF-NUC-62 (web): cada apartado se alcanza desde su módulo y solo una entrada está marcada como actual", async ({ page }, testInfo) => {
  const home = await createHome(page, `Apartados ${testInfo.project.name} ${testInfo.retry}`);
  const mobile = await hasBottomBar(page);
  const nav = mobile ? "nav-more-sheet" : "nav-sidebar";
  const allSections = Object.values(SECTIONS).flat();

  await test.step("desde «Inicio»: en móvil se llega a «Saldos» por «Más»; en escritorio no sale hasta abrir Gastos", async () => {
    if (mobile) {
      await (await openMore(page)).getByRole("link", { name: "Saldos", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${home}/expenses/balances(\\?.*)?$`));
      await expect(page.getByTestId("nav-more-sheet")).toBeHidden();
    } else {
      await expect(await navLink(page, `${home}/expenses`)).toBeVisible();
      await expectNoNavLink(page, `${home}/expenses/balances`);
    }
  });

  for (const module of MODULES) {
    await test.step(module, async () => {
      for (const section of SECTIONS[module]) {
        // Siempre desde la portada del módulo, por la navegación que se ve.
        await (await navLink(page, `${home}/${module}`)).click();
        await expect(page).toHaveURL(new RegExp(`${home}/${module}(\\?.*)?$`));
        if (mobile) await openMore(page);
        await expect.poll(() => secondaryIn(page, nav)).toEqual(mobile ? allSections : SECTIONS[module]);
        const link = page.getByTestId(nav).locator(`a[data-nav="${section}"]`);
        const href = (await link.getAttribute("href")) ?? "";
        await link.click();
        await expect(page).toHaveURL(new RegExp(`${href}(\\?.*)?$`));
        await expect(page.getByRole("main").getByRole("heading").first()).toBeVisible();
        if (mobile) await openMore(page);
        await expect.poll(() => currentIn(page, nav)).toEqual([section]);
        if (mobile) await closeMore(page);
      }
    });
  }

  await test.step("fuera de los módulos la barra lateral no enseña apartados, «Más» sí, y la entrada del núcleo es la única actual", async () => {
    await page.goto(`${home}/calendar`);
    if (mobile) await openMore(page);
    await expect.poll(() => currentIn(page, nav)).toEqual(["Calendario"]);
    expect(await secondaryIn(page, nav)).toEqual(mobile ? allSections : []);
  });
});

test("RF-NUC-62 (web), RF-NUC-64 (c): sin los permisos de un módulo, el miembro no ve su entrada ni sus widgets", async ({ page }, testInfo) => {
  const home = await createHome(page, `Permisos ${testInfo.project.name} ${testInfo.retry}`);
  await expect(await navLink(page, `${home}/pets`)).toBeVisible();
  await closeMore(page);
  expect((await widgetIds(page)).filter((id) => id.startsWith("pets."))).toEqual(["pets.today", "pets.upcoming"]);

  // El acceso por módulo (RF-NUC-36) es v1 y ningún rol de hoy carece de los permisos de
  // lectura de un módulo: se simula quitando de la respuesta de `households.get` los
  // permisos de «Mascotas» y de la actividad. Lo que se prueba es la web: pinta solo lo que
  // los permisos efectivos permiten.
  const id = home.split("/").at(-1);
  await page.route(new RegExp(`/api/v1/households/${id}$`), async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { permissions: string[] };
    body.permissions = body.permissions.filter((permission) => !permission.startsWith("pets.") && permission !== "core.activity.read");
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await expect(page.getByTestId("household-name")).toBeVisible();
  await expectNoNavLink(page, `${home}/pets`);
  const ids = await widgetIds(page);
  expect(ids.filter((widget) => widget.startsWith("pets."))).toEqual([]);
  expect(ids).not.toContain("core.activity");
  // El resto sigue en su sitio.
  await expect(await navLink(page, `${home}/vehicles`)).toBeVisible();
  expect(ids).toContain("vehicles.upcoming");
});

test("RF-NUC-64 (b): si un widget falla, el resto del panel se ve y el fallido se puede reintentar", async ({ page }, testInfo) => {
  const home = await createHome(page, `Fallo ${testInfo.project.name} ${testInfo.retry}`);
  const id = home.split("/").at(-1);
  let failing = true;
  let calls = 0;
  await page.route(new RegExp(`/api/v1/households/${id}/activity`), async (route) => {
    calls += 1;
    if (failing) await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    else await route.continue();
  });
  await page.reload();

  const activity = page.locator('[data-widget="core.activity"]');
  await expect(activity.getByRole("alert")).toHaveText("No se ha podido cargar");
  await expect(activity.getByRole("heading", { name: "Actividad reciente" })).toBeVisible();
  // El resto del panel y la navegación siguen en pie.
  await expect(page.locator('[data-widget="expenses.balance"]').getByRole("heading")).toBeVisible();
  await expect(page.locator("[data-widget]")).toHaveCount(12);
  await expect(page.getByTestId("widget-error")).toHaveCount(1);
  await expect(await navLink(page, `${home}/lists`)).toBeVisible();

  failing = false;
  const before = calls;
  await activity.getByRole("button", { name: "Reintentar" }).click();
  await expect(activity.getByTestId("activity-list")).toContainText("Se creó el hogar");
  await expect(page.getByTestId("widget-error")).toHaveCount(0);
  expect(calls).toBeGreaterThan(before);
});
