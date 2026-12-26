import { expect, test } from "@playwright/test";
import { ADMIN } from "../support/account";
import { mailsTo, waitForMail } from "../support/mail";
import { fillSignIn, ownPage, registerPerson } from "../support/person";

// El correo opcional y las preferencias de avisos, contra el servidor de correo falso
// (`support/fake-smtp-server.mjs`). Cada prueba usa una persona NUEVA o un hogar NUEVO.

const uniqueOf = (project: string, retry: number) => `${project}${retry}${Date.now().toString(36)}`;

test("RF-NUC-13 (por correo): olvidar la contraseña → pedir el enlace → fijar una nueva → entrar con ella", async ({ page, browser, baseURL }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  const ip = `192.0.2.${(testInfo.project.name === "mobile" ? 20 : 10) + testInfo.retry}`;
  const person = await registerPerson(page, String(baseURL), "Olga", uniqueOf(testInfo.project.name, testInfo.retry), ip);
  const stranger = `nadie-${person.email}`;
  const password = "e2e-contraseña-recuperada";
  const own = await ownPage(browser, ip, problems);
  const ask = async (email: string) => {
    await own.goto("/login");
    const forgot = own.getByRole("link", { name: "¿Has olvidado la contraseña?" });
    // Hasta saber que la instancia envía correo, el enlace lleva a la explicación.
    await expect(forgot).toHaveAttribute("href", "/forgot-password");
    await forgot.click();
    await expect(own).toHaveURL(/\/forgot-password$/);
    // La dirección cambia antes que la página, y `/login` tiene un campo con la misma etiqueta.
    const form = own.getByTestId("forgot-password-form");
    await form.getByLabel("Correo electrónico").fill(email);
    await form.getByRole("button", { name: "Enviar el enlace" }).click();
    await expect(own.getByTestId("forgot-password-done")).toContainText("Si hay una cuenta con contraseña con ese correo");
    return own.getByTestId("forgot-password-done").textContent();
  };

  // Con cuenta y sin ella se lee lo mismo.
  expect(await ask(stranger)).toBe(await ask(person.email));

  const mail = await waitForMail(person.email, /Cambiar tu contraseña/);
  expect(await mailsTo(stranger)).toEqual([]);
  const link = /http\S+\/reset-password#token=[A-Za-z0-9_-]{43}/.exec(mail.text)?.[0];
  expect(link).toBeTruthy();
  expect(String(link).startsWith(`${baseURL}/`)).toBe(true);

  await own.goto(String(link));
  const form = own.getByTestId("reset-form");
  await form.getByLabel("Contraseña nueva", { exact: true }).fill(password);
  await form.getByLabel("Repite la contraseña nueva").fill(password);
  await form.getByRole("button", { name: "Guardar la contraseña" }).click();
  await expect(own.getByTestId("reset-done")).toBeVisible();
  await own.getByRole("link", { name: "Volver a iniciar sesión" }).click();
  await fillSignIn(own, person.email, password);
  await expect(own.getByTestId("dashboard")).toBeVisible();
  expect(problems).toEqual([]);
  await own.context().close();
});

test("RF-NUC-49: la invitación se envía por correo, y el enlace se enseña igualmente", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const unique = uniqueOf(testInfo.project.name, testInfo.retry);
  const guest = `invitada-${unique}@fogarr.test`;
  const created = await page.request.post("/api/v1/households", { headers: { origin: String(baseURL) }, data: { name: `Correo ${unique}`, type: "HOME" } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };

  await page.goto(`/h/${id}/settings/invites`);
  const form = page.getByTestId("invite-create");
  await form.getByLabel("Enviar por correo a (opcional)").fill(guest);
  await form.getByRole("button", { name: "Crear enlace" }).click();
  await expect(page.getByTestId("invite-email")).toHaveText(`Enviada a ${guest}`);
  const link = await page.getByTestId("invite-link").inputValue();
  await expect(page.getByTestId("invites-list").locator("li")).toContainText(`Enviada a ${guest}`);

  const mail = await waitForMail(guest, /Te han invitado/);
  expect(mail.text).toContain(link);
  const visitor = await ownPage(browser, `192.0.2.${(testInfo.project.name === "mobile" ? 40 : 30) + testInfo.retry}`, problems);
  await visitor.goto(link);
  await expect(visitor.getByTestId("register-form")).toBeVisible();
  expect(problems).toEqual([]);
  await visitor.context().close();
});

test("RF-NUC-94 (web): elegir por módulo, silenciar un hogar y que siga así al volver, también a 360 px", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const ip = `192.0.2.${(testInfo.project.name === "mobile" ? 60 : 50) + testInfo.retry}`;
  const unique = uniqueOf(testInfo.project.name, testInfo.retry);
  const person = await registerPerson(page, String(baseURL), "Pilar", unique, ip);
  const own = await ownPage(browser, ip, problems);
  await own.setViewportSize({ width: 360, height: 740 });
  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own.getByTestId("dashboard")).toBeVisible();
  await own.getByTestId("nav-notifications").click();
  await own.getByTestId("notifications-choose").click();
  await expect(own).toHaveURL(/\/account\/notifications$/);

  const household = `Pilar ${unique}`;
  const region = own.getByRole("region", { name: household });
  const reminders = region.getByRole("switch", { name: `Correo: Recordatorios, en ${household}` });
  const expenses = region.getByRole("switch", { name: `Correo: Gastos, en ${household}` });
  const mute = region.getByRole("switch", { name: `Silenciar este hogar: ${household}` });
  /** Pulsa y espera a que el servidor lo haya guardado: lo que se ve cambia antes. */
  const press = async (control: typeof mute) => {
    const saved = own.waitForResponse((response) => response.request().method() === "PUT" && response.url().endsWith("/me/notification-preferences"));
    await control.click();
    expect((await saved).status()).toBe(200);
  };

  await expect(reminders).toBeChecked();
  await expect(expenses).not.toBeChecked();
  // Estas pruebas corren con `FOGARR_PUSH=off`: esa columna no existe.
  await expect(region.getByRole("columnheader", { name: "Aplicación" })).toHaveCount(0);
  expect(await own.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  await press(expenses);
  await press(mute);
  await own.reload();
  await expect(mute).toBeChecked();
  await expect(expenses).toBeChecked();
  await expect(expenses).toBeDisabled();
  await press(mute);
  await own.reload();
  await expect(mute).not.toBeChecked();
  await expect(expenses).toBeChecked();
  await expect(expenses).toBeEnabled();
  expect(problems).toEqual([]);
  await own.context().close();
});

test("RF-NUC-05 (correo): la prueba de envío dice a quién ha ido y el estado pasa a «funciona»", async ({ page }) => {
  await page.goto("/admin/status");
  await page.getByTestId("admin-mail-test").click();
  await expect(page.getByTestId("admin-mail-test-sent")).toContainText(`Enviado a ${ADMIN.email}`);
  await expect(page.locator('[data-check="mail"]', { hasText: "El correo funciona" })).toBeVisible();
  await waitForMail(ADMIN.email, /Prueba de correo/);
});
