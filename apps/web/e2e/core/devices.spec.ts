import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";

// Dispositivos, con una persona NUEVA por prueba (no toca a la administradora que usan en
// paralelo las demás). LA PRUEBA HACE DE APLICACIÓN MÓVIL: lee el código, lo canjea en
// `POST /api/v1/devices/token` sin cookies, llama a la API con el Bearer y comprueba qué
// pasa cuando la web desvincula el dispositivo.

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
}

/** La administradora crea un hogar y una invitación, y la persona nueva se registra con ella. */
/** `ip`: el registro tiene un cupo por IP; cada persona se registra desde la suya para no gastar el de otras pruebas. */
async function register(admin: Page, origin: string, unique: string, name: string, ip: string): Promise<Person> {
  const person = { name, email: `${name.toLowerCase()}-${unique}@fogarr.test`, password: "e2e-contraseña-del-móvil" };
  const created = await admin.request.post("/api/v1/households", { headers: { origin }, data: { name: `Dispositivos ${unique}`, type: "HOME" } });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const invite = await admin.request.post(`/api/v1/households/${id}/invites`, { headers: { origin }, data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() } });
  expect(invite.status()).toBe(201);
  const { token } = (await invite.json()) as { token: string };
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

interface Credentials {
  deviceId: string;
  accessToken: string;
  refreshToken: string;
  user: { name: string; email: string };
}

const bearer = (credentials: Credentials) => ({ authorization: `Bearer ${credentials.accessToken}` });
const PHONE = { name: "Pixel 9 de pruebas", platform: "ANDROID", appVersion: "1.6.0" };

test("RF-NUC-154 (web y canje), RF-NUC-156 (lista y revocar en la web), RF-NUC-13 (casilla de dispositivos): generar el QR → canjearlo como aplicación → verlo en la lista → desvincularlo → su token deja de servir; y cambiar la contraseña desvincula el resto", async ({ page, browser, baseURL, playwright }, testInfo) => {
  const problems: string[] = [];
  const origin = String(baseURL);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 120 : 20) + testInfo.retry;
  const person = await register(page, origin, unique, `Dora${testInfo.project.name}`, `192.0.2.${octet}`);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  // La «aplicación»: un cliente HTTP sin cookies, con su propia IP.
  const app: APIRequestContext = await playwright.request.newContext({ baseURL: origin, storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${octet}`, "x-fogarr-client": "mobile/1.6.0 (android; build 57; api 7)" } });
  let credentials: Credentials | null = null;
  let code = "";

  await test.step("RF-NUC-67 (dispositivos de /account): «Mi cuenta» tiene la sección «Dispositivos», vacía al principio", async () => {
    await own.goto("/login");
    await signIn(own, person.email, person.password);
    await expect(own.getByTestId("dashboard")).toBeVisible();
    await own.getByTestId("nav-account").click();
    await own.getByRole("link", { name: "Dispositivos", exact: true }).click();
    await expect(own).toHaveURL(/\/account\/devices$/);
    await expect(own.getByTestId("devices-empty")).toBeVisible();
  });

  await test.step("«Añadir dispositivo» enseña el QR con fogarr://pair?server=…&code=… y el mismo código en texto", async () => {
    await own.getByTestId("device-add").click();
    await expect(own.getByTestId("device-pairing")).toBeVisible();
    const qr = own.getByTestId("qr-code");
    await expect(qr).toBeVisible();
    await expect(qr).toHaveAttribute("aria-label", "Código QR para vincular un dispositivo");
    const shown = (await own.getByTestId("device-pairing-code").innerText()).trim();
    expect(shown).toMatch(/^[ABCDEFGHJKMNPQRSTVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTVWXYZ23456789]{4}$/);
    code = shown.replace("-", "");
    await expect(own.getByTestId("device-pairing-server")).toHaveText(origin);
    // Lo que codifica el QR es exactamente eso, y el dibujo tiene módulos.
    expect(await qr.getAttribute("data-content")).toBe(`fogarr://pair?server=${encodeURIComponent(origin)}&code=${code}`);
    expect(((await qr.locator("path").getAttribute("d")) ?? "").length).toBeGreaterThan(1000);
  });

  await test.step("la aplicación canjea el código (tecleado a mano, con guion) y su Bearer funciona", async () => {
    const reply = await app.post("/api/v1/devices/token", { data: { grant: "pairing_code", code: `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase(), device: PHONE } });
    expect(reply.status(), await reply.text()).toBe(200);
    credentials = (await reply.json()) as Credentials;
    expect(credentials.accessToken).toMatch(/^fgd_a_[A-Za-z0-9_-]{43}$/);
    expect(credentials.refreshToken).toMatch(/^fgd_r_[A-Za-z0-9_-]{43}$/);
    expect(credentials.user).toMatchObject({ name: person.name, email: person.email });
    const me = await app.get("/api/v1/me", { headers: bearer(credentials) });
    expect(me.status()).toBe(200);
    expect(await me.json()).toMatchObject({ email: person.email });
    // El código era de un solo uso.
    const again = await app.post("/api/v1/devices/token", { data: { grant: "pairing_code", code, device: PHONE } });
    expect(again.status()).toBe(403);
    expect(await again.json()).toMatchObject({ code: "PAIRING_CODE_INVALID" });
  });

  await test.step("la web ve llegar el dispositivo sin recargar: el QR se retira y aparece en la lista", async () => {
    await expect(own.getByTestId("device-paired")).toHaveText(`Dispositivo vinculado: ${PHONE.name}`);
    await expect(own.getByTestId("device-pairing")).toHaveCount(0);
    const item = own.locator(`[data-device="${credentials?.deviceId}"]`);
    await expect(item).toContainText(PHONE.name);
    await expect(item).toContainText("Android · aplicación 1.6.0");
    await expect(item).toContainText("Último uso");
    await expect(own.getByTestId("devices-list").locator("li")).toHaveCount(1);
    // Ni la página ni el almacenamiento del navegador guardan el token ni el código.
    const html = await own.content();
    expect(html).not.toContain("fgd_");
    expect(html).not.toContain(code);
    expect(await own.evaluate(() => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage }))).not.toMatch(/fgd_|pairing/);
  });

  await test.step("desvincular pide confirmación; al confirmar, el dispositivo desaparece y su token recibe 401 DEVICE_REVOKED en la siguiente petición", async () => {
    await own.getByRole("button", { name: `Desvincular ${PHONE.name}` }).click();
    const dialog = own.getByRole("dialog");
    await expect(dialog).toContainText(`¿Desvincular «${PHONE.name}»?`);
    // Cancelar no hace nada.
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    expect((await app.get("/api/v1/me", { headers: bearer(credentials as Credentials) })).status()).toBe(200);
    await own.getByRole("button", { name: `Desvincular ${PHONE.name}` }).click();
    await own.getByRole("dialog").getByRole("button", { name: "Desvincular", exact: true }).click();
    await expect(own.getByTestId("devices-empty")).toBeVisible();
    const revoked = await app.get("/api/v1/me", { headers: bearer(credentials as Credentials) });
    expect(revoked.status()).toBe(401);
    expect(await revoked.json()).toMatchObject({ code: "DEVICE_REVOKED" });
    const renewal = await app.post("/api/v1/devices/token", { data: { grant: "refresh_token", refreshToken: (credentials as Credentials).refreshToken } });
    expect(renewal.status()).toBe(401);
    expect(await renewal.json()).toMatchObject({ code: "DEVICE_REVOKED" });
  });

  await test.step("RF-NUC-13 (casilla de dispositivos): cambiar la contraseña con la casilla marcada (por defecto) desvincula los dispositivos que queden", async () => {
    await own.getByTestId("device-add").click();
    const second = (await own.getByTestId("device-pairing-code").innerText()).trim();
    const reply = await app.post("/api/v1/devices/token", { data: { grant: "pairing_code", code: second, device: { ...PHONE, name: "Tableta de pruebas", platform: "IOS" } } });
    expect(reply.status(), await reply.text()).toBe(200);
    const tablet = (await reply.json()) as Credentials;
    await expect(own.getByTestId("device-paired")).toHaveText("Dispositivo vinculado: Tableta de pruebas");
    await expect(own.locator(`[data-device="${tablet.deviceId}"]`)).toContainText("iPhone o iPad");

    await own.getByRole("link", { name: "Seguridad", exact: true }).click();
    const box = own.getByLabel("Desvincular también todos los dispositivos");
    await expect(box).toBeChecked();
    await own.getByLabel("Contraseña actual").fill(person.password);
    await own.getByLabel("Contraseña nueva", { exact: true }).fill("e2e-otra-contraseña-más");
    await own.getByLabel("Repite la contraseña nueva").fill("e2e-otra-contraseña-más");
    await own.getByRole("button", { name: "Cambiar la contraseña" }).click();
    await expect(own.getByTestId("account-password-changed")).toContainText("Se ha desvinculado 1 dispositivo");
    const after = await app.get("/api/v1/me", { headers: bearer(tablet) });
    expect(after.status()).toBe(401);
    expect(await after.json()).toMatchObject({ code: "DEVICE_REVOKED" });
    await own.getByRole("link", { name: "Dispositivos", exact: true }).click();
    await expect(own.getByTestId("devices-empty")).toBeVisible();
  });

  await app.dispose();
  await own.context().close();
  expect(problems).toEqual([]);
});

test("RF-NUC-153 (página /pair): exige sesión, enseña qué se va a autorizar, no hace nada hasta confirmar y devuelve el código solo a fogarr://pair; la aplicación lo canjea con su verificador", async ({ page, browser, baseURL, playwright }, testInfo) => {
  const problems: string[] = [];
  const origin = String(baseURL);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const octet = (testInfo.project.name === "mobile" ? 140 : 40) + testInfo.retry;
  const person = await register(page, origin, unique, `Paula${testInfo.project.name}`, `192.0.2.${octet}`);
  const own = await ownPage(browser, `203.0.113.${octet}`, problems);
  const app = await playwright.request.newContext({ baseURL: origin, storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": `198.51.100.${octet}` } });
  const pairingRequests: string[] = [];
  own.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/devices/pairings") pairingRequests.push(request.method());
  });

  // Lo que hace la aplicación antes de abrir el navegador del sistema.
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  const state = randomBytes(16).toString("base64url");
  const device = "iPhone de Paula";
  const query = new URLSearchParams({ challenge, state, device, platform: "ios" });
  // Un intento de colar otro destino: la página no lo lee.
  query.set("redirect_uri", "https://malo.example/");
  const url = `/pair?${query.toString()}`;

  await test.step("sin sesión, /pair lleva al inicio de sesión y vuelve a la misma petición", async () => {
    const response = await own.goto(url);
    // La carcasa no se deja enmarcar (clic inducido).
    expect(response?.headers()["x-frame-options"]).toBe("DENY");
    expect(response?.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
    await expect(own).toHaveURL(/\/login\?redirect=/);
    await signIn(own, person.email, person.password);
    await expect(own.getByTestId("pair")).toBeVisible();
    expect(new URL(own.url()).pathname).toBe("/pair");
  });

  await test.step("enseña el dispositivo, la plataforma, la cuenta y el servidor, y abrir la página no aprueba nada", async () => {
    await expect(own.getByRole("heading", { level: 2 })).toHaveText(`¿Vincular «${device}» con tu cuenta?`);
    await expect(own.getByTestId("pair-device")).toHaveText(`${device} · iPhone o iPad`);
    await expect(own.getByTestId("pair-account")).toHaveText(`${person.name} (${person.email})`);
    await expect(own.getByTestId("pair-server")).toContainText("Casa de pruebas");
    await expect(own.getByTestId("pair-server")).toContainText(new URL(origin).host);
    // Recargar tampoco: hace falta el clic.
    await own.reload();
    await expect(own.getByTestId("pair-confirm")).toBeVisible();
    expect(pairingRequests).toEqual([]);
  });

  let returnUrl = "";
  await test.step("al pulsar «Vincular» se crea el código y el único destino es fogarr://pair?code=…&state=…", async () => {
    await own.getByTestId("pair-confirm").click();
    await expect(own.getByTestId("pair-done")).toBeVisible();
    expect(pairingRequests).toEqual(["POST"]);
    returnUrl = (await own.getByTestId("pair-open-app").getAttribute("href")) ?? "";
    const target = new URL(returnUrl);
    expect(target.protocol).toBe("fogarr:");
    expect(target.host).toBe("pair");
    expect([...target.searchParams.keys()]).toEqual(["code", "state"]);
    expect(target.searchParams.get("state")).toBe(state);
    expect(returnUrl).not.toContain("malo.example");
    // Ningún otro enlace de la página saca el código fuera.
    const links = await own.locator("a[href]").evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href") ?? ""));
    expect(links.filter((href) => !href.startsWith("/") && !href.startsWith("fogarr://pair?"))).toEqual([]);
  });

  await test.step("la aplicación canjea el código con su verificador; sin él no sirve, y el dispositivo lleva el nombre aprobado", async () => {
    const code = new URL(returnUrl).searchParams.get("code") ?? "";
    const reply = await app.post("/api/v1/devices/token", { data: { grant: "pairing_code", code, codeVerifier: verifier, device: { name: "Otro nombre", platform: "ANDROID" } } });
    expect(reply.status(), await reply.text()).toBe(200);
    const credentials = (await reply.json()) as Credentials;
    expect(credentials.user).toMatchObject({ email: person.email });
    const devices = await app.get("/api/v1/me/devices", { headers: bearer(credentials) });
    expect(((await devices.json()) as { items: { name: string; platform: string; current: boolean }[] }).items).toMatchObject([{ name: device, platform: "IOS", current: true }]);
    // La web lo lista también.
    await own.goto("/account/devices");
    await expect(own.locator(`[data-device="${credentials.deviceId}"]`)).toContainText(device);
  });

  await test.step("un segundo código, canjeado SIN verificador o con otro, no da credenciales", async () => {
    await own.goto(url);
    await own.getByTestId("pair-confirm").click();
    const second = new URL((await own.getByTestId("pair-open-app").getAttribute("href")) ?? "").searchParams.get("code") ?? "";
    const without = await app.post("/api/v1/devices/token", { data: { grant: "pairing_code", code: second, device: PHONE } });
    expect(without.status()).toBe(403);
    expect(await without.json()).toMatchObject({ code: "PAIRING_CODE_INVALID" });
    // Quemado: ya ni con el verificador bueno.
    expect((await app.post("/api/v1/devices/token", { data: { grant: "pairing_code", code: second, codeVerifier: verifier } })).status()).toBe(403);
  });

  await test.step("una petición incompleta o con otro método PKCE no ofrece ningún botón, y «No vincular» no crea nada", async () => {
    const before = pairingRequests.length;
    for (const bad of [`/pair?state=${state}&device=x&platform=ios`, `/pair?${new URLSearchParams({ challenge, state, device, platform: "ios", method: "plain" }).toString()}`, "/pair"]) {
      await own.goto(bad);
      await expect(own.getByTestId("pair-invalid")).toBeVisible();
      await expect(own.getByTestId("pair-confirm")).toHaveCount(0);
    }
    await own.goto(url);
    await own.getByTestId("pair-cancel").click();
    await expect(own.getByTestId("pair-canceled")).toBeVisible();
    await expect(own.getByTestId("pair-confirm")).toHaveCount(0);
    expect(pairingRequests.length).toBe(before);
  });

  await app.dispose();
  await own.context().close();
  expect(problems).toEqual([]);
});
