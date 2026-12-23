import { expect, test } from "@playwright/test";
import { createHome } from "../support/nav";
import { ownPage } from "../support/person";

// Dar una cuenta a un miembro que no la tenía, en un hogar NUEVO por prueba.

test("RF-NUC-33 (web): crear el enlace para «Abuela» → quien lo abre sin sesión es avisado sin decir el nombre → al registrarse ocupa su ficha → el enlace deja de servir", async ({ page, browser }, testInfo) => {
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 110 : 100) + testInfo.retry;
  const home = await createHome(page, `Con abuela ${unique}`);
  let link = "";

  await test.step("RF-NUC-33 (web): desde Miembros, con el aviso de qué significa", async () => {
    await page.goto(`${home}/settings/members`);
    const form = page.getByTestId("member-add");
    await form.getByLabel("Nombre").fill("Abuela");
    await form.getByRole("button", { name: "Añadir" }).click();
    await page.getByRole("button", { name: "Dar acceso con una cuenta a Abuela" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("pasará a SER Abuela en este hogar");
    await dialog.getByRole("button", { name: "Crear enlace" }).click();
    link = await dialog.getByTestId("invite-link").inputValue();
    await dialog.getByRole("button", { name: "Ya lo he copiado" }).click();
    await page.goto(`${home}/settings/invites`);
    await expect(page.getByTestId("invites-list").locator('li[data-status="VALID"]')).toContainText("Para vincular a Abuela");
  });

  const visitor = await ownPage(browser, `203.0.113.${octet}`, problems);
  await test.step("RF-NUC-33 (web): sin sesión avisa, sin decir de quién es la ficha", async () => {
    await visitor.goto(link);
    await expect(visitor.getByTestId("invite-claim")).toContainText("Quien lo use ocupará su ficha");
    await expect(visitor.getByTestId("invite")).not.toContainText("Abuela");
  });

  await test.step("RF-NUC-33 (web): al crear la cuenta entra en el hogar como esa persona, no como una más", async () => {
    const form = visitor.getByTestId("register-form");
    await form.getByLabel("Tu nombre").fill("Carmen");
    await form.getByLabel("Correo electrónico").fill(`carmen-${unique}@fogarr.test`);
    await form.getByLabel("Contraseña").fill("e2e-contraseña-de-carmen");
    await form.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(visitor).toHaveURL(new RegExp(`${home}$`));
    await visitor.goto(`${home}/settings/members`);
    const members = visitor.getByTestId("members-active").locator("li");
    await expect(members).toHaveCount(2);
    await expect(members.filter({ hasText: "Tú" })).toHaveCount(1);
    await expect(visitor.getByTestId("members-active")).not.toContainText("Sin cuenta");
  });

  await test.step("RF-NUC-33 (web): el enlace ya no sirve ni se ofrece otro", async () => {
    const late = await ownPage(browser, `203.0.113.${octet}`, problems);
    await late.goto(link);
    await expect(late.getByTestId("invite-invalid")).toHaveAttribute("data-reason", /^(claimed|exhausted)$/);
    await late.context().close();
    await page.goto(`${home}/settings/members`);
    await expect(page.getByTestId("members-active").locator("li")).toHaveCount(2);
    await expect(page.getByRole("button", { name: /^Dar acceso con una cuenta/ })).toHaveCount(0);
  });

  expect(problems).toEqual([]);
  await visitor.context().close();
});
