import { deflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { SIGNED_OUT } from "../support/account";

// Recorrido de los adjuntos con su primer uso real, la imagen de perfil, y una persona NUEVA:
// sube una imagen de verdad → la ve (servida por la API como WebP) → sigue ahí al recargar →
// un fichero que no es una imagen se rechaza → la borra y deja de servirse.

/** Infracciones de la CSP y errores de página. */
function watch(page: Page, problems: string[]): void {
  page.on("console", (message) => {
    if (message.type() === "error" && /content security policy/i.test(message.text())) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
}

/** Un PNG de verdad (RGB, sin entrelazar) de un color liso, hecho a mano. */
function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (data: Buffer) => (data.reduce((c, byte) => (crcTable[(c ^ byte) & 0xff] as number) ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, index) => [r, g, b][index % 3] as number)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}

test("RF-NUC-12 (avatar con imagen en la web), RF-NUC-70 (subida desde la web), RF-NUC-71 (la web muestra el adjunto), RF-NUC-74 (borrado desde la web): sube una imagen de perfil → se ve → rechaza lo que no es imagen → la borra", async ({ page, browser, baseURL }, testInfo) => {
  const problems: string[] = [];
  const origin = String(baseURL);
  const unique = `${testInfo.project.name}${testInfo.retry}${Date.now().toString(36)}`;
  const person = { name: `Fina ${testInfo.project.name}`, email: `fina-${unique}@fogarr.test`, password: "e2e-contraseña-de-fina" };
  const ip = `203.0.113.${(testInfo.project.name === "mobile" ? 140 : 50) + testInfo.retry}`;

  await test.step("preparación: la administradora invita y la persona nueva se registra (con su hogar personal)", async () => {
    const created = await page.request.post("/api/v1/households", { headers: { origin }, data: { name: `Adjuntos ${unique}`, type: "HOME" } });
    expect(created.status()).toBe(201);
    const invite = await page.request.post(`/api/v1/households/${((await created.json()) as { id: string }).id}/invites`, {
      headers: { origin },
      data: { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
    });
    expect(invite.status()).toBe(201);
    const registered = await page.request.post("/api/v1/register", {
      headers: { origin },
      data: { name: person.name, email: person.email, password: person.password, inviteToken: ((await invite.json()) as { token: string }).token },
    });
    expect(registered.status()).toBe(202);
  });

  const context = await browser.newContext({ storageState: SIGNED_OUT, extraHTTPHeaders: { "x-forwarded-for": ip } });
  const own = await context.newPage();
  watch(own, problems);
  await own.goto("/login");
  await own.getByLabel("Correo electrónico").fill(person.email);
  await own.getByLabel("Contraseña").fill(person.password);
  await own.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(own.getByTestId("dashboard")).toBeVisible();
  await own.goto("/account");
  const section = own.getByTestId("account-avatar-image");
  const image = section.getByTestId("attachment-image");
  let contentUrl = "";

  await test.step("RF-NUC-70 (subida desde la web): sube un PNG de verdad y la respuesta es un adjunto WebP con miniatura", async () => {
    await expect(section).toBeVisible();
    await expect(image).toHaveCount(0);
    const uploading = own.waitForResponse((response) => response.request().method() === "POST" && /\/api\/v1\/households\/[^/]+\/attachments$/.test(new URL(response.url()).pathname));
    await section.getByTestId("attachment-input").setInputFiles({ name: "yo en la playa.png", mimeType: "image/png", buffer: png(640, 480, [200, 80, 40]) });
    const response = await uploading;
    expect(response.status()).toBe(201);
    expect(response.request().headers()["content-type"]).toContain("multipart/form-data");
    expect(await response.json()).toMatchObject({ mimeType: "image/webp", width: 640, height: 480, hasThumb: true, originalName: "yo en la playa.png" });
  });

  await test.step("RF-NUC-71 (la web muestra el adjunto): la imagen se ve, la sirve la API como WebP con nosniff, y sigue ahí al recargar", async () => {
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute("alt", "Tu imagen de perfil");
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth)).toBe(400);
    contentUrl = String(await image.getAttribute("src"));
    expect(contentUrl).toMatch(/^\/api\/v1\/households\/[a-z0-9]+\/attachments\/[a-z0-9]+\/content\?variant=thumb$/);
    const served = await own.request.get(contentUrl);
    expect(served.status()).toBe(200);
    expect(served.headers()["content-type"]).toBe("image/webp");
    expect(served.headers()["x-content-type-options"]).toBe("nosniff");
    expect(served.headers()["content-disposition"]).toContain("inline; filename=");
    expect((await served.body()).subarray(8, 12).toString("latin1")).toBe("WEBP");
    // Sin sesión no se sirve; y la administradora, que no es de ese hogar personal, recibe 404.
    expect((await (await browser.newContext({ storageState: SIGNED_OUT })).request.get(`${origin}${contentUrl}`)).status()).toBe(401);
    expect((await page.request.get(contentUrl)).status()).toBe(404);

    await own.reload();
    await expect(own.getByTestId("account-avatar-image").getByTestId("attachment-image")).toBeVisible();
    await expect(own.getByTestId("account-avatar-image").getByTestId("attachment-image")).toHaveAttribute("src", contentUrl);
    // Guardar el resto del perfil no borra la imagen.
    await own.getByTestId("account-profile").getByRole("button", { name: "Guardar" }).click();
    await expect(own.getByTestId("account-saved")).toBeVisible();
    await expect(image).toHaveAttribute("src", contentUrl);
  });

  await test.step("RF-NUC-70 (tipo por contenido, en la web): una página con nombre y tipo de imagen se rechaza y la imagen anterior sigue", async () => {
    await section.getByTestId("attachment-input").setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: Buffer.from("<!doctype html><script>alert(1)</script>") });
    await expect(section.getByTestId("attachment-error")).toHaveText("Ese tipo de fichero no se admite. Sube una imagen (JPEG, PNG o WebP) o un PDF");
    await expect(image).toHaveAttribute("src", contentUrl);
  });

  await test.step("RF-NUC-74 (borrado desde la web): al quitar la imagen desaparece y su dirección deja de servirse", async () => {
    await section.getByTestId("account-avatar-image-remove").click();
    const dialog = own.getByRole("dialog");
    await expect(dialog).toContainText("¿Quitar la imagen de perfil?");
    await dialog.getByRole("button", { name: "Quitar la imagen" }).click();
    await expect(image).toHaveCount(0);
    await expect(section.getByTestId("account-avatar-image-remove")).toHaveCount(0);
    expect((await own.request.get(contentUrl)).status()).toBe(404);
    await own.reload();
    await expect(own.getByTestId("account-avatar-image")).toBeVisible();
    await expect(own.getByTestId("account-avatar-image").getByTestId("attachment-image")).toHaveCount(0);
  });

  expect(problems).toEqual([]);
  await context.close();
});
