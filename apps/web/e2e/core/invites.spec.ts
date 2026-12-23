import { expect, test, type Page } from "@playwright/test";
import { ADMIN, SIGNED_OUT } from "../support/account";

// Recorrido de invitaciones: la propietaria crea una invitación en un hogar NUEVO → una
// segunda persona, en un navegador limpio, se registra con el enlace y queda dentro del
// hogar con el rol de la invitación → el enlace deja de servir → con su cuenta ya creada,
// acepta una segunda invitación confirmándola con un botón. Cada proyecto usa su propio
// hogar y su propio correo: no toca lo que usan en paralelo las demás pruebas.

/** Infracciones de la CSP y errores de página; un 401 o un 409 de la API son esperados aquí. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

test("RF-NUC-45 (clase MEMBER), RF-NUC-46, RF-NUC-47 (vista previa), RF-NUC-48 (canje; sin evento ni aviso), RF-NUC-10 (política invite): crear invitación → registrarse con el enlace → entrar con el rol → el enlace ya no sirve", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  watch(page, problems);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const household = `Invitados ${unique}`;
  const guest = { name: `Bea ${testInfo.project.name}`, email: `bea-${unique}@fogarr.test`, password: "e2e-otra-contraseña-larga" };
  let home = "";
  let link = "";

  await test.step("RF-NUC-45 (clase MEMBER): la propietaria crea una invitación de un uso con rol Limitado y copia el enlace", async () => {
    await page.goto("/households/new");
    await page.getByLabel("Nombre del hogar").fill(household);
    await page.getByRole("button", { name: "Crear hogar" }).click();
    await expect(page.getByTestId("household-name")).toHaveText(household);
    home = new URL(page.url()).pathname;

    await page.goto(`${home}/settings`);
    await page.getByRole("link", { name: "Invitaciones", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${home}/settings/invites$`));
    await expect(page.getByText("Todavía no hay invitaciones")).toBeVisible();
    const form = page.getByTestId("invite-create");
    await form.getByLabel("Rol que tendrá").selectOption("LIMITED");
    await expect(form.getByLabel("Número de usos")).toHaveValue("1");
    await form.getByRole("button", { name: "Crear enlace" }).click();
    link = await page.getByTestId("invite-link").inputValue();
    expect(link).toMatch(new RegExp(`^${baseURL}/i/[A-Za-z0-9_-]{43}$`));
  });

  await test.step("RF-NUC-46: la lista la muestra activa, con su prefijo, y nunca el token", async () => {
    const token = link.split("/i/")[1] as string;
    const row = page.getByTestId("invites-list").locator("li");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute("data-invite", token.slice(0, 8));
    await expect(row).toHaveAttribute("data-status", "VALID");
    await expect(row).toContainText("Limitado · 0 de 1 usos");
    await expect(row).toContainText(`Creada por ${ADMIN.name}`);
    await expect(page.getByTestId("invites-list")).not.toContainText(token);
  });

  const context = await browser.newContext({ storageState: SIGNED_OUT });
  const visitor = await context.newPage();
  watch(visitor, problems);

  await test.step("RF-NUC-47 (vista previa): sin sesión, la página no dice qué hogar es ni quién invita", async () => {
    await visitor.goto(link);
    await expect(visitor.getByTestId("invite")).toContainText("Te han invitado a un hogar de fogarr");
    await expect(visitor.getByTestId("invite")).not.toContainText(household);
    await expect(visitor.getByTestId("invite")).not.toContainText(ADMIN.name);
    await expect(visitor.getByRole("link", { name: "Iniciar sesión" })).toHaveAttribute("href", /\/login\?redirect=/);
  });

  await test.step("RF-NUC-10 (política invite): se registra con el enlace; la contraseña sigue las reglas del asistente", async () => {
    const form = visitor.getByTestId("register-form");
    await form.getByLabel("Tu nombre").fill(guest.name);
    await form.getByLabel("Correo electrónico").fill(guest.email);
    await form.getByLabel("Contraseña").fill("corta");
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    // La validación nativa (`minlength`) detiene el envío: sigue sin sesión.
    await expect(form).toBeVisible();
    await form.getByLabel("Contraseña").fill(guest.password);
    await form.getByRole("button", { name: "Crear cuenta" }).click();
  });

  await test.step("RF-NUC-10 (política invite): al crear la cuenta queda unida al hogar y entra en él directamente, sin confirmar nada más", async () => {
    await expect(visitor).toHaveURL(new RegExp(`${home}$`));
    await expect(visitor.getByTestId("household-name")).toHaveText(household);
  });

  await test.step("RF-NUC-04 (sin notificaciones): quien se une ve «Primeros pasos», sin invitar si su rol no puede; al descartarla no vuelve", async () => {
    const card = visitor.locator('[data-widget="core.firstSteps"]');
    await expect(card.getByRole("link", { name: "Empareja tu móvil" })).toHaveAttribute("href", "/account/devices");
    await expect(card.locator("[data-step]")).toHaveCount(1);
    await card.getByRole("button", { name: "No volver a mostrar" }).click();
    await expect(card).toHaveCount(0);
    await expect(visitor.locator('[data-widget="core.upcoming"]')).toBeVisible();
    await visitor.reload();
    await expect(visitor.locator('[data-widget="core.upcoming"]')).toBeVisible();
    await expect(card).toHaveCount(0);
  });

  await test.step("RF-NUC-10 (política invite): entra con el rol de la invitación y nada más", async () => {
    await visitor.goto(`${home}/settings/members`);
    const me = visitor.getByTestId("members-active").locator(`[data-member="${guest.name}"]`);
    await expect(me).toContainText("Limitado");
    await expect(me).toContainText("Tú");
    await expect(visitor.getByTestId("members-active").locator("li")).toHaveCount(2);
    // Un miembro limitado no ve la sección de invitaciones (RF-NUC-67).
    await expect(visitor.getByRole("link", { name: "Invitaciones", exact: true })).toHaveCount(0);
    await visitor.goto(`${home}/settings/invites`);
    await expect(visitor.getByTestId("not-found")).toBeVisible();
  });

  await test.step("RF-NUC-20 (alta del hogar personal) y RF-NUC-23 (Tengo una invitación): tiene su hogar personal, y pegar el enlace otra vez dice que ya es miembro", async () => {
    await visitor.goto("/households");
    const active = visitor.getByTestId("households-active");
    await expect(active.locator("li")).toHaveCount(2);
    await expect(active.getByRole("link", { name: /^Personal/ })).toContainText("Propietario");
    await expect(active.getByRole("link", { name: new RegExp(household) })).toContainText("Limitado");
    const entry = visitor.getByTestId("invite-entry");
    await entry.getByLabel("Enlace o código de la invitación").fill("esto no es un enlace");
    await entry.getByRole("button", { name: "Abrir invitación" }).click();
    await expect(entry.getByRole("alert")).toContainText("no parece un enlace de invitación");
    await entry.getByLabel("Enlace o código de la invitación").fill(link);
    await entry.getByRole("button", { name: "Abrir invitación" }).click();
    await expect(visitor.getByTestId("invite-already-member")).toBeVisible();
  });

  await test.step("RF-NUC-48 (canje; sin evento ni aviso): el enlace, de un solo uso, ya no sirve en un navegador limpio", async () => {
    const other = await browser.newContext({ storageState: SIGNED_OUT });
    const late = await other.newPage();
    watch(late, problems);
    await late.goto(link);
    await expect(late.getByTestId("invite-invalid")).toHaveAttribute("data-reason", "exhausted");
    await expect(late.getByTestId("invite-invalid")).toContainText("ya se ha usado");
    await expect(late.getByTestId("register-form")).toHaveCount(0);
    await expect(late.getByTestId("invite")).not.toContainText(household);
    await other.close();
  });

  await test.step("RF-NUC-46: la propietaria la ve agotada y revoca otra; el enlace revocado deja de servir", async () => {
    await page.reload();
    const list = page.getByTestId("invites-list");
    await expect(list.locator('li[data-status="EXHAUSTED"]')).toContainText("Limitado · 1 de 1 usos");
    await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
    await expect(list.locator("li")).toHaveCount(2);
    const second = await page.getByTestId("invite-link").inputValue();
    expect(second).not.toBe(link);
    await list.locator('li[data-status="VALID"]').getByRole("button", { name: /^Revocar/ }).click();
    await expect(page.getByRole("dialog")).toContainText("El enlace dejará de servir de inmediato");
    await page.getByRole("dialog").getByRole("button", { name: "Revocar" }).click();
    await expect(list.locator('li[data-status="REVOKED"]')).toHaveCount(1);
    await expect(list.locator('li[data-status="VALID"]')).toHaveCount(0);

    const other = await browser.newContext({ storageState: SIGNED_OUT });
    const late = await other.newPage();
    await late.goto(second);
    await expect(late.getByTestId("invite-invalid")).toHaveAttribute("data-reason", "revoked");
    await late.goto("/i/no-es-un-token");
    await expect(late.getByTestId("invite-invalid")).toHaveAttribute("data-reason", "notFound");
    await other.close();
  });

  await test.step("RF-NUC-47 (vista previa) y RF-NUC-48 (canje; sin evento ni aviso): quien ya tiene cuenta ve el hogar, quién invita y el rol, y la unión se confirma con un botón", async () => {
    const second = `${household} bis`;
    await page.goto("/households/new");
    await page.getByLabel("Nombre del hogar").fill(second);
    await page.getByRole("button", { name: "Crear hogar" }).click();
    await expect(page.getByTestId("household-name")).toHaveText(second);
    const secondHome = new URL(page.url()).pathname;
    await page.goto(`${secondHome}/settings/invites`);
    await page.getByTestId("invite-create").getByRole("button", { name: "Crear enlace" }).click();
    const secondLink = await page.getByTestId("invite-link").inputValue();

    // Abrir el enlace con la sesión abierta no une a nadie: hay que pulsar «Unirme».
    await visitor.goto(secondLink);
    await expect(visitor.getByTestId("invite-household")).toHaveText(`${ADMIN.name} te invita a ${second}`);
    await expect(visitor.getByTestId("invite-details")).toHaveText("Casa · entrarás como Miembro");
    await visitor.goto("/households");
    await expect(visitor.getByTestId("households-active").locator("li")).toHaveCount(2);
    await visitor.goto(secondLink);
    await visitor.getByRole("button", { name: "Unirme al hogar" }).click();
    await expect(visitor).toHaveURL(new RegExp(`${secondHome}$`));
    await expect(visitor.getByTestId("household-name")).toHaveText(second);
    // RF-NUC-04 (sin notificaciones): descartarla es por hogar; en el nuevo vuelve a salir.
    await expect(visitor.locator('[data-widget="core.firstSteps"]').getByRole("heading", { name: "Primeros pasos" })).toBeVisible();
  });
  await context.close();

  expect(problems).toEqual([]);
});
