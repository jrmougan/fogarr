import { expect, test, type Page } from "@playwright/test";
import { mailsTo, waitForMail, type FakeMail } from "../support/mail";
import { createHome } from "../support/nav";
import { fillSignIn, ownPage, registerPerson } from "../support/person";

// Verificar y cambiar el correo de la cuenta, y dar cuenta a un miembro por correo, contra el servidor
// de correo falso. Cada prueba usa una persona y un hogar NUEVOS y su propia IP.

const uniqueOf = (project: string, retry: number) => `${project}${retry}${Date.now().toString(36)}`;

/** El enlace de un solo uso del mensaje, que apunta a este servidor. */
function confirmLink(mail: FakeMail, origin: string): string {
  const link = /http\S+\/confirm-email#token=[A-Za-z0-9_-]{43}/.exec(mail.text)?.[0] ?? "";
  expect(link.startsWith(`${origin}/confirm-email#token=`), mail.text).toBe(true);
  return link;
}

const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("RF-NUC-176 (web): sin verificar se indica → pedir el enlace → abrirlo no basta → pulsar el botón lo verifica, también a 360 px", async ({ page, browser, baseURL }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  const origin = String(baseURL);
  const ip = `198.18.0.${(testInfo.project.name === "mobile" ? 210 : 200) + testInfo.retry}`;
  const person = await registerPerson(page, origin, "Vera", uniqueOf(testInfo.project.name, testInfo.retry), ip);
  const own = await ownPage(browser, ip, problems);
  await own.setViewportSize({ width: 360, height: 740 });
  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own.getByTestId("dashboard")).toBeVisible();

  await own.goto("/account/security");
  const card = own.getByTestId("account-email");
  await expect(card).toContainText(person.email);
  await expect(own.getByTestId("email-status")).toHaveText("Sin verificar");
  await own.getByTestId("email-verify").click();
  await expect(own.getByTestId("email-verify-sent")).toContainText(`Enlace enviado a ${person.email}`);
  expect(await fitsWidth(own)).toBe(true);

  const link = confirmLink(await waitForMail(person.email, /Verificar tu correo/), origin);
  await own.goto(link);
  // El token se quita de la barra de direcciones nada más leerlo.
  await expect(own).toHaveURL(/\/confirm-email$/);
  await expect(own.getByTestId("confirm-email-submit")).toBeVisible();
  expect(await fitsWidth(own)).toBe(true);
  const security = (await (await own.request.get("/api/v1/me/security")).json()) as { email: { verified: boolean } };
  expect(security.email.verified).toBe(false);

  await own.getByTestId("confirm-email-submit").click();
  await expect(own.getByTestId("confirm-email-done")).toHaveText(`Listo: ${person.email} está verificado`);
  await own.getByRole("link", { name: "Ir a Seguridad" }).click();
  await expect(own.getByTestId("email-status")).toHaveText("Verificado");
  await expect(own.getByTestId("email-verify")).toHaveCount(0);

  // El mismo enlace no sirve dos veces.
  await own.goto(link);
  await own.getByTestId("confirm-email-submit").click();
  await expect(own.getByTestId("confirm-email-invalid")).toBeVisible();
  expect(problems).toEqual([]);
  await own.context().close();
});

test("RF-NUC-177 (web): pedir el cambio → sin sesión el enlace pide entrar → con ella cambia → el anterior recibe los avisos → se entra con el nuevo y no con el viejo", async ({ page, browser, baseURL }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  const origin = String(baseURL);
  const ip = `198.18.0.${(testInfo.project.name === "mobile" ? 230 : 220) + testInfo.retry}`;
  const person = await registerPerson(page, origin, "Celia", uniqueOf(testInfo.project.name, testInfo.retry), ip);
  const next = `nuevo-${person.email}`;
  const own = await ownPage(browser, ip, problems);
  let link = "";

  await test.step("RF-NUC-177 (web): con la contraseña mala no se pide; con la buena, el correo no cambia todavía", async () => {
    await own.goto("/login");
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    await own.goto("/account/security");
    await own.getByTestId("email-change-open").click();
    const form = own.getByTestId("email-change-form");
    await form.getByLabel("Correo nuevo").fill(next);
    await form.getByLabel("Tu contraseña").fill("no-es-la-contraseña");
    await form.getByRole("button", { name: "Enviar el enlace" }).click();
    await expect(own.getByTestId("email-error")).toHaveText("La contraseña actual no es correcta");
    await expect(form.getByLabel("Tu contraseña")).toHaveValue("");
    await form.getByLabel("Tu contraseña").fill(person.password);
    await form.getByRole("button", { name: "Enviar el enlace" }).click();
    await expect(own.getByTestId("email-change-sent")).toContainText(`Si ${next} se puede usar`);
    await own.reload();
    await expect(own.getByTestId("email-pending")).toContainText(next);
    link = confirmLink(await waitForMail(next, /Confirmar tu correo nuevo/), origin);
    const warning = await waitForMail(person.email, /Han pedido cambiar el correo/);
    expect(`${warning.text}${warning.html}`).not.toContain(next);
  });

  await test.step("RF-NUC-177 (web): sin sesión no cambia nada, el token no viaja a /login y el enlace sigue valiendo", async () => {
    const visitor = await ownPage(browser, ip, problems);
    await visitor.goto(link);
    await expect(visitor.getByTestId("confirm-email-sign-in")).toContainText("vuelve a abrir el enlace");
    await expect(visitor.getByTestId("confirm-email-submit")).toHaveCount(0);
    await visitor.getByTestId("confirm-email-sign-in").getByRole("link", { name: "Iniciar sesión" }).click();
    await expect(visitor).toHaveURL(/\/login$/);
    await fillSignIn(visitor, person.email, person.password);
    await expect(visitor.getByTestId("dashboard")).toBeVisible();
    await visitor.goto(link);
    await expect(visitor.getByTestId("confirm-email-change")).toContainText(person.email);
    await expect(visitor.getByTestId("confirm-email-change")).toContainText(next);
    await visitor.getByTestId("confirm-email-submit").click();
    await expect(visitor.getByTestId("confirm-email-done")).toContainText(`el correo de tu cuenta es ahora ${next}`);
    await visitor.getByRole("link", { name: "Ir a Seguridad" }).click();
    await expect(visitor.getByTestId("email-status")).toHaveText("Verificado");
    await expect(visitor.getByTestId("account-email")).toContainText(next);
    await visitor.context().close();
  });

  await test.step("RF-NUC-177 (web): el anterior se entera, sin que se diga el nuevo; las demás sesiones siguen", async () => {
    const changed = await waitForMail(person.email, /El correo de tu cuenta de .* ha cambiado/);
    expect(`${changed.text}${changed.html}`).not.toContain(next);
    expect((await mailsTo(next)).some((mail) => /Han pedido cambiar|ha cambiado/.test(mail.subject))).toBe(false);
    await own.goto("/account");
    await expect(own.getByTestId("account-profile").getByLabel("Correo electrónico")).toHaveValue(next);
  });

  await test.step("RF-NUC-177 (web): se entra con el correo nuevo y no con el viejo", async () => {
    const again = await ownPage(browser, ip, problems);
    await again.goto("/login");
    await fillSignIn(again, person.email, person.password);
    await expect(again.getByTestId("sign-in-error")).toHaveText("Correo o contraseña incorrectos");
    await fillSignIn(again, next, person.password);
    await expect(again.getByTestId("dashboard")).toBeVisible();
    await again.context().close();
  });

  expect(problems).toEqual([]);
  await own.context().close();
});

test("RF-NUC-33, RF-NUC-49 (web): dar cuenta a un miembro por correo: el enlace se enseña, llega y sirve para ocupar su ficha", async ({ page, browser }, testInfo) => {
  test.slow();
  const problems: string[] = [];
  const unique = uniqueOf(testInfo.project.name, testInfo.retry);
  const guest = `abuela-${unique}@fogarr.test`;
  const home = await createHome(page, `Con abuela por correo ${unique}`);
  await page.goto(`${home}/settings/members`);
  const add = page.getByTestId("member-add");
  await add.getByLabel("Nombre").fill("Abuela");
  await add.getByRole("button", { name: "Añadir" }).click();
  await page.getByRole("button", { name: "Dar acceso con una cuenta a Abuela" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Enviar por correo a (opcional)").fill(guest);
  await dialog.getByRole("button", { name: "Crear enlace" }).click();
  await expect(dialog.getByTestId("invite-email")).toHaveText(`Enviada a ${guest}`);
  const link = await dialog.getByTestId("invite-link").inputValue();
  expect(await fitsWidth(page)).toBe(true);

  const mail = await waitForMail(guest, /Tu acceso a un hogar/);
  expect(mail.text).toContain(link);
  expect(mail.text).not.toContain("Abuela");
  const visitor = await ownPage(browser, `198.18.0.${(testInfo.project.name === "mobile" ? 250 : 240) + testInfo.retry}`, problems);
  await visitor.goto(link);
  await expect(visitor.getByTestId("invite-claim")).toBeVisible();
  const register = visitor.getByTestId("register-form");
  await register.getByLabel("Tu nombre").fill("Carmen");
  await register.getByLabel("Correo electrónico").fill(guest);
  await register.getByLabel("Contraseña").fill("e2e-contraseña-de-carmen");
  await register.getByRole("button", { name: "Crear cuenta" }).click();
  await expect(visitor).toHaveURL(new RegExp(`${home}$`));
  await page.goto(`${home}/settings/members`);
  await expect(page.getByTestId("members-active").locator("li")).toHaveCount(2);
  await expect(page.getByRole("button", { name: /^Dar acceso con una cuenta/ })).toHaveCount(0);
  expect(problems).toEqual([]);
  await visitor.context().close();
});
