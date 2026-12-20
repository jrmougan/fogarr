import { expect, type Browser, type Page } from "@playwright/test";
import { SIGNED_OUT } from "./account";

export interface Person {
  name: string;
  email: string;
  password: string;
}

/** La administradora (`admin`) crea un hogar y una invitación, y una persona NUEVA se registra con ella desde su IP. */
export async function registerPerson(admin: Page, origin: string, name: string, unique: string, ip: string): Promise<Person> {
  const person = { name, email: `${name.toLowerCase()}-${unique}@fogarr.test`, password: "e2e-contraseña-de-la-cuenta" };
  const created = await admin.request.post("/api/v1/households", { headers: { origin }, data: { name: `${name} ${unique}`, type: "HOME" } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const invite = await admin.request.post(`/api/v1/households/${id}/invites`, {
    headers: { origin },
    data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
  });
  expect(invite.status()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
  const registered = await admin.request.post("/api/v1/register", {
    headers: { origin, "x-forwarded-for": ip },
    data: { name: person.name, email: person.email, password: person.password, inviteToken: token },
  });
  expect(registered.status()).toBe(202);
  return person;
}

/** Página sin sesión en un navegador limpio, con su IP; anota las infracciones de la CSP y los errores de página. */
export async function ownPage(browser: Browser, ip: string, problems: string[]): Promise<Page> {
  const context = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  return page;
}

export async function fillSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}
