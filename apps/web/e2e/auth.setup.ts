import { expect, test, type Page } from "@playwright/test";
import { ADMIN, ADMIN_STATE, SETUP_TOKEN } from "./support/account";

// Primer recorrido, antes que ninguna otra prueba y contra una base de datos VACÍA y
// migrada: instalación vacía → asistente → dentro del hogar → salir → entrar. Deja guardada
// la sesión del administrador para el resto de pruebas.

const SESSION_COOKIE = "fogarr_session";

async function signInWith(page: Page, password: string): Promise<void> {
  await page.getByLabel("Correo electrónico").fill(ADMIN.email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

test("RF-NUC-02 y RF-NUC-11: instalación vacía → asistente → dentro del hogar → salir → entrar", async ({ page, request }) => {
  const problems: string[] = [];
  const authRequests: string[] = [];
  page.on("console", (message) => {
    // Un 401 de la API sin sesión es lo esperado; una infracción de la CSP, nunca.
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith("/api/auth/")) authRequests.push(`${response.request().method()} ${pathname} ${response.status()}`);
  });

  const status = (await (await request.get("/api/v1/setup")).json()) as { required: boolean; tokenRequired?: boolean };
  if (!status.required) {
    // En CI la base de datos es siempre nueva: si ya hay usuarios, algo está mal.
    expect(process.env["CI"], "la base de datos de e2e no está vacía").toBeFalsy();
    test.info().annotations.push({
      type: "aviso",
      description: "La base de datos ya tenía usuarios: el asistente no se ha recorrido. Recréala para probarlo.",
    });
  }

  let householdUrl = "";

  if (status.required) {
    await test.step("RF-NUC-02: sin usuarios, cualquier ruta lleva al asistente", async () => {
      for (const path of ["/", "/login", "/h/hogar/expenses", "/households"]) {
        await page.goto(path);
        await expect(page).toHaveURL(/\/setup$/);
        await expect(page.getByTestId("setup")).toBeVisible();
      }
    });

    const wrongToken = "codigo-que-no-es-el-bueno";
    expect(status.tokenRequired).toBe(true);

    await test.step("RF-NUC-02 (a): cuenta, hogar, módulos y resumen", async () => {
      await expect(page.getByTestId("setup-progress")).toHaveText("Paso 1 de 4");
      await page.getByLabel("Código de instalación").fill(wrongToken);
      await page.getByLabel("Nombre").fill(ADMIN.name);
      await page.getByLabel("Correo electrónico").fill(ADMIN.email);
      // Una contraseña de menos de 10 caracteres no deja avanzar.
      await page.getByLabel("Contraseña").fill("corta");
      await page.getByRole("button", { name: "Siguiente" }).click();
      await expect(page.getByTestId("setup-progress")).toHaveText("Paso 1 de 4");
      await page.getByLabel("Contraseña").fill(ADMIN.password);
      await page.getByRole("button", { name: "Siguiente" }).click();

      await expect(page.getByTestId("setup-progress")).toHaveText("Paso 2 de 4");
      await page.getByLabel("Nombre del hogar").fill(ADMIN.household);
      // La zona horaria viene detectada del navegador.
      const browserZone = await page.evaluate(() => new Intl.DateTimeFormat().resolvedOptions().timeZone);
      await expect(page.getByLabel("Zona horaria")).toHaveValue(browserZone);
      await expect(page.getByLabel("Moneda")).toHaveValue("EUR");
      await expect(page.getByLabel("Idioma")).toHaveValue("es");
      await page.getByRole("button", { name: "Siguiente" }).click();

      await expect(page.getByTestId("setup-progress")).toHaveText("Paso 3 de 4");
      // Por defecto, los módulos de `defaultEnabled.HOME`; se quita uno.
      await expect(page.getByRole("checkbox", { name: /Gastos/ })).toBeChecked();
      await page.getByRole("checkbox", { name: /Mascotas/ }).setChecked(false);
      await page.getByRole("button", { name: "Siguiente" }).click();

      await expect(page.getByTestId("setup-progress")).toHaveText("Paso 4 de 4");
      const summary = page.getByTestId("setup-summary");
      await expect(summary).toContainText(ADMIN.email);
      await expect(summary).toContainText(ADMIN.household);
      await expect(summary).not.toContainText("Mascotas");
      await expect(summary).not.toContainText(ADMIN.password);
      await expect(page.getByTestId("setup")).not.toContainText(wrongToken);
    });

    await test.step("RF-NUC-02 (g): el resumen explica la aplicación y la llamada saliente de Expo", async () => {
      await expect(page.getByText(/App Store, Google Play o el APK/)).toBeVisible();
      await expect(page.getByText(/\/account\/devices/)).toBeVisible();
      await expect(page.getByText(/servicio push de Expo/)).toBeVisible();
      await expect(page.getByText(/FOGARR_PUSH=off/)).toBeVisible();
    });

    await test.step("RF-NUC-03: con un código incorrecto vuelve al primer paso, con el error junto al código y sin perder nada", async () => {
      await page.getByRole("button", { name: "Crear la instalación" }).click();
      await expect(page.getByTestId("setup-progress")).toHaveText("Paso 1 de 4");
      await expect(page.getByRole("alert")).toHaveText("El código de instalación no es correcto");
      const code = page.getByLabel("Código de instalación");
      await expect(code).toBeFocused();
      await expect(code).toHaveValue(wrongToken);
      await expect(page.getByLabel("Nombre")).toHaveValue(ADMIN.name);
      await expect(page.getByLabel("Correo electrónico")).toHaveValue(ADMIN.email);
      await expect(page.getByLabel("Contraseña")).toHaveValue(ADMIN.password);
      // El servidor no ha creado nada.
      expect(await (await request.get("/api/v1/setup")).json()).toMatchObject({ required: true });

      await code.fill(SETUP_TOKEN);
      await expect(page.getByRole("alert")).toHaveCount(0);
      await page.getByRole("button", { name: "Siguiente" }).click();
      await expect(page.getByLabel("Nombre del hogar")).toHaveValue(ADMIN.household);
      await page.getByRole("button", { name: "Siguiente" }).click();
      await expect(page.getByRole("checkbox", { name: /Mascotas/ })).not.toBeChecked();
      await page.getByRole("button", { name: "Siguiente" }).click();
      await expect(page.getByTestId("setup-summary")).toContainText(ADMIN.email);
    });

    await test.step("RF-NUC-02 (b): al terminar, dentro del hogar y con la sesión abierta", async () => {
      await page.getByRole("button", { name: "Crear la instalación" }).click();
      await expect(page).toHaveURL(/\/h\/[0-9a-z]+$/);
      await expect(page.getByTestId("household-name")).toHaveText(ADMIN.household);
      await expect(page.getByTestId("dashboard")).toBeVisible();
      householdUrl = new URL(page.url()).pathname;
      const nav = page.getByRole("navigation");
      await expect(nav.locator(`a[href="${householdUrl}/expenses"]`)).toBeVisible();
      await expect(nav.locator(`a[href="${householdUrl}/pets"]`)).toHaveCount(0);
    });

    await test.step("RF-NUC-04 (sin notificaciones): tras el asistente, el panel empieza por «Primeros pasos»", async () => {
      await expect(page.locator("[data-widget]").first()).toHaveAttribute("data-widget", "core.firstSteps");
      const card = page.locator('[data-widget="core.firstSteps"]');
      await expect(card.getByRole("heading", { name: "Primeros pasos" })).toBeVisible();
      await expect(card.getByRole("link", { name: "Invita a quien vive contigo" })).toHaveAttribute("href", `${householdUrl}/settings/invites`);
      await expect(card.getByRole("link", { name: "Empareja tu móvil" })).toHaveAttribute("href", "/account/devices");
    });

    await test.step("RF-NUC-02 (d): con un usuario creado, /setup muestra «no encontrado»", async () => {
      await page.goto("/setup");
      await expect(page.getByTestId("not-found")).toBeVisible();
      const again = await request.post("/api/v1/setup", {
        headers: { origin: new URL(page.url()).origin },
        data: { name: "Otra", email: "otra@fogarr.test", password: ADMIN.password, household: { name: "X", timezone: "UTC", currency: "EUR", locale: "es" } },
      });
      expect(again.status()).toBe(404);
    });
  } else {
    await page.goto("/login");
    await signInWith(page, ADMIN.password);
    await expect(page.getByTestId("dashboard")).toBeVisible();
    householdUrl = new URL(page.url()).pathname;
  }

  await test.step("la cookie de sesión es HttpOnly y SameSite=Lax: el JavaScript de la página no la ve", async () => {
    const cookie = (await page.context().cookies()).find((candidate) => candidate.name === SESSION_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
    expect(await page.evaluate(() => document.cookie)).not.toContain(SESSION_COOKIE);
  });

  await test.step("la sesión sobrevive a una recarga y `/` lleva al hogar", async () => {
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`${householdUrl}$`));
    await page.reload();
    await expect(page.getByTestId("household-name")).toHaveText(ADMIN.household);
  });

  await test.step("RF-NUC-11: cerrar sesión lleva a /login y la zona privada deja de abrirse", async () => {
    await page.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId("instance-name")).toHaveText("Casa de pruebas");
    expect((await page.context().cookies()).find((candidate) => candidate.name === SESSION_COOKIE)).toBeUndefined();
    await page.goto(`${householdUrl}/expenses`);
    await expect(page).toHaveURL(/\/login\?redirect=/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Iniciar sesión");
  });

  await test.step("RF-NUC-11: unas credenciales incorrectas dan un error genérico", async () => {
    await signInWith(page, "no-es-la-contraseña");
    await expect(page.getByTestId("sign-in-error")).toHaveText("Correo o contraseña incorrectos");
    await expect(page).toHaveURL(/\/login\?redirect=/);
  });

  await test.step("RF-NUC-11: entrar de nuevo devuelve a donde se iba", async () => {
    await signInWith(page, ADMIN.password);
    await expect(page).toHaveURL(new RegExp(`${householdUrl}/expenses$`));
    await expect(page.getByTestId("expenses-home")).toBeVisible();
    await expect(page.getByTestId("household-name")).toHaveText(ADMIN.household);
  });

  // La web solo usa de Better Auth el inicio y el cierre de sesión, y ninguno responde 404.
  expect(authRequests.filter((entry) => !/^POST \/api\/auth\/(sign-in\/email|sign-out) (200|401)$/.test(entry))).toEqual([]);
  expect(problems).toEqual([]);
  await page.context().storageState({ path: ADMIN_STATE });
});
