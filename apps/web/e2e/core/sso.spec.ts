import { expect, test, type Page } from "@playwright/test";
import { OIDC_ORIGIN } from "../../playwright.config";
import { fillSignIn, ownPage, registerPerson } from "../support/person";
import { createAuthenticator } from "../support/totp";

// SSO contra el proveedor OIDC falso (`e2e/support/fake-oidc-server.mjs`), sin alta automática.
// Cada prueba elige su identidad con una cookie en el origen del proveedor, así que no estorba a
// las que corren en paralelo.

type Identity = { sub: string; email: string; email_verified: boolean; name: string } | { error: string };

async function identify(page: Page, identity: Identity): Promise<void> {
  await page.context().addCookies([{ name: "fake_oidc_identity", value: Buffer.from(JSON.stringify(identity)).toString("base64url"), url: OIDC_ORIGIN }]);
}

test("RF-NUC-16 (botón y rechazo sin cuenta previa): «Entrar con SSO» sin cuenta da un mensaje claro y no abre sesión; cancelar, también", async ({ browser }, testInfo) => {
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 200 : 190) + testInfo.retry;
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  await identify(own, { sub: `nadie-${unique}`, email: `nadie-${unique}@fogarr.test`, email_verified: true, name: "Nadie" });

  await own.goto("/login?redirect=%2Faccount%2Fdevices");
  await own.getByRole("button", { name: "Entrar con SSO" }).click();
  await expect(own.getByTestId("sign-in-error")).toContainText("No hay ninguna cuenta de fogarr para ti");
  // El destino se conserva para entrar de otra forma.
  await expect(own).toHaveURL(/\/login\?.*redirect=%2Faccount%2Fdevices/);
  expect((await own.request.get("/api/v1/me")).status()).toBe(401);

  await identify(own, { error: "access_denied" });
  await own.getByRole("button", { name: "Entrar con SSO" }).click();
  await expect(own.getByTestId("sign-in-error")).toHaveText("Has cancelado el acceso con SSO");

  expect(problems).toEqual([]);
  await own.context().close();
});

test("RF-NUC-16 (vincular, entrar y desvincular), RF-NUC-15 (segundo paso tras el SSO): vincular en Seguridad → entrar con SSO → con el segundo factor activo, pide el código → desvincular", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 220 : 210) + testInfo.retry;
  const person = await registerPerson(page, String(baseURL), `Sara${testInfo.project.name}`, unique, `192.0.2.${octet}`);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  await identify(own, { sub: `sara-${unique}`, email: person.email, email_verified: true, name: person.name });

  const signOut = async () => {
    await own.getByRole("button", { name: "Cerrar sesión" }).click();
    await expect(own).toHaveURL(/\/login$/);
  };

  await test.step("RF-NUC-16 (sin vincular): hay cuenta con ese correo, pero hay que entrar con la contraseña y vincularla", async () => {
    await own.goto("/login");
    await own.getByRole("button", { name: "Entrar con SSO" }).click();
    await expect(own.getByTestId("sign-in-error")).toContainText("vincúlala en Mi cuenta → Seguridad");
  });

  await test.step("RF-NUC-16 (vincular): en Seguridad, ida y vuelta al proveedor", async () => {
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    await own.goto("/account/security");
    await own.getByRole("button", { name: "Vincular con SSO" }).click();
    await expect(own).toHaveURL(/\/account\/security$/);
    await expect(own.getByTestId("sso")).toHaveAttribute("data-linked", "true");
  });

  await test.step("RF-NUC-16 (entrar): sin contraseña, y vuelve a donde se iba", async () => {
    await signOut();
    await own.goto("/account/devices");
    await expect(own).toHaveURL(/\/login\?redirect=/);
    await own.getByRole("button", { name: "Entrar con SSO" }).click();
    await expect(own).toHaveURL(/\/account\/devices$/);
    await expect(own.getByTestId("account-devices")).toBeVisible();
  });

  await test.step("RF-NUC-15 (segundo paso tras el SSO): con el segundo factor activo, el SSO solo no basta", async () => {
    await own.goto("/account/security");
    await own.getByRole("button", { name: "Activar", exact: true }).click();
    await own.getByTestId("security-proof").getByLabel("Tu contraseña").fill(person.password);
    await own.getByRole("button", { name: "Continuar" }).click();
    const authenticator = createAuthenticator(await own.getByTestId("two-factor-secret").innerText());
    await own.getByLabel("Código de 6 cifras").fill(await authenticator.next());
    await own.getByRole("button", { name: "Activar la verificación" }).click();
    await own.getByRole("checkbox", { name: "Los he guardado en un lugar seguro" }).check();
    await own.getByRole("button", { name: "Terminar" }).click();

    await signOut();
    await own.goto("/login?redirect=%2Faccount%2Fsecurity");
    await own.getByRole("button", { name: "Entrar con SSO" }).click();
    await expect(own).toHaveURL(/\/login\?.*twoFactor=1/);
    expect((await own.request.get("/api/v1/me")).status()).toBe(401);
    await own.getByTestId("second-factor").getByLabel("Código").fill(await authenticator.next());
    await own.getByRole("button", { name: "Comprobar" }).click();
    await expect(own).toHaveURL(/\/account\/security$/);
  });

  await test.step("RF-NUC-16 (desvincular): con la contraseña; después el SSO ya no entra", async () => {
    await own.getByRole("button", { name: "Desvincular el SSO" }).click();
    await own.getByTestId("security-proof").getByLabel("Tu contraseña").fill(person.password);
    await own.getByRole("button", { name: "Desvincular mi cuenta" }).click();
    await expect(own.getByTestId("sso")).toHaveAttribute("data-linked", "false");
    await signOut();
    await own.getByRole("button", { name: "Entrar con SSO" }).click();
    await expect(own.getByTestId("sign-in-error")).toContainText("no está vinculada");
  });

  expect(problems).toEqual([]);
  await own.context().close();
});
