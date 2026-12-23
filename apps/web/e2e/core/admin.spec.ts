import { expect, test } from "@playwright/test";
import { ADMIN } from "../support/account";
import { fillSignIn, ownPage } from "../support/person";
import { createAuthenticator } from "../support/totp";

// Administración de la instancia con la administradora (en la primera prueba, en una sesión propia: la
// confirmación con la contraseña es de cada sesión y las demás pruebas comparten la suya) y una persona NUEVA, que se
// crea aquí mismo. No cambia ningún ajuste global (`adminOnly`, cuota por defecto): las demás
// pruebas corren a la vez; eso lo cubren las pruebas de componentes.

test("RF-NUC-18 (crear, desactivar y reactivar), RF-NUC-15 (quitar el segundo factor), RF-NUC-67 (guarda de /admin): crear una cuenta → usar su enlace → quitarle el segundo factor → desactivarla → reactivarla", async ({ browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const person = { name: `Nora ${unique}`, email: `nora-${unique}@fogarr.test`, password: "e2e-contraseña-de-nora" };
  const own = await ownPage(browser, `203.0.113.${(testInfo.project.name === "mobile" ? 160 : 150) + testInfo.retry}`, problems);
  const page = await ownPage(browser, `203.0.113.${(testInfo.project.name === "mobile" ? 180 : 170) + testInfo.retry}`, problems);
  let link = "";
  await page.goto("/login");
  await fillSignIn(page, ADMIN.email, ADMIN.password);
  await expect(page.getByTestId("dashboard")).toBeVisible();

  await test.step("RF-NUC-67: se llega desde la cabecera en escritorio y desde «Mi cuenta» en móvil", async () => {
    await page.goto("/account");
    await expect(page.getByTestId("account-admin")).toBeVisible();
    await expect(page.getByTestId("nav-admin")).toBeVisible({ visible: testInfo.project.name !== "mobile" });
    await page.getByTestId("account-admin").click();
    await expect(page).toHaveURL(/\/admin\/status$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Administración");
  });

  await test.step("RF-NUC-18 (crear): la cuenta nace sin contraseña y su enlace se enseña una vez", async () => {
    await page.getByRole("link", { name: "Usuarios", exact: true }).click();
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    const form = page.getByTestId("admin-user-form");
    await form.getByLabel("Nombre", { exact: true }).fill(person.name);
    await form.getByLabel("Correo electrónico").fill(person.email);
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    // La primera acción delicada pide la contraseña; con la buena, sigue sola. Las demás ya no la piden.
    const confirm = page.getByRole("dialog", { name: "Confirma que eres tú" });
    await confirm.getByLabel("Tu contraseña").fill("no-es-esta-contraseña");
    await confirm.getByLabel("Tu contraseña").press("Enter");
    await expect(confirm.getByTestId("admin-confirm-error")).toContainText("no es correcta");
    await confirm.getByLabel("Tu contraseña").fill(ADMIN.password);
    await confirm.getByLabel("Tu contraseña").press("Enter");
    await expect(confirm).toHaveCount(0);
    link = await page.getByTestId("admin-password-link-value").inputValue();
    expect(link).toContain("/reset-password#token=");
    await expect(page.getByTestId("admin-password-link")).toContainText("fogarr no envía este enlace");
    await page.getByRole("button", { name: "Ya lo he copiado" }).click();
    await expect(page.getByTestId("admin-password-link")).toHaveCount(0);

    await page.getByLabel("Buscar por nombre o correo").fill(person.email);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    const rows = page.getByTestId("admin-users-list").getByRole("link");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Sin contraseña todavía");
    await rows.click();
    await expect(page).toHaveURL(/\/admin\/users\/[0-9a-z]+$/);
    await expect(page.getByRole("heading", { level: 2, name: person.name })).toBeVisible();
  });

  await test.step("RF-NUC-18 (crear): con el enlace, la persona fija su contraseña y entra", async () => {
    await own.goto(link);
    const form = own.getByTestId("reset-form");
    await form.getByLabel("Contraseña nueva", { exact: true }).fill(person.password);
    await form.getByLabel("Repite la contraseña nueva").fill(person.password);
    await form.getByRole("button", { name: "Guardar la contraseña" }).click();
    await expect(own.getByTestId("reset-done")).toBeVisible();
    await own.getByRole("link", { name: "Volver a iniciar sesión" }).click();
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
  });

  await test.step("RF-NUC-67: quien no administra no ve el enlace, y /admin no existe", async () => {
    const asked: string[] = [];
    own.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/v1/admin")) asked.push(request.url());
    });
    await own.goto("/account");
    await expect(own.getByTestId("account")).toBeVisible();
    await expect(own.getByTestId("account-admin")).toHaveCount(0);
    await expect(own.getByTestId("nav-admin")).toHaveCount(0);
    for (const path of ["/admin", "/admin/users", "/admin/backups"]) {
      await own.goto(path);
      await expect(own.getByTestId("not-found")).toBeVisible();
      await expect(own.getByTestId("admin")).toHaveCount(0);
    }
    expect(asked).toEqual([]);
    expect((await own.request.get("/api/v1/admin/users")).status()).toBe(404);
  });

  await test.step("RF-NUC-15, RF-NUC-18 (quitar el segundo factor): pierde el móvil, se lo quitan y entra solo con la contraseña", async () => {
    const headers = { origin: String(baseURL) };
    const started = await own.request.post("/api/v1/me/two-factor", { headers, data: { password: person.password } });
    expect(started.status()).toBe(201);
    const { secret } = (await started.json()) as { secret: string };
    expect((await own.request.post("/api/v1/me/two-factor/confirm", { headers, data: { code: await createAuthenticator(secret).next() } })).status()).toBe(200);

    await page.reload();
    await page.getByRole("button", { name: "Quitar la verificación en dos pasos" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`${person.name} recibirá un aviso en fogarr`);
    await dialog.getByRole("button", { name: "Quitar", exact: true }).click();
    await expect(page.getByTestId("admin-user-done")).toBeVisible();
    await expect(page.getByRole("button", { name: "Quitar la verificación en dos pasos" })).toHaveCount(0);

    await own.goto("/account");
    await expect(own).toHaveURL(/\/login\?redirect=/);
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("account")).toBeVisible();
    await expect(own.getByTestId("second-factor")).toHaveCount(0);
  });

  await test.step("RF-NUC-18 (desactivar): su sesión queda fuera y no puede volver a entrar", async () => {
    await page.reload();
    await page.getByRole("button", { name: "Desactivar la cuenta" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Se cerrará su sesión en todos los navegadores");
    await dialog.getByRole("button", { name: "Desactivar", exact: true }).click();
    await expect(page.getByTestId("admin-user-done")).toContainText("Cuenta desactivada");
    await expect(page.getByTestId("admin-user-badges")).toContainText("Desactivada");

    await own.goto("/account");
    await expect(own).toHaveURL(/\/login\?redirect=/);
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("sign-in-error")).toHaveText("Correo o contraseña incorrectos");
  });

  await test.step("RF-NUC-18 (reactivar): vuelve a entrar con su contraseña", async () => {
    await page.getByRole("button", { name: "Reactivar la cuenta" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Reactivar", exact: true }).click();
    await expect(page.getByTestId("admin-user-done")).toHaveText("Cuenta reactivada");
    await own.goto("/login");
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
  });

  expect(problems).toEqual([]);
  await own.context().close();
  await page.context().close();
});

test("RF-NUC-05 (estado), RF-NUC-133 (lista de copias), RF-NUC-68 y RF-NUC-77 (cuota de un hogar): estado, copias y cuota, sin desbordar la pantalla", async ({ page, baseURL }, testInfo) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await test.step("RF-NUC-05: cada comprobación con su texto, y el espacio usado", async () => {
    await page.goto("/admin/status");
    await expect(page.getByTestId("admin-status-summary")).toHaveText(/cosas? que revisar|Todo en orden/);
    for (const id of ["worker", "backup", "disk", "https", "push", "pairing", "ocr", "mail", "version"]) await expect(page.locator(`[data-check="${id}"]`)).toBeVisible();
    // El entorno de estas pruebas: push apagado y OCR configurado.
    await expect(page.locator('[data-check="push"]')).toContainText("Avisos en el móvil desactivados");
    await expect(page.locator('[data-check="ocr"]')).toContainText("no que la clave funcione");
    await expect(page.getByTestId("admin-storage")).toContainText("Base de datos");
    await expect(page.getByTestId("admin")).not.toContainText("core.admin.");
    await fits();
  });

  await test.step("RF-NUC-133: programación, avisos y ninguna descarga", async () => {
    await page.getByRole("link", { name: "Copias", exact: true }).click();
    await expect(page.getByTestId("admin-backup-schedule")).toContainText("Todos los días a las 03:00");
    await expect(page.getByTestId("admin-backup-notice")).toContainText("no los ficheros adjuntos");
    await expect(page.getByTestId("admin-backup-keep")).toContainText("Se guardan las 5 últimas copias que pidas aquí");
    await expect(page.locator("a[download]")).toHaveCount(0);
    await fits();
  });

  await test.step("RF-NUC-68 y RF-NUC-77: la cuota de un hogar se ve en sus ajustes", async () => {
    const name = `Cuota ${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
    const created = await page.request.post("/api/v1/households", { headers: { origin: String(baseURL) }, data: { name, type: "HOME" } });
    expect(created.status()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await page.getByRole("link", { name: "Hogares", exact: true }).click();
    const row = page.locator(`[data-household="${id}"]`);
    await expect(row).toContainText(name);
    await row.getByRole("button", { name: `Cambiar la cuota de ${name}` }).click();
    await row.getByLabel("Cuota de adjuntos, en MB").fill("5");
    await row.getByRole("button", { name: "Guardar" }).click();
    await expect(row.getByTestId("admin-household-quota")).toHaveText(/Cuota propia: 5\sMB/);
    await fits();
    await page.goto(`/h/${id}/settings`);
    await expect(page.getByTestId("settings-storage")).toHaveText(/0\s\S+ de 5\sMB/);
  });

  await test.step("RF-NUC-67 (ajustes): se ven los ajustes y las variables de entorno", async () => {
    await page.goto("/admin/settings");
    await expect(page.getByLabel("Quién puede crear hogares")).toHaveValue(/anyUser|adminOnly/);
    await expect(page.getByTestId("admin-environment")).toContainText("Casa de pruebas");
    await fits();
  });

  expect(problems).toEqual([]);
});
