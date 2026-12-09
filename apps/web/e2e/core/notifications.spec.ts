import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";

// Recorrido de la campana: la propietaria crea un hogar NUEVO y una invitación → una segunda
// persona se registra con el enlace → la propietaria ve el contador en la campana y el punto
// en el selector de hogares, abre la bandeja, sigue el aviso hasta los miembros y lo marca
// todo como leído. Cada proyecto usa su propio hogar y su propio correo.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-63 (campana), RF-NUC-90 (web), RF-NUC-48 (aviso): alguien se une con una invitación → la campana cuenta el aviso → la bandeja lo enseña y lleva a los miembros → «Marcar todo como leído» apaga el contador", async ({ page, browser }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const household = `Avisos ${unique}`;
  const guest = { name: `Leo ${testInfo.project.name}`, email: `leo-${unique}@fogarr.test`, password: "e2e-otra-contraseña-larga" };
  // Quienes se registran se presentan con su propia IP: el registro y la vista previa de una
  // invitación tienen un límite por IP que comparten todas las pruebas (127.0.0.1).
  const ip = `198.51.100.${testInfo.project.name === "mobile" ? 141 : 140}`;
  const visitorOptions = { storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } };
  let home = "";
  let link = "";

  await test.step("RF-NUC-63 (campana): un hogar recién creado tiene la campana sin contador y la bandeja vacía", async () => {
    await page.goto("/households/new");
    await page.getByLabel("Nombre del hogar").fill(household);
    await page.getByRole("button", { name: "Crear hogar" }).click();
    await expect(page.getByTestId("household-name")).toHaveText(household);
    home = new URL(page.url()).pathname;
    const bell = page.getByTestId("nav-notifications");
    await expect(bell).toHaveAccessibleName("Notificaciones");
    await expect(page.getByTestId("notifications-unread")).toHaveCount(0);
    await bell.click();
    await expect(page).toHaveURL(new RegExp(`${home}/notifications$`));
    await expect(page.getByTestId("notifications-empty")).toContainText("No tienes notificaciones");
    await expect(page.getByTestId("notifications-mark-all")).toBeDisabled();
  });

  await test.step("la propietaria crea una invitación y otra persona se registra con ella", async () => {
    await page.goto(`${home}/settings/invites`);
    await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
    link = await page.getByTestId("invite-link").inputValue();

    const context = await browser.newContext(visitorOptions);
    const visitor = await context.newPage();
    watch(visitor, problems);
    await visitor.goto(link);
    const form = visitor.getByTestId("register-form");
    await form.getByLabel("Tu nombre").fill(guest.name);
    await form.getByLabel("Correo electrónico").fill(guest.email);
    await form.getByLabel("Contraseña").fill(guest.password);
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(visitor.getByTestId("household-name")).toHaveText(household);
    // Quien se une no recibe aviso de su propia unión.
    await expect(visitor.getByTestId("nav-notifications")).toHaveAccessibleName("Notificaciones");
    await expect(visitor.getByTestId("notifications-unread")).toHaveCount(0);
    await context.close();
  });

  await test.step("RF-NUC-90 (web): el selector de hogares marca el hogar con avisos sin leer y la campana los cuenta", async () => {
    await page.goto("/households");
    const entry = page.getByTestId("households-active").getByRole("link", { name: new RegExp(household) });
    await expect(entry.getByTestId("household-unread")).toBeVisible();
    await entry.click();
    await expect(page.getByTestId("notifications-unread")).toHaveText("1");
    await expect(page.getByTestId("nav-notifications")).toHaveAccessibleName("Notificaciones: 1 sin leer");
  });

  await test.step("RF-NUC-90 (web), RF-NUC-48 (aviso): la bandeja enseña el aviso traducido y sin leer, y su enlace lleva a los miembros y lo deja leído", async () => {
    await page.getByTestId("nav-notifications").click();
    const items = page.getByTestId("notifications-list").locator("li");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute("data-read", "false");
    await expect(items.first()).toHaveAttribute("data-type", "core.member.joined");
    await expect(items.first()).toContainText("Nuevo miembro");
    await expect(items.first()).toContainText(`${guest.name} se ha unido al hogar`);
    // Ni la invitación ni el correo de quien se une aparecen en el aviso.
    await expect(page.getByTestId("notifications")).not.toContainText(guest.email);
    await expect(page.getByTestId("notifications")).not.toContainText(link.split("/i/")[1] as string);

    await items.first().getByRole("link", { name: "Nuevo miembro" }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/settings/members$`));
    await expect(page.getByTestId("members-active").locator(`[data-member="${guest.name}"]`)).toBeVisible();
    await expect(page.getByTestId("notifications-unread")).toHaveCount(0);
  });

  await test.step("RF-NUC-90 (web): con otra unión, «Marcar todo como leído» apaga el contador y el punto del selector", async () => {
    const context = await browser.newContext(visitorOptions);
    const visitor = await context.newPage();
    watch(visitor, problems);
    await page.goto(`${home}/settings/invites`);
    await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
    await expect(page.getByTestId("invites-list").locator("li")).toHaveCount(2);
    const second = await page.getByTestId("invite-link").inputValue();
    await visitor.goto(second);
    const form = visitor.getByTestId("register-form");
    await form.getByLabel("Tu nombre").fill(`Mar ${testInfo.project.name}`);
    await form.getByLabel("Correo electrónico").fill(`mar-${unique}@fogarr.test`);
    await form.getByLabel("Contraseña").fill(guest.password);
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(visitor.getByTestId("household-name")).toHaveText(household);
    await context.close();

    await page.goto(`${home}/notifications`);
    await expect(page.getByTestId("notifications-unread")).toHaveText("1");
    const items = page.getByTestId("notifications-list").locator("li");
    await expect(items).toHaveCount(2);
    // La más reciente, primero.
    await expect(items.first()).toContainText(`Mar ${testInfo.project.name} se ha unido al hogar`);
    await expect(items.first()).toHaveAttribute("data-read", "false");
    await expect(items.nth(1)).toHaveAttribute("data-read", "true");
    await page.getByTestId("notifications-mark-all").click();
    await expect(page.getByTestId("notifications-unread")).toHaveCount(0);
    await expect(items.first()).toHaveAttribute("data-read", "true");
    await expect(page.getByTestId("notifications-mark-all")).toBeDisabled();

    await page.goto("/households");
    const entry = page.getByTestId("households-active").getByRole("link", { name: new RegExp(household) });
    await expect(entry).toBeVisible();
    await expect(entry.getByTestId("household-unread")).toHaveCount(0);
  });

  expect(problems).toEqual([]);
});
