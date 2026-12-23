import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { SERVER_ENV } from "../../playwright.config";
import { SIGNED_OUT } from "../support/account";

// Recorrido de la cuenta con una persona NUEVA (no toca a la administradora que usan en
// paralelo las demás pruebas): cambia su nombre y su idioma → cambia la contraseña → sale →
// entra con la nueva (la antigua ya no sirve) → la olvida y la restablece con el enlace de
// `fogarr user reset-password`, generado con la CLI compilada contra la misma base de datos.

const CLI = path.resolve(import.meta.dirname, "../../../server/dist/cli.js");

/** Infracciones de la CSP y errores de página; un 401 o un 403 de la API son esperados aquí. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

test("RF-NUC-12 (nombre e idioma en la web), RF-NUC-13 (cambiar y restablecer por CLI; sin correo ni dispositivos), RF-NUC-67 (perfil y seguridad de /account): nombre e idioma → contraseña → salir → entrar con la nueva → restablecer con el enlace", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const authRequests: string[] = [];
  const origin = String(baseURL);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const person = { name: `Carla ${testInfo.project.name}`, renamed: `Carla Renombrada ${testInfo.project.name}`, email: `carla-${unique}@fogarr.test` };
  const passwords = { first: "e2e-primera-contraseña", second: "e2e-segunda-contraseña", third: "e2e-tercera-contraseña" };
  // El inicio de sesión admite 10 intentos por IP: esta prueba se presenta con una IP propia.
  const ip = `203.0.113.${(testInfo.project.name === "mobile" ? 100 : 10) + testInfo.retry}`;
  let home = "";

  await test.step("preparación: la administradora crea un hogar y una invitación, y la persona nueva se registra con ella", async () => {
    const created = await page.request.post("/api/v1/households", { headers: { origin }, data: { name: `Cuenta ${unique}`, type: "HOME" } });
    expect(created.status()).toBe(201);
    home = `/h/${((await created.json()) as { id: string }).id}`;
    const invite = await page.request.post(`/api/v1/households/${home.slice(3)}/invites`, {
      headers: { origin },
      data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
    });
    expect(invite.status()).toBe(201);
    const { token } = (await invite.json()) as { token: string };
    const registered = await page.request.post("/api/v1/register", {
      headers: { origin },
      data: { name: person.name, email: person.email, password: passwords.first, inviteToken: token },
    });
    expect(registered.status()).toBe(202);
  });

  const context = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const own = await context.newPage();
  watch(own, problems);
  own.on("response", (response) => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith("/api/auth/")) authRequests.push(`${response.request().method()} ${pathname} ${response.status()}`);
  });
  // Otro navegador de la misma persona, con su propia sesión.
  const otherContext = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const other = await otherContext.newPage();
  watch(other, problems);

  await test.step("RF-NUC-67 (perfil y seguridad de /account): la cabecera lleva a «Mi cuenta», con sus secciones", async () => {
    await own.goto("/login");
    await signIn(own, person.email, passwords.first);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    await own.getByTestId("nav-account").click();
    await expect(own).toHaveURL(/\/account$/);
    await expect(own.getByRole("heading", { level: 1 })).toHaveText("Mi cuenta");
    await expect(own.getByRole("link", { name: "Perfil", exact: true })).toBeVisible();
    await expect(own.getByRole("link", { name: "Seguridad", exact: true })).toBeVisible();
    await other.goto("/login");
    await signIn(other, person.email, passwords.first);
    await expect(other.getByTestId("dashboard")).toBeVisible();
  });

  await test.step("RF-NUC-12 (nombre): cambia el nombre y un avatar que no es un emoji no se guarda; con la casilla, también en sus hogares", async () => {
    const form = own.getByTestId("account-profile");
    await expect(form.getByLabel("Nombre", { exact: true })).toHaveValue(person.name);
    await expect(form.getByLabel("Correo electrónico")).toBeDisabled();
    await form.getByLabel("Avatar (un emoji)").fill("zorro");
    await expect(own.getByTestId("account-avatar-error")).toBeVisible();
    await expect(form.getByRole("button", { name: "Guardar" })).toBeDisabled();
    await form.getByLabel("Avatar (un emoji)").fill("🦊");
    await form.getByLabel("Nombre", { exact: true }).fill(person.renamed);
    await form.getByRole("checkbox", { name: /Aplicar el nombre a mis hogares/ }).check();
    await form.getByRole("button", { name: "Guardar" }).click();
    await expect(own.getByTestId("account-saved")).toHaveText("Cambios guardados");

    await own.reload();
    await expect(own.getByTestId("account-profile").getByLabel("Nombre", { exact: true })).toHaveValue(person.renamed);
    await expect(own.getByTestId("account-profile").getByLabel("Avatar (un emoji)")).toHaveValue("🦊");
    await own.goto(`${home}/settings/members`);
    await expect(own.getByTestId("settings")).toContainText(person.renamed);
    await own.goto("/account");
  });

  await test.step("RF-NUC-12 (idioma en la web): cambiar el idioma cambia la interfaz sin recargar la página, y va con la cuenta", async () => {
    await own.evaluate(() => {
      (window as unknown as { sinRecarga?: boolean }).sinRecarga = true;
    });
    const form = own.getByTestId("account-profile");
    await form.getByLabel("Idioma").selectOption("en");
    await form.getByRole("button", { name: "Guardar" }).click();
    await expect(own.getByRole("heading", { level: 1 })).toHaveText("My account");
    await expect(own.locator("html")).toHaveAttribute("lang", "en");
    // Lo que el inglés no tiene traducido recurre al español.
    await expect(form.getByLabel("Avatar (un emoji)")).toBeVisible();
    expect(await own.evaluate(() => (window as unknown as { sinRecarga?: boolean }).sinRecarga)).toBe(true);

    // Sin la preferencia del navegador, tras recargar manda el idioma de la cuenta.
    await own.evaluate(() => window.localStorage.removeItem("fogarr_locale"));
    await own.reload();
    await expect(own.getByRole("heading", { level: 1 })).toHaveText("My account");
    // El otro navegador de la misma persona también lo adopta al navegar.
    await other.goto("/account");
    await expect(other.getByRole("heading", { level: 1 })).toHaveText("My account");

    await own.getByTestId("account-profile").getByLabel("Language").selectOption("es");
    await own.getByTestId("account-profile").getByRole("button", { name: "Save" }).click();
    await expect(own.getByRole("heading", { level: 1 })).toHaveText("Mi cuenta");
    await expect(own.locator("html")).toHaveAttribute("lang", "es");
  });

  await test.step("RF-NUC-13 (cambiar): exige la contraseña actual; al cambiarla, este navegador sigue dentro y el otro se queda fuera", async () => {
    await own.getByRole("link", { name: "Seguridad", exact: true }).click();
    await expect(own).toHaveURL(/\/account\/security$/);
    const form = own.getByTestId("account-password");
    await form.getByLabel("Contraseña actual").fill("no-es-la-contraseña");
    await form.getByLabel("Contraseña nueva", { exact: true }).fill(passwords.second);
    await form.getByLabel("Repite la contraseña nueva").fill(passwords.second);
    await form.getByRole("button", { name: "Cambiar la contraseña" }).click();
    await expect(own.getByTestId("account-password-error")).toHaveText("La contraseña actual no es correcta");
    // Un rechazo no saca de la sesión.
    await expect(own).toHaveURL(/\/account\/security$/);

    await form.getByLabel("Contraseña actual").fill(passwords.first);
    await form.getByLabel("Repite la contraseña nueva").fill("no-coincide-con-la-otra");
    await form.getByRole("button", { name: "Cambiar la contraseña" }).click();
    await expect(own.getByTestId("account-password-error")).toHaveText("Las dos contraseñas nuevas no coinciden");

    await form.getByLabel("Contraseña actual").fill(passwords.first);
    await form.getByLabel("Repite la contraseña nueva").fill(passwords.second);
    await form.getByRole("button", { name: "Cambiar la contraseña" }).click();
    await expect(own.getByTestId("account-password-changed")).toHaveText("Contraseña cambiada. Se ha cerrado 1 sesión en otro navegador");
    await expect(form.getByLabel("Contraseña actual")).toHaveValue("");
    await expect(form.getByLabel("Contraseña nueva", { exact: true })).toHaveValue("");

    await own.reload();
    await expect(own.getByTestId("account-password")).toBeVisible();
    await other.goto(home);
    await expect(other).toHaveURL(/\/login\?redirect=/);
  });

  await test.step("RF-NUC-13 (cambiar): tras salir, la contraseña antigua ya no sirve y la nueva sí", async () => {
    await own.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(own).toHaveURL(/\/login$/);
    await signIn(own, person.email, passwords.first);
    await expect(own.getByTestId("sign-in-error")).toHaveText("Correo o contraseña incorrectos");
    await signIn(own, person.email, passwords.second);
    await expect(own.getByTestId("dashboard")).toBeVisible();
  });

  await test.step("RF-NUC-13 (restablecer por CLI): sin enlace, la página explica cómo conseguirlo y no pregunta ningún correo", async () => {
    await other.goto("/login");
    await other.getByRole("link", { name: "¿Has olvidado la contraseña?" }).click();
    await expect(other).toHaveURL(/\/reset-password$/);
    await expect(other.getByTestId("reset-help")).toBeVisible();
    await expect(other.getByText("fogarr user reset-password")).toBeVisible();
    await expect(other.getByRole("textbox")).toHaveCount(0);
  });

  await test.step("RF-NUC-13 (restablecer por CLI): el enlace de `fogarr user reset-password` fija una contraseña nueva una sola vez y cierra todas las sesiones", async () => {
    const output = execFileSync(process.execPath, [CLI, "user", "reset-password", person.email], { env: { ...process.env, ...SERVER_ENV }, encoding: "utf8" });
    const link = /(http\S+\/reset-password#token=[A-Za-z0-9_-]{43})\s/.exec(output)?.[1];
    expect(link, output).toBeTruthy();
    expect(String(link).startsWith(`${origin}/reset-password#token=`)).toBe(true);
    for (const password of Object.values(passwords)) expect(output).not.toContain(password);

    await other.goto(String(link));
    // El token se quita de la barra de direcciones nada más leerlo.
    await expect(other).toHaveURL(/\/reset-password$/);
    const form = other.getByTestId("reset-form");
    await form.getByLabel("Contraseña nueva", { exact: true }).fill(passwords.third);
    await form.getByLabel("Repite la contraseña nueva").fill(passwords.third);
    await form.getByRole("button", { name: "Guardar la contraseña" }).click();
    await expect(other.getByTestId("reset-done")).toHaveText("Contraseña guardada. Ya puedes iniciar sesión con ella");

    // La sesión que seguía abierta en el otro navegador se ha cerrado.
    await own.goto(home);
    await expect(own).toHaveURL(/\/login\?redirect=/);
    // El mismo enlace ya no sirve.
    const reused = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
    const again = await reused.newPage();
    watch(again, problems);
    await again.goto(String(link));
    await again.getByTestId("reset-form").getByLabel("Contraseña nueva", { exact: true }).fill("e2e-una-cuarta-contraseña");
    await again.getByTestId("reset-form").getByLabel("Repite la contraseña nueva").fill("e2e-una-cuarta-contraseña");
    await again.getByTestId("reset-form").getByRole("button", { name: "Guardar la contraseña" }).click();
    await expect(again.getByTestId("reset-error")).toContainText("El enlace no es válido o ha caducado");
    await reused.close();

    await other.getByRole("link", { name: "Volver a iniciar sesión" }).click();
    await signIn(other, person.email, passwords.third);
    await expect(other.getByTestId("dashboard")).toBeVisible();
  });

  // La web sigue usando de Better Auth solo el inicio y el cierre de sesión.
  expect(authRequests.filter((entry) => !/^POST \/api\/auth\/(sign-in\/email|sign-out) (200|401)$/.test(entry))).toEqual([]);
  expect(problems).toEqual([]);
  await context.close();
  await otherContext.close();
});

test("RF-NUC-11: por una dirección distinta de FOGARR_URL no se puede entrar, y la página dice cuál es la buena", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ storageState: SIGNED_OUT });
  const page = await context.newPage();
  // El mismo servidor por otro nombre: FOGARR_URL es 127.0.0.1.
  await page.goto(`${String(baseURL).replace("127.0.0.1", "localhost")}/login`);
  await signIn(page, "ana@fogarr.test", "da-igual-la-contraseña");
  await expect(page.getByTestId("sign-in-error")).toContainText(`Ábrelo en ${baseURL}`);
  await context.close();
});
