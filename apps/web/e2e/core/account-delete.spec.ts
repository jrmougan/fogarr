import { expect, test } from "@playwright/test";
import { createHome } from "../support/nav";
import { fillSignIn, ownPage, registerPerson } from "../support/person";

// Borrar la cuenta, con una persona y un hogar NUEVOS por prueba: nunca la administradora.

test("RF-NUC-17 (web): ser el único propietario lo impide → borrar ese hogar → borrar la cuenta → aviso en /login, no se puede volver a entrar y en el hogar compartido queda «Antiguo miembro»", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 60 : 50) + testInfo.retry;
  const person = await registerPerson(page, String(baseURL), `Dora${testInfo.project.name}`, unique, `192.0.2.${octet}`);
  const shared = `${person.name} ${unique}`;
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  const mine = `Solo de Dora ${unique}`;

  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own.getByTestId("dashboard")).toBeVisible();
  const home = await createHome(own, mine);

  await test.step("RF-NUC-17 (bloqueo): explica qué hogar lo impide y lleva a su zona de peligro", async () => {
    await own.goto("/account/security");
    await own.getByTestId("account-delete-open").click();
    await expect(own).toHaveURL(/\/account\/delete$/);
    await expect(own.getByTestId("account-delete-blocked")).toContainText(mine);
    await expect(own.getByTestId("account-delete-form")).toHaveCount(0);
    await own.getByRole("link", { name: `Decidir qué hacer con ${mine}` }).click();
    await expect(own).toHaveURL(new RegExp(`${home}/settings/danger$`));
    await own.getByTestId("household-delete").click();
    const dialog = own.getByRole("dialog");
    await dialog.getByLabel("Escribe el nombre del hogar").fill(mine);
    await dialog.getByLabel("Tu contraseña").fill(person.password);
    await dialog.getByRole("button", { name: "Cerrar y borrar en 7 días" }).click();
    await expect(own.getByTestId("households")).toBeVisible();
  });

  await test.step("RF-NUC-17 (web): nombra lo que queda, pide contraseña y casilla, y una contraseña mala no borra nada", async () => {
    await own.goto("/account/delete");
    await expect(own.getByTestId("account-delete-kept")).toContainText(shared);
    await expect(own.getByRole("link", { name: "Exportar mi hogar personal" })).toHaveAttribute("href", /\/h\/[0-9a-z]+\/settings\/export$/);
    await expect(own.getByRole("radio", { name: "Conservar mi nombre" })).toBeChecked();
    await own.getByRole("radio", { name: "Aparecer como «Antiguo miembro»" }).check();
    const submit = own.getByRole("button", { name: "Borrar mi cuenta para siempre" });
    await own.getByLabel("Tu contraseña").fill("no-es-la-contraseña");
    await expect(submit).toBeDisabled();
    await own.getByRole("checkbox", { name: "Entiendo que no se puede deshacer" }).check();
    await submit.click();
    await expect(own.getByTestId("account-delete-error")).toBeVisible();
    await expect(own.getByLabel("Tu contraseña")).toHaveValue("");
    await own.getByLabel("Tu contraseña").fill(person.password);
    await submit.click();
  });

  await test.step("RF-NUC-17 (web): sale a /login con el aviso, sin sesión, y la cuenta ya no existe", async () => {
    await expect(own).toHaveURL(/\/login\?accountDeleted=1$/);
    await expect(own.getByTestId("account-deleted")).toContainText("Tu cuenta se ha borrado");
    expect((await own.request.get("/api/v1/me")).status()).toBe(401);
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("sign-in-error")).toHaveText("Correo o contraseña incorrectos");
  });

  await test.step("RF-NUC-17 (ficha): el hogar compartido conserva la ficha, sin cuenta y sin su nombre", async () => {
    const list = (await (await page.request.get("/api/v1/households")).json()) as { items: Array<{ id: string; name: string }> };
    const id = list.items.find((household) => household.name === shared)?.id;
    await page.goto(`/h/${id}/settings/members`);
    await expect(page.getByTestId("members-former").locator('[data-member="Antiguo miembro"]')).toContainText("Salió del hogar");
    await expect(page.getByTestId("settings-members")).not.toContainText(person.name);
  });

  expect(problems).toEqual([]);
  await own.context().close();
});
