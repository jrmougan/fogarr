import { expect, test } from "@playwright/test";
import { fillSignIn, ownPage, registerPerson } from "../support/person";
import { runSql } from "../support/sql";
import { createAuthenticator } from "../support/totp";

// Segundo factor con una persona NUEVA (no toca a la administradora que usan en paralelo las
// demás pruebas): activarlo → salir → entrar con contraseña y código → entrar con un código de
// recuperación, que no sirve dos veces → generar otros → desactivarlo.

test("RF-NUC-15 (web: activar, segundo paso, recuperación, regenerar y desactivar): activar con un código → entrar con contraseña y código → entrar con uno de recuperación → desactivar", async ({ page, browser, baseURL }, testInfo) => {
  // Pide tres códigos TOTP distintos y uno no vale dos veces: el tercero puede esperar casi un
  // intervalo entero (30 s) a que se abra el suyo.
  test.setTimeout(90_000);
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 240 : 230) + testInfo.retry;
  const person = await registerPerson(page, String(baseURL), `Fina${testInfo.project.name}`, unique, `192.0.2.${octet}`);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  let authenticator = createAuthenticator("");
  let codes: string[] = [];

  const signOut = async () => {
    await own.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(own).toHaveURL(/\/login$/);
  };
  const readCodes = async () => {
    await expect(own.getByTestId("recovery-codes-list")).toBeVisible();
    const shown = await own.getByTestId("recovery-codes-list").locator("li").allInnerTexts();
    expect(shown.length).toBe(10);
    const done = own.getByRole("button", { name: "Terminar" });
    await expect(done).toBeDisabled();
    await own.getByRole("checkbox", { name: "Los he guardado en un lugar seguro" }).check();
    await done.click();
    await expect(own.getByTestId("recovery-codes-list")).toHaveCount(0);
    return shown.map((code) => code.trim());
  };

  await test.step("RF-NUC-15 (activar): exige la contraseña y confirmar un código; entrega los códigos de recuperación una vez", async () => {
    await own.goto("/login");
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    await own.goto("/account/security");
    await expect(own.getByTestId("two-factor-status")).toHaveText("Desactivada");
    await own.getByRole("button", { name: "Activar", exact: true }).click();
    await own.getByTestId("security-proof").getByLabel("Tu contraseña").fill(person.password);
    await own.getByRole("button", { name: "Continuar" }).click();

    const secret = (await own.getByTestId("two-factor-secret").innerText()).replace(/\s/g, "");
    expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
    expect(await own.getByTestId("qr-code").getAttribute("data-content")).toContain(`secret=${secret}`);
    authenticator = createAuthenticator(secret);
    await own.getByLabel("Código de 6 cifras").fill(await authenticator.next());
    await own.getByRole("button", { name: "Activar la verificación" }).click();
    codes = await readCodes();

    await own.reload();
    await expect(own.getByTestId("two-factor-status")).toHaveText("Activada");
    await expect(own.getByTestId("recovery-codes-left")).toHaveText("Te quedan 10 códigos de recuperación");
    await expect(own.getByTestId("two-factor-secret")).toHaveCount(0);
  });

  await test.step("RF-NUC-15 (segundo paso): con la contraseña sola no se entra; con el código, al destino pedido", async () => {
    await signOut();
    await own.goto("/account/devices");
    await expect(own).toHaveURL(/\/login\?redirect=/);
    await fillSignIn(own, person.email, person.password);
    const form = own.getByTestId("second-factor");
    await expect(form.getByLabel("Código")).toBeFocused();
    expect((await own.request.get("/api/v1/me")).status()).toBe(401);

    await form.getByLabel("Código").fill("no-val");
    await form.getByRole("button", { name: "Comprobar" }).click();
    await expect(own.getByTestId("second-factor-error")).toContainText("El código no es correcto");
    await form.getByLabel("Código").fill(await authenticator.next());
    await form.getByRole("button", { name: "Comprobar" }).click();
    await expect(own).toHaveURL(/\/account\/devices$/);
    await expect(own.getByTestId("account-devices")).toBeVisible();
  });

  await test.step("RF-NUC-15 (aviso): tras muchos códigos fallidos, la bandeja del hogar personal avisa y lleva a Seguridad", async () => {
    // Los fallos anteriores se preparan en la base de datos: repetirlos aquí agotaría los límites.
    runSql(
      Array.from({ length: 9 }, (_, index) => ({
        text: `INSERT INTO "core_security_event" ("id", "userId", "kind", "createdAt") SELECT $1, "id", 'twoFactor.codeFailed', now() - interval '1 day' FROM "core_user" WHERE "email" = $2`,
        values: [`e2e-${unique}-${index}`, person.email],
      })),
    );
    await signOut();
    await fillSignIn(own, person.email, person.password);
    const form = own.getByTestId("second-factor");
    await form.getByLabel("Código").fill("no-val");
    await form.getByRole("button", { name: "Comprobar" }).click();
    await expect(own.getByTestId("second-factor-error")).toContainText("El código no es correcto");
    await form.getByLabel("Código").fill(await authenticator.next());
    await form.getByRole("button", { name: "Comprobar" }).click();
    await expect(own.getByTestId("dashboard")).toBeVisible();

    // Llega al hogar personal, no al compartido en el que ha entrado: el selector lo señala.
    await own.goto("/households");
    const personal = own.getByTestId("households-active").getByRole("link", { name: /Personal/ });
    await expect(personal.getByTestId("household-unread")).toBeVisible();
    await personal.click();
    await own.getByTestId("nav-notifications").click();
    const notice = own.locator('[data-type="core.account.twoFactorFailures"]');
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText("puede que alguien conozca tu contraseña");
    await notice.getByRole("link", { name: "Códigos de verificación incorrectos" }).click();
    await expect(own).toHaveURL(/\/account\/security$/);
    await expect(own.getByTestId("two-factor-status")).toHaveText("Activada");
  });

  await test.step("RF-NUC-15 (códigos de recuperación): uno sirve para entrar, una sola vez", async () => {
    await signOut();
    await fillSignIn(own, person.email, person.password);
    await own.getByRole("button", { name: "Usar un código de recuperación" }).click();
    await own.getByLabel("Código de recuperación").fill(String(codes[0]));
    await own.getByRole("button", { name: "Comprobar" }).click();
    await expect(own.getByTestId("dashboard")).toBeVisible();

    await signOut();
    await fillSignIn(own, person.email, person.password);
    await own.getByRole("button", { name: "Usar un código de recuperación" }).click();
    await own.getByLabel("Código de recuperación").fill(String(codes[0]));
    await own.getByRole("button", { name: "Comprobar" }).click();
    await expect(own.getByTestId("second-factor-error")).toContainText("ya se ha usado");
    await own.getByLabel("Código de recuperación").fill(String(codes[1]));
    await own.getByRole("button", { name: "Comprobar" }).click();
    await expect(own.getByTestId("dashboard")).toBeVisible();
  });

  await test.step("RF-NUC-15 (regenerar y desactivar): con contraseña y código; los anteriores dejan de servir", async () => {
    await own.goto("/account/security");
    await expect(own.getByTestId("recovery-codes-left")).toHaveText("Te quedan 8 códigos de recuperación");
    const proof = own.getByTestId("security-proof");
    await own.getByRole("button", { name: "Generar códigos nuevos" }).click();
    await proof.getByLabel("Tu contraseña").fill(person.password);
    await proof.getByLabel("Código de verificación").fill(String(codes[2]));
    await proof.getByRole("button", { name: "Generar códigos nuevos" }).click();
    const fresh = await readCodes();
    await expect(own.getByTestId("recovery-codes-left")).toHaveText("Te quedan 10 códigos de recuperación");

    await own.getByRole("button", { name: "Desactivar", exact: true }).click();
    await proof.getByLabel("Tu contraseña").fill(person.password);
    await proof.getByLabel("Código de verificación").fill(String(codes[3]));
    await proof.getByRole("button", { name: "Desactivar la verificación" }).click();
    await expect(own.getByTestId("security-proof-error")).toContainText("El código no es correcto");
    await proof.getByLabel("Código de verificación").fill(String(fresh[0]));
    await proof.getByRole("button", { name: "Desactivar la verificación" }).click();
    await expect(own.getByTestId("two-factor-status")).toHaveText("Desactivada");

    await signOut();
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
  });

  expect(problems).toEqual([]);
  await own.context().close();
});
