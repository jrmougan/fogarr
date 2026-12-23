import { expect, test } from "@playwright/test";
import { fillSignIn, ownPage, registerPerson } from "../support/person";

// Sesiones web de una persona NUEVA abierta en tres navegadores.

test("RF-NUC-14 (web), RF-NUC-156 (historial): ver las sesiones → cerrar una → cerrar las demás → los otros navegadores vuelven a /login y queda en el historial", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 135 : 130) + testInfo.retry;
  const person = await registerPerson(page, String(baseURL), `Nora${testInfo.project.name}`, unique, `192.0.2.${octet}`);
  const open = async () => {
    const own = await ownPage(browser, `203.0.113.${octet}`, problems);
    await own.goto("/login");
    await fillSignIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    return own;
  };
  const others = [await open(), await open()];
  const own = await open();
  const sessions = own.getByTestId("sessions-list").locator("li");

  await own.goto("/account/security");
  await expect(sessions).toHaveCount(3);
  const current = own.getByTestId("sessions-list").locator('[data-current="true"]');
  await expect(current).toContainText("Esta sesión");
  await expect(current.getByRole("button")).toHaveCount(0);

  await own.getByRole("button", { name: /^Cerrar la sesión de/ }).first().click();
  await own.getByRole("dialog").getByRole("button", { name: "Cerrar", exact: true }).click();
  await expect(own.getByTestId("sessions-message")).toHaveText("Sesión cerrada");
  await expect(sessions).toHaveCount(2);

  await own.getByRole("button", { name: "Cerrar todas las demás" }).click();
  await own.getByRole("dialog").getByRole("button", { name: "Cerrar todas las demás" }).click();
  await expect(own.getByTestId("sessions-message")).toHaveText("Se ha cerrado 1 sesión");
  await expect(sessions).toHaveCount(1);

  for (const other of others) {
    await other.goto("/account");
    await expect(other).toHaveURL(/\/login\?redirect=/);
    await other.context().close();
  }
  await own.getByRole("link", { name: "Historial", exact: true }).click();
  await expect(own).toHaveURL(/\/account\/history$/);
  await expect(own.getByTestId("account-history-list").locator('[data-kind="session.revoked"]').first()).toContainText("Sesión cerrada");

  expect(problems).toEqual([]);
  await own.context().close();
});
