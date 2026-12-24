import { expect, test } from "@playwright/test";
import { createHome } from "../support/nav";
import { fillSignIn, ownPage, registerPerson } from "../support/person";

// Borrar un hogar, con una persona y un hogar NUEVOS por prueba: nunca el hogar común.

test("RF-NUC-28 (web): archivado o no, la propietaria lo borra escribiendo su nombre y su contraseña → vuelve a sus hogares → su URL ya no existe", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const missing: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 90 : 80) + testInfo.retry;
  const person = await registerPerson(page, String(baseURL), `Hugo${testInfo.project.name}`, unique, `192.0.2.${octet}`);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  const name = `Para borrar ${unique}`;

  await own.goto("/login");
  await fillSignIn(own, person.email, person.password);
  await expect(own.getByTestId("dashboard")).toBeVisible();
  const home = await createHome(own, name);
  await own.goto(`${home}/settings/danger`);
  await own.getByRole("button", { name: "Archivar" }).click();
  await own.getByRole("dialog").getByRole("button", { name: "Archivar" }).click();
  await expect(own.getByTestId("archived-notice")).toBeVisible();

  await test.step("RF-NUC-28 (web): ofrece exportar antes y no deja confirmar sin el nombre exacto", async () => {
    await expect(own.getByRole("link", { name: "Exportar el hogar" })).toHaveAttribute("href", `${home}/settings/export`);
    await expect(own.getByTestId("household-delete-people")).toHaveText("Nadie más tiene acceso a este hogar");
    await own.getByTestId("household-delete").click();
    const dialog = own.getByRole("dialog");
    await dialog.getByLabel("Escribe el nombre del hogar").fill("Otro nombre");
    await dialog.getByLabel("Tu contraseña").fill("no-es-la-contraseña");
    await expect(dialog.getByRole("button", { name: "Cerrar y borrar en 7 días" })).toBeDisabled();
    await dialog.getByLabel("Escribe el nombre del hogar").fill(name);
    await dialog.getByRole("button", { name: "Cerrar y borrar en 7 días" }).click();
    await expect(dialog.getByTestId("household-delete-error")).toBeVisible();
  });

  await test.step("RF-NUC-28 (web): al borrarlo vuelve a la lista, sin él y sin pedir nada que ya no existe", async () => {
    own.on("response", (response) => {
      if (response.status() === 404) missing.push(new URL(response.url()).pathname);
    });
    const dialog = own.getByRole("dialog");
    await dialog.getByLabel("Tu contraseña").fill(person.password);
    await dialog.getByRole("button", { name: "Cerrar y borrar en 7 días" }).click();
    await expect(own).toHaveURL(/\/households$/);
    await expect(own.getByTestId("households-active")).toBeVisible();
    await expect(own.getByTestId("households-active")).not.toContainText(name);
    expect(missing).toEqual([]);
  });

  await test.step("RF-NUC-28 (web): su URL es «no encontrado» y queda en el historial de seguridad", async () => {
    await own.goto(home);
    await expect(own.getByTestId("not-found")).toBeVisible();
    await own.goto("/account/history");
    await expect(own.getByTestId("account-history-list")).toContainText("Borrado de un hogar pedido");
  });

  await test.step("RF-NUC-28 (web): durante 7 días sale como «Se borrará el…» y se recupera tal como estaba", async () => {
    await own.goto("/households");
    const waiting = own.getByTestId("households-removal");
    await expect(waiting).toContainText(name);
    await expect(waiting).toContainText("Se borrará el");
    await own.getByRole("button", { name: `Recuperar ${name}` }).click();
    await expect(own.getByTestId("household-restored")).toHaveText(`«${name}» se ha recuperado`);
    await expect(waiting).toBeHidden();
    // Estaba archivado: vuelve archivado.
    await own.getByTestId("households-archived").getByRole("link", { name }).click();
    await expect(own.getByTestId("dashboard")).toBeVisible();
  });

  expect(problems).toEqual([]);
  await own.context().close();
});
