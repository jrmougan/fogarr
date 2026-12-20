import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";

// Claves de API, con una persona NUEVA por prueba (no toca a la administradora que usan en
// paralelo las demás). LA PRUEBA HACE DE SCRIPT: lee la clave que la web enseña una vez y
// llama a la API solo con `Authorization: Bearer`, sin cookies; después comprueba qué pasa
// cuando la web la revoca y cuando se cambia la contraseña.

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

interface Person {
  name: string;
  email: string;
  password: string;
  householdId: string;
  household: string;
}

/** La administradora crea un hogar y una invitación, y la persona nueva se registra con ella. */
async function register(admin: Page, origin: string, unique: string, name: string, ip: string): Promise<Person> {
  const household = `Claves ${unique}`;
  const created = await admin.request.post("/api/v1/households", { headers: { origin }, data: { name: household, type: "HOME" } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const invite = await admin.request.post(`/api/v1/households/${id}/invites`, { headers: { origin }, data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() } });
  expect(invite.status()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
  const person = { name, email: `${name.toLowerCase()}-${unique}@fogarr.test`, password: "e2e-contraseña-del-script", householdId: id, household };
  const registered = await admin.request.post("/api/v1/register", { headers: { origin, "x-forwarded-for": ip }, data: { name: person.name, email: person.email, password: person.password, inviteToken: token } });
  expect(registered.status()).toBe(202);
  return person;
}

async function ownPage(browser: Browser, ip: string, problems: string[]): Promise<Page> {
  const context = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const page = await context.newPage();
  watch(page, problems);
  return page;
}

const KEY = /^fgr_[A-Za-z0-9_-]{43}$/;
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

test("RF-NUC-140 (web): crear una clave en «Mi cuenta» → verla una sola vez → usarla como script → verla en la lista con su prefijo y su último uso → revocarla → deja de servir; y cambiar la contraseña revoca las que queden", async ({ page, browser, baseURL, playwright }, testInfo) => {
  const problems: string[] = [];
  const origin = String(baseURL);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 170 : 70) + testInfo.retry;
  const person = await register(page, origin, unique, `Clara${testInfo.project.name}`, `192.0.2.${octet}`);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  // El «script»: un cliente HTTP sin cookies ni `Origin`, con su propia IP.
  const script: APIRequestContext = await playwright.request.newContext({ baseURL: origin, storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${octet}` } });
  let key = "";
  let mcpConfig = "";
  let scopedKey = "";

  await test.step("RF-NUC-67 (claves de API de /account): «Mi cuenta» tiene la sección «Claves de API», vacía al principio", async () => {
    await own.goto("/login");
    await signIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    await own.getByTestId("nav-account").click();
    await own.getByRole("link", { name: "Claves de API", exact: true }).click();
    await expect(own).toHaveURL(/\/account\/api-keys$/);
    await expect(own.getByTestId("api-keys-empty")).toBeVisible();
    await expect(own.getByLabel("Caducidad")).toHaveValue("90");
    await expect(own.getByLabel("Hogar")).toHaveValue("");
  });

  await test.step("crear una clave la enseña UNA vez, con su botón de copiar; al cerrar el aviso desaparece del navegador", async () => {
    await own.getByLabel("Nombre").fill("Script de copias");
    await own.getByRole("button", { name: "Crear clave" }).click();
    const created = own.getByTestId("api-key-created");
    await expect(own.getByRole("heading", { name: "Clave creada: «Script de copias»" })).toBeVisible();
    await expect(created).toContainText("es la única vez que se muestra");
    key = await own.getByTestId("api-key-value").inputValue();
    expect(key).toMatch(KEY);
    await expect(created).toContainText(`Authorization: Bearer ${key.slice(0, 8)}…`);
    await expect(created.getByRole("button", { name: "Copiar clave" })).toBeVisible();

    mcpConfig = await own.getByTestId("api-key-mcp-config").innerText();
    await expect(created.getByRole("button", { name: "Copiar configuración MCP" })).toBeVisible();
    await own.getByTestId("api-key-done").click();
    await expect(own.getByTestId("api-key-created")).toHaveCount(0);
    // Ni la página ni el almacenamiento del navegador conservan la clave.
    expect(await own.content()).not.toContain(key);
    expect(await own.content()).not.toContain(key.slice(8));
    expect(await own.evaluate(() => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage }))).not.toContain("fgr_");
    // Recargar tampoco la devuelve: el servidor no la tiene.
    await own.reload();
    await expect(own.getByTestId("api-keys-list").locator("li")).toHaveCount(1);
    expect(await own.content()).not.toContain(key.slice(8));
  });

  await test.step("el script usa la clave sin cookies ni `Origin`, y la web no deja gestionar claves con ella", async () => {
    const me = await script.get("/api/v1/me", { headers: bearer(key) });
    expect(me.status(), await me.text()).toBe(200);
    expect(await me.json()).toMatchObject({ email: person.email });
    const household = await script.get(`/api/v1/households/${person.householdId}`, { headers: bearer(key) });
    expect(household.status()).toBe(200);
    expect(await household.json()).toMatchObject({ name: person.household });
    expect((await script.get("/api/v1/me/api-keys", { headers: bearer(key) })).status()).toBe(403);
    expect((await script.post("/api/v1/me/api-keys", { headers: { ...bearer(key), origin }, data: { name: "Otra" } })).status()).toBe(403);
  });

  await test.step("RF-NUC-140, RF-NUC-143 (web): la configuración MCP que enseña la web funciona tal cual en /api/mcp", async () => {
    const { mcpServers } = JSON.parse(mcpConfig) as { mcpServers: { fogarr: { url: string; headers: Record<string, string> } } };
    expect(mcpServers.fogarr).toEqual({ type: "http", url: `${origin}/api/mcp`, headers: { Authorization: `Bearer ${key}` } });
    const reply = await script.post(mcpServers.fogarr.url, {
      headers: { ...mcpServers.fogarr.headers, accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "core_list_households", arguments: {} } },
    });
    expect(reply.status(), await reply.text()).toBe(200);
    expect(await reply.text()).toContain(person.householdId);
  });

  await test.step("la lista enseña nombre, prefijo, ámbito, caducidad y último uso, nunca la clave", async () => {
    await own.reload();
    const item = own.getByTestId("api-keys-list").locator("li");
    await expect(item).toHaveCount(1);
    await expect(item).toContainText("Script de copias");
    await expect(item).toContainText(`${key.slice(0, 8)}…`);
    await expect(item).toContainText("Todos mis hogares");
    await expect(item).toContainText("caduca el");
    await expect(item).toContainText("Último uso:");
  });

  await test.step("una clave limitada a un hogar (30 días) solo entra en ese hogar", async () => {
    await own.getByLabel("Nombre").fill("Solo la casa");
    await own.getByLabel("Caducidad").selectOption("30");
    await own.getByLabel("Hogar").selectOption({ label: person.household });
    await own.getByRole("button", { name: "Crear clave" }).click();
    scopedKey = await own.getByTestId("api-key-value").inputValue();
    expect(scopedKey).toMatch(KEY);
    expect(scopedKey).not.toBe(key);
    await own.getByTestId("api-key-done").click();
    const item = own.getByTestId("api-keys-list").locator("li").first();
    await expect(item).toContainText("Solo la casa");
    await expect(item).toContainText(`Solo «${person.household}»`);
    await expect(item).toContainText("Sin uso todavía");

    expect((await script.get(`/api/v1/households/${person.householdId}`, { headers: bearer(scopedKey) })).status()).toBe(200);
    const mine = (await (await script.get("/api/v1/households", { headers: bearer(key) })).json()) as { items: Array<{ id: string }> };
    const personal = mine.items.find((household) => household.id !== person.householdId);
    expect(personal).toBeDefined();
    const other = await script.get(`/api/v1/households/${personal?.id}`, { headers: bearer(scopedKey) });
    expect(other.status()).toBe(404);
    expect(await other.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  await test.step("revocar pide confirmación; al confirmar, la clave desaparece y recibe 401 en la siguiente petición", async () => {
    await own.getByRole("button", { name: "Revocar Script de copias" }).click();
    const dialog = own.getByRole("dialog");
    await expect(dialog).toContainText("¿Revocar «Script de copias»?");
    // Cancelar no hace nada.
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    expect((await script.get("/api/v1/me", { headers: bearer(key) })).status()).toBe(200);
    await own.getByRole("button", { name: "Revocar Script de copias" }).click();
    await own.getByRole("dialog").getByRole("button", { name: "Revocar", exact: true }).click();
    await expect(own.getByTestId("api-keys-list").locator("li")).toHaveCount(1);
    await expect(own.getByTestId("api-keys-list")).not.toContainText("Script de copias");
    const revoked = await script.get("/api/v1/me", { headers: bearer(key) });
    expect(revoked.status()).toBe(401);
    expect(await revoked.json()).toMatchObject({ code: "UNAUTHORIZED" });
    // La otra sigue viva.
    expect((await script.get("/api/v1/me", { headers: bearer(scopedKey) })).status()).toBe(200);
  });

  await test.step("RF-NUC-13 (claves al cambiar la contraseña): cambiar la contraseña revoca las claves que queden y lo dice", async () => {
    await own.getByRole("link", { name: "Seguridad", exact: true }).click();
    await own.getByLabel("Contraseña actual").fill(person.password);
    await own.getByLabel("Contraseña nueva", { exact: true }).fill("e2e-otra-contraseña-más");
    await own.getByLabel("Repite la contraseña nueva").fill("e2e-otra-contraseña-más");
    await own.getByRole("button", { name: "Cambiar la contraseña" }).click();
    await expect(own.getByTestId("account-password-changed")).toContainText("Se ha revocado 1 clave de API");
    expect((await script.get("/api/v1/me", { headers: bearer(scopedKey) })).status()).toBe(401);
    await own.getByRole("link", { name: "Claves de API", exact: true }).click();
    await expect(own.getByTestId("api-keys-empty")).toBeVisible();
  });

  await script.dispose();
  await own.context().close();
  expect(problems).toEqual([]);
});
