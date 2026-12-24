import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EntityRef, MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { copyToHousehold, link, listFor, listForMany, MAX_INPUT_PIXELS, purgeAttachments, unlink } from "@/core/attachments";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Adjuntos de extremo a extremo contra PostgreSQL REAL y un disco REAL (una carpeta
// temporal como `FOGARR_DATA_DIR`): el arranque de verdad (`bootstrap` + `createApp`) en
// memoria, con ficheros de verdad (imágenes generadas con `sharp`, PDF, y todo lo que NO debe
// entrar). Es la batería de seguridad de la subida de ficheros
// (docs/arquitectura/03-tenancy-y-seguridad.md, apartado 7): cada afirmación se comprueba
// mirando la respuesta, la base de datos y el disco.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const MAX_UPLOAD_MB = 1;
const MB = 1024 * 1024;
const DAY = 24 * 60 * 60_000;

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
  headers: Headers;
  bytes: Buffer;
}

interface User {
  id: string;
  name: string;
  cookie: string;
}

interface Part {
  name: string;
  data: Uint8Array | string;
  /** Tal cual va en la cabecera de la parte: aquí se puede mentir y meter cualquier byte. */
  filename?: string;
  type?: string;
}

/** Cuerpo `multipart/form-data` montado a mano, para controlar cada byte de las cabeceras. */
function multipart(parts: readonly Part[]): { body: Buffer; contentType: string } {
  const boundary = `----fogarr${createId()}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    const filename = part.filename === undefined ? "" : `; filename="${part.filename}"`;
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"${filename}\r\n`, "utf8"));
    if (part.type !== undefined) chunks.push(Buffer.from(`Content-Type: ${part.type}\r\n`, "utf8"));
    chunks.push(Buffer.from("\r\n"), Buffer.from(part.data), Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Todos los ficheros bajo una carpeta, como rutas relativas ordenadas. */
function tree(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
    .sort();
}

describe.skipIf(!integrationDatabaseAvailable())("adjuntos (PostgreSQL y disco)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  /**
   * Carpeta propia de este fichero; el directorio de datos va DENTRO. Así «nada se escribe
   * junto al directorio de datos» (RF-NUC-70) se comprueba en una carpeta que no comparte
   * nadie: en el `/tmp` del sistema cualquier otro proceso crea ficheros cuando quiere.
   */
  let sandboxDir = "";
  let dataDir = "";
  let ipCounter = 0;
  let passwordHash = "";

  // Ana: OWNER de «Casa A» (con su hogar personal). Dani: ADMIN, Carlos: MEMBER, Eva: LIMITED
  // y Gus: GUEST de Casa A. Berta: OWNER de «Casa B». Fede no está en ningún hogar compartido.
  let ana: User;
  let berta: User;
  let carlos: User;
  let dani: User;
  let eva: User;
  let gus: User;
  let fede: User;
  let casaA = "";
  let casaB = "";
  let personalA = "";
  const members: Record<string, string> = {};
  const fixtures: Record<"jpeg" | "png" | "webp" | "pdf" | "exif" | "big", Buffer> = {} as never;

  const attachmentsRoot = () => path.join(dataDir, "attachments");
  const stored = () => tree(attachmentsRoot()).filter((file) => !file.startsWith(".tmp"));
  const temporary = () => tree(path.join(attachmentsRoot(), ".tmp"));
  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const rowsOf = (householdId: string) =>
    integrationDb().selectFrom("core_attachment").selectAll().where("householdId", "=", householdId).orderBy("createdAt").orderBy("id").execute();
  const rowOf = (id: string) => integrationDb().selectFrom("core_attachment").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const countRows = async () => Number((await integrationDb().selectFrom("core_attachment").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow()).n);
  /** Estado completo, para comprobar que una petición rechazada NO ha dejado nada. */
  const footprint = async () => JSON.stringify({ rows: await countRows(), files: tree(attachmentsRoot()) });

  async function request(method: string, url: string, init: { cookie?: string; headers?: Record<string, string>; body?: BodyInit; origin?: string | null } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, ...init.headers };
    if (init.origin !== null) headers["origin"] = init.origin ?? ORIGIN;
    if (init.cookie) headers["cookie"] = init.cookie;
    const response = await app.request(url, {
      method,
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
      // Los cuerpos en flujo (subidas sin `Content-Length`, o que se cortan) lo exigen.
      ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
    } as RequestInit);
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString("utf8");
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers, bytes };
  }

  const get = (user: User | null, url: string) => request("GET", url, user ? { cookie: user.cookie } : {});
  const del = (user: User, url: string) => request("DELETE", url, { cookie: user.cookie, headers: { "content-type": "application/json" }, body: "{}" });
  const sendJson = (user: User, method: string, url: string, body: unknown) =>
    request(method, url, { cookie: user.cookie, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  interface UploadOptions {
    filename?: string;
    type?: string;
    title?: string;
    headers?: Record<string, string>;
    origin?: string | null;
  }

  /** Sube `data` como lo haría un cliente: una parte `file` (con el nombre y el tipo que se le DIGA) y, si acaso, `title`. */
  function upload(user: User | null, householdId: string, data: Uint8Array | string, options: UploadOptions = {}): Promise<Reply> {
    const parts: Part[] = [{ name: "file", data, filename: options.filename ?? "foto.jpg", type: options.type ?? "application/octet-stream" }];
    if (options.title !== undefined) parts.push({ name: "title", data: options.title });
    const { body, contentType } = multipart(parts);
    return request("POST", H(householdId, "/attachments"), {
      ...(user ? { cookie: user.cookie } : {}),
      headers: { "content-type": contentType, ...options.headers },
      body: new Uint8Array(body),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
    });
  }

  /** Sube y exige el 201: devuelve el `id`. */
  async function uploaded(user: User, householdId: string, data: Uint8Array = fixtures.jpeg, options: UploadOptions = {}): Promise<string> {
    const reply = await upload(user, householdId, data, options);
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json?.["id"]);
  }

  const content = (user: User | null, householdId: string, id: string, variant?: string) =>
    get(user, H(householdId, `/attachments/${id}/content${variant ? `?variant=${variant}` : ""}`));

  async function openSession(email: string): Promise<string> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ipCounter += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`));
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return cookie.split(";")[0] as string;
  }

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, name, cookie: await openSession(email) };
  }

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }

  async function createHousehold(owner: User, name: string): Promise<string> {
    const created = await sendJson(owner, "POST", "/api/v1/households", { name, type: "HOME" });
    expect(created.status).toBe(201);
    return String(created.json?.["id"]);
  }

  /** Contexto de hogar de un usuario, como el que recibe un servicio de módulo. */
  async function contextOf(user: User, householdId: string, now = new Date()): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now })).ctx;
  }

  async function createPet(householdId: string, name: string): Promise<EntityRef> {
    const id = createId();
    await integrationDb().insertInto("pets_pet").values({ id, householdId, name, speciesKey: "dog", updatedAt: new Date() }).execute();
    return { moduleId: "pets", entityType: "pet", entityId: id };
  }

  const memberRef = (id: string): EntityRef => ({ moduleId: "core", entityType: "member", entityId: id });
  /** Una entidad del núcleo nueva (un miembro sin cuenta) a la que enlazar, sin enlaces de otras pruebas. */
  async function freshRef(householdId: string): Promise<EntityRef> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: null, displayName: "Sin cuenta", role: "MEMBER" }).execute();
    return memberRef(id);
  }
  /** Hogar personal de un usuario creado a mano (el asistente y el registro lo crean solos). */
  async function createPersonalHousehold(user: User): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_household").values({ id, name: "Personal", type: "PERSONAL", timezone: "Europe/Madrid", createdByUserId: user.id }).execute();
    await integrationDb().insertInto("core_member").values({ id: createId(), householdId: id, userId: user.id, displayName: user.name, role: "OWNER" }).execute();
    return id;
  }
  const linksOf = (attachmentId: string) =>
    integrationDb().selectFrom("core_attachment_link").select(["refModule", "refType", "refId", "role", "householdId"]).where("attachmentId", "=", attachmentId).orderBy("refModule").execute();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_attachments");
    sandboxDir = mkdtempSync(path.join(tmpdir(), "fogarr-attachments-"));
    dataDir = path.join(sandboxDir, "data");
    mkdirSync(dataDir);
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
        FOGARR_MAX_UPLOAD_MB: String(MAX_UPLOAD_MB),
      }),
    );
    app = createApp(deps);

    const setup = await request("POST", "/api/v1/setup", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } }),
    });
    expect(setup.status).toBe(201);
    casaA = String(setup.json?.["householdId"]);
    personalA = String(setup.json?.["personalHouseholdId"]);
    ana = { id: String(setup.json?.["userId"]), name: "Ana", cookie: await openSession("ana@fogarr.test") };
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";

    [berta, carlos, dani, eva, gus, fede] = (await Promise.all(["Berta", "Carlos", "Dani", "Eva", "Gus", "Fede"].map(createUser))) as [User, User, User, User, User, User];
    members["ana"] = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow()).id;
    members["dani"] = await join(casaA, dani, "ADMIN");
    members["carlos"] = await join(casaA, carlos, "MEMBER");
    members["eva"] = await join(casaA, eva, "LIMITED");
    members["gus"] = await join(casaA, gus, "GUEST");
    casaB = await createHousehold(berta, "Casa B");
    members["berta"] = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaB).executeTakeFirstOrThrow()).id;

    // Ficheros de verdad. Colores lisos: pesan poco y caben en el límite de 1 MB de esta batería.
    const flat = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } });
    fixtures.jpeg = await flat(640, 480).jpeg().toBuffer();
    fixtures.png = await flat(320, 200).png().toBuffer();
    fixtures.webp = await flat(300, 300).webp().toBuffer();
    fixtures.big = await flat(4000, 3000).jpeg().toBuffer();
    // Foto «de móvil»: girada por EXIF (orientación 6) y con la ubicación y el modelo en los metadatos.
    fixtures.exif = await flat(1200, 800)
      .withExif({
        IFD0: { Make: "CamaraEspia", Model: "Modelo-X", Copyright: "Ana Secreta" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "42/1 52/1 4800/100", GPSLongitudeRef: "W", GPSLongitude: "8/1 32/1 4000/100" },
      })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    fixtures.pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    if (sandboxDir) rmSync(sandboxDir, { recursive: true, force: true });
  });

  // Cada prueba empieza con el contador de subidas a cero: el límite tiene su propia prueba.
  beforeEach(async () => {
    await integrationDb().deleteFrom("core_rate_limit").where("key", "like", "attachment-upload%").execute();
  });

  // ------------------------------------------------------------------ Tipo por contenido

  describe("tipo real del fichero", () => {
    it("RF-NUC-70 (tipo por bytes mágicos): acepta JPEG, PNG, WebP y PDF por su CONTENIDO, digan lo que digan la extensión y el Content-Type, y guarda toda imagen como WebP", async () => {
      const cases: Array<[string, Buffer, UploadOptions, string]> = [
        ["jpeg con nombre y tipo honestos", fixtures.jpeg, { filename: "ticket.jpg", type: "image/jpeg" }, "image/webp"],
        ["jpeg que dice ser un texto", fixtures.jpeg, { filename: "nota.txt", type: "text/plain" }, "image/webp"],
        ["png que dice ser un ejecutable", fixtures.png, { filename: "setup.exe", type: "application/x-msdownload" }, "image/webp"],
        ["webp sin extensión", fixtures.webp, { filename: "sin-extension", type: "application/octet-stream" }, "image/webp"],
        ["pdf que dice ser una imagen", fixtures.pdf, { filename: "foto.png", type: "image/png" }, "application/pdf"],
      ];
      for (const [label, data, options, expected] of cases) {
        const reply = await upload(ana, casaA, data, options);
        expect(reply.status, label).toBe(201);
        expect(reply.json?.["mimeType"], label).toBe(expected);
        const row = await rowOf(String(reply.json?.["id"]));
        expect(row.mimeType, label).toBe(expected);
        const onDisk = readFileSync(path.join(attachmentsRoot(), row.storageKey));
        if (expected === "image/webp") {
          expect(onDisk.subarray(0, 4).toString("latin1"), label).toBe("RIFF");
          expect(onDisk.subarray(8, 12).toString("latin1"), label).toBe("WEBP");
          expect(row.storageKey.endsWith(".webp"), label).toBe(true);
          expect(reply.json, label).toMatchObject({ hasThumb: true });
          expect(existsSync(path.join(attachmentsRoot(), row.storageKey.replace(/\.webp$/, ".thumb.webp"))), label).toBe(true);
        } else {
          expect(onDisk.equals(data), label).toBe(true);
          expect(row.storageKey.endsWith(".pdf"), label).toBe(true);
          expect(reply.json, label).toMatchObject({ hasThumb: false, width: null, height: null });
        }
      }
    });

    it("RF-NUC-70 (tipo por bytes mágicos): rechaza con 422 UNSUPPORTED_FILE_TYPE lo que no es de la lista, aunque el nombre y el Content-Type digan que es una imagen, y no deja nada en disco ni en la base de datos", async () => {
      const html = "<!doctype html><html><body><script>alert(document.cookie)</script></body></html>";
      const svg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(document.cookie)</script></svg>';
      const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), Buffer.alloc(120)]);
      const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(58), Buffer.from([0x40, 0, 0, 0]), Buffer.from("PE\0\0"), Buffer.alloc(200)]);
      const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b])]);
      const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(60)]);
      // Políglota falso: la firma de un JPEG y, detrás, una página. No es una imagen.
      const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]), Buffer.from(html)]);
      const fakePng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(html)]);
      const truncated = fixtures.png.subarray(0, 40);
      const rejected: Array<[string, Uint8Array | string]> = [
        ["HTML", html],
        ["SVG con script", svg],
        ["ejecutable ELF", elf],
        ["ejecutable de Windows", exe],
        ["script de consola", "#!/bin/sh\nrm -rf /\n"],
        ["JavaScript", "fetch('/api/v1/me').then(r => r.json())"],
        ["GIF", gif],
        ["ZIP", zip],
        ["texto", "hola"],
        ["cabecera de JPEG con HTML detrás", fakeJpeg],
        ["cabecera de PNG con HTML detrás", fakePng],
        ["PNG truncado", truncated],
        ["fichero vacío", ""],
      ];
      const before = await footprint();
      for (const [label, data] of rejected) {
        for (const options of [
          { filename: "foto.jpg", type: "image/jpeg" },
          { filename: "foto.png", type: "image/png" },
          { filename: "documento.pdf", type: "application/pdf" },
        ]) {
          const reply = await upload(ana, casaA, data, options);
          expect(reply.status, `${label} como ${options.filename}`).toBe(422);
          expect(reply.json, label).toMatchObject({ code: "UNSUPPORTED_FILE_TYPE", status: 422 });
        }
        await integrationDb().deleteFrom("core_rate_limit").where("key", "like", "attachment-upload%").execute();
      }
      expect(await footprint()).toBe(before);
      expect(temporary()).toEqual([]);
    });

    it("RF-NUC-70 (recodificación): una imagen válida con una página pegada detrás se guarda SIN ella: al disco solo llegan los píxeles", async () => {
      const payload = "<script>alert(document.cookie)</script><?php system($_GET['c']); ?>";
      const polyglot = Buffer.concat([fixtures.jpeg, Buffer.from(payload)]);
      expect(polyglot.includes("<script>")).toBe(true);
      const id = await uploaded(ana, casaA, polyglot, { filename: "inocente.jpg", type: "image/jpeg" });
      const row = await rowOf(id);
      for (const file of [row.storageKey, row.storageKey.replace(/\.webp$/, ".thumb.webp")]) {
        const onDisk = readFileSync(path.join(attachmentsRoot(), file));
        expect(onDisk.includes("<script>")).toBe(false);
        expect(onDisk.includes("<?php")).toBe(false);
        expect((await sharp(onDisk).metadata()).format).toBe("webp");
      }
      const served = await content(ana, casaA, id);
      expect(served.headers.get("content-type")).toBe("image/webp");
      expect(served.bytes.includes("<script>")).toBe(false);
    });

    it("RF-NUC-70 (sin metadatos ni ubicación; rotación EXIF; 2560 px; miniatura de 400 px): la foto se guarda girada, sin EXIF ni GPS, y reducida", async () => {
      // La foto de partida SÍ lleva la ubicación y el modelo de la cámara.
      const source = await sharp(fixtures.exif).metadata();
      expect(source.orientation).toBe(6);
      expect(fixtures.exif.includes("CamaraEspia")).toBe(true);
      expect(fixtures.exif.includes("Ana Secreta")).toBe(true);
      expect(source.exif?.length ?? 0).toBeGreaterThan(0);

      const reply = await upload(ana, casaA, fixtures.exif, { filename: "vacaciones.jpg", type: "image/jpeg" });
      expect(reply.status).toBe(201);
      // Orientación 6 = girada 90°: la imagen de 1200 × 800 queda de 800 × 1200.
      expect(reply.json).toMatchObject({ width: 800, height: 1200, mimeType: "image/webp" });
      const row = await rowOf(String(reply.json?.["id"]));
      for (const [variant, file] of [["original", row.storageKey], ["thumb", row.storageKey.replace(/\.webp$/, ".thumb.webp")]] as const) {
        const onDisk = readFileSync(path.join(attachmentsRoot(), file));
        const metadata = await sharp(onDisk).metadata();
        expect(metadata.exif, variant).toBeUndefined();
        expect(metadata.xmp, variant).toBeUndefined();
        expect(metadata.iptc, variant).toBeUndefined();
        expect(metadata.icc, variant).toBeUndefined();
        expect(metadata.orientation, variant).toBeUndefined();
        for (const secret of ["CamaraEspia", "Modelo-X", "Ana Secreta", "Exif", "GPS"]) expect(onDisk.includes(secret), `${variant}: ${secret}`).toBe(false);
      }
      // Lo que se descarga es eso mismo.
      const served = await content(ana, casaA, row.id);
      expect(served.bytes.includes("CamaraEspia")).toBe(false);
      expect((await sharp(served.bytes).metadata()).exif).toBeUndefined();
      const thumb = await sharp((await content(ana, casaA, row.id, "thumb")).bytes).metadata();
      expect([thumb.width, thumb.height]).toEqual([267, 400]);

      // Una imagen mayor que 2560 px se reduce por su lado mayor; una menor no se amplía.
      const big = await upload(ana, casaA, fixtures.big, { filename: "grande.jpg" });
      expect(big.json).toMatchObject({ width: 2560, height: 1920 });
      const small = await upload(ana, casaA, fixtures.png, { filename: "pequeña.png" });
      expect(small.json).toMatchObject({ width: 320, height: 200 });
      expect(Number(big.json?.["sizeBytes"])).toBe(statSync(path.join(attachmentsRoot(), (await rowOf(String(big.json?.["id"]))).storageKey)).size);
    });

    it("RF-NUC-70 (bomba de descompresión): una imagen de pocos kB que declara más píxeles que el tope se rechaza con 422 sin descodificarla y sin dejar restos", async () => {
      // 8000 × 8000 = 64 Mpx de un solo color: pesa poco y descomprimida ocuparía cientos de MB.
      const bomb = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: { r: 0, g: 0, b: 0 } }, limitInputPixels: false })
        .png({ compressionLevel: 9 })
        .toBuffer();
      expect(8000 * 8000).toBeGreaterThan(MAX_INPUT_PIXELS);
      expect(bomb.length).toBeLessThan(MAX_UPLOAD_MB * MB);
      const before = await footprint();
      const started = performance.now();
      const reply = await upload(ana, casaA, bomb, { filename: "paisaje.png", type: "image/png" });
      expect(reply.status).toBe(422);
      expect(reply.json).toMatchObject({ code: "UNSUPPORTED_FILE_TYPE", data: { reason: "pixels" } });
      // Se rechaza al leer la cabecera: no se llega a descodificar.
      expect(performance.now() - started).toBeLessThan(2000);
      expect(await footprint()).toBe(before);
      expect(temporary()).toEqual([]);
      // Justo por debajo del tope sí entra (7000 × 7000 = 49 Mpx) y sale reducida.
      const allowed = await sharp({ create: { width: 7000, height: 7000, channels: 3, background: { r: 0, g: 0, b: 0 } }, limitInputPixels: false })
        .png({ compressionLevel: 9 })
        .toBuffer();
      expect((await upload(ana, casaA, allowed, { filename: "enorme.png" })).json).toMatchObject({ width: 2560, height: 2560 });
    }, 60_000);
  });

  // ------------------------------------------------------------------ Nombre y ruta en disco

  describe("nombre del fichero y ruta en disco", () => {
    it("RF-NUC-70 (ruta en disco; nombre saneado): el nombre que dice el cliente nunca forma parte de la ruta, ni sale del directorio de datos, y se devuelve saneado", async () => {
      const sentinel = path.join(dataDir, "..", `fogarr-centinela-${createId()}`);
      const hostile: string[] = [
        "../../../../../../etc/passwd",
        "..\\..\\..\\windows\\system32\\drivers\\etc\\hosts",
        "/etc/cron.d/fogarr",
        "C:\\Windows\\win.ini",
        `../${path.basename(sentinel)}`,
        path.resolve(sentinel),
        "....//....//....//tmp/x.webp",
        "%2e%2e%2f%2e%2e%2fetc%2fpasswd",
        "foto.jpg\u0000.php",
        "foto\u0000",
        "..",
        ".",
        ".htaccess",
        "a/../../b.webp",
        `${"A".repeat(5000)}.jpg`,
        `${"../".repeat(400)}x`,
        "factura\u202efdp.exe",
        "<img src=x onerror=alert(1)>.png",
        "nombre con espacios y ñ.JPG",
        "",
      ];
      const dataBefore = readdirSync(dataDir).sort();
      const outsideBefore = readdirSync(path.dirname(dataDir)).sort();
      const ids: string[] = [];
      const refused: string[] = [];
      for (const filename of hostile) {
        const reply = await upload(ana, casaA, fixtures.jpeg, { filename, type: "image/jpeg" });
        const label = JSON.stringify(filename.slice(0, 60));
        // Un nombre que rompe el `multipart` se rechaza entero; el resto se aceptan con el nombre saneado.
        expect([201, 400], label).toContain(reply.status);
        if (reply.status !== 201) {
          refused.push(filename);
          continue;
        }
        const id = String(reply.json?.["id"]);
        ids.push(id);
        const shown = String(reply.json?.["originalName"]);
        expect(shown, label).not.toMatch(/[\\/\p{Cc}\u202a-\u202e]/u);
        expect(shown, label).not.toBe("..");
        expect(shown.length, label).toBeGreaterThan(0);
        expect(Array.from(shown).length, label).toBeLessThanOrEqual(120);
        const row = await rowOf(id);
        // La ruta la compone el servidor: hogar / año / mes / identificador.
        expect(row.storageKey, label).toMatch(new RegExp(`^${casaA}/\\d{4}/\\d{2}/${id}\\.webp$`));
        expect(existsSync(path.join(attachmentsRoot(), row.storageKey)), label).toBe(true);
        expect(row.originalName, label).toBe(shown);
      }
      // Entraron todos menos los que el propio `multipart` no admite como nombre.
      expect(refused.every((filename) => filename.includes("\u0000") || filename.includes('"') || filename === ""), JSON.stringify(refused)).toBe(true);
      expect(ids.length).toBeGreaterThanOrEqual(hostile.length - 4);
      // Nada fuera de `attachments/<hogar>/<año>/<mes>/<id>[.thumb].webp`…
      for (const file of stored()) expect(file).toMatch(/^[a-z0-9]{20,32}\/\d{4}\/\d{2}\/[a-z0-9]{20,32}(\.thumb)?\.(webp|pdf)$/);
      expect(temporary()).toEqual([]);
      // …ni en la carpeta de datos, ni fuera de ella.
      expect(readdirSync(dataDir).sort()).toEqual([...new Set([...dataBefore, "attachments"])].sort());
      expect(readdirSync(path.dirname(dataDir)).sort()).toEqual(outsideBefore);
      expect(existsSync(sentinel)).toBe(false);
      // El nombre de descarga tampoco puede inyectar cabeceras ni rutas.
      for (const id of ids) {
        const served = await content(ana, casaA, id);
        expect(served.status).toBe(200);
        const disposition = served.headers.get("content-disposition") ?? "";
        expect(disposition).toMatch(/^inline; filename="[\x20-\x7e]*\.webp"; filename\*=UTF-8''[A-Za-z0-9%._~!$&+-]+\.webp$/);
        expect(disposition).not.toMatch(/[\\/]|\.\.[\\/]/);
      }
    });

    it("RF-NUC-70 (ruta en disco): los ficheros quedan bajo FOGARR_DATA_DIR/attachments/{householdId}/…, cada hogar en su carpeta, con el título saneado y el sha256 del fichero recibido", async () => {
      const inA = await uploaded(ana, casaA, fixtures.pdf, { filename: "póliza.pdf", title: "  Póliza \u0000 del\tcoche  " });
      const inB = await uploaded(berta, casaB, fixtures.jpeg);
      const [rowA, rowB] = [await rowOf(inA), await rowOf(inB)];
      expect(rowA.storageKey.startsWith(`${casaA}/`)).toBe(true);
      expect(rowB.storageKey.startsWith(`${casaB}/`)).toBe(true);
      expect(rowA.householdId).toBe(casaA);
      expect(rowA.uploadedByMemberId).toBe(members["ana"]);
      expect(rowA.title).toBe("Póliza del coche");
      expect(rowA.originalName).toBe("póliza.pdf");
      const { createHash } = await import("node:crypto");
      expect(rowA.sha256).toBe(createHash("sha256").update(fixtures.pdf).digest("hex"));
      expect(rowB.sha256).toBe(createHash("sha256").update(fixtures.jpeg).digest("hex"));
      // Los ficheros no los puede leer otro usuario del sistema.
      for (const file of stored().filter((name) => name.includes(inA) || name.includes(inB))) {
        expect(statSync(path.join(attachmentsRoot(), file)).mode & 0o777, file).toBe(0o600);
      }
      expect(stored().filter((name) => name.includes(inB)).length).toBe(2); // la imagen y su miniatura
      expect(statSync(path.join(attachmentsRoot(), casaA)).mode & 0o077).toBe(0);
      // El servidor no sirve la carpeta de datos como estático: no hay más camino que la API.
      for (const guess of [`/attachments/${rowA.storageKey}`, `/data/attachments/${rowA.storageKey}`, `/uploads/${inA}.pdf`, `/api/v1/attachments/${inA}`]) {
        expect((await get(ana, guess)).status, guess).toBe(404);
      }
    });
  });

  // ------------------------------------------------------------------ Tamaño y subidas a medias

  describe("límite de tamaño y subidas interrumpidas", () => {
    const noise = (bytes: number) => Buffer.alloc(bytes, 0x61);

    it("RF-NUC-70 (límite de tamaño): un fichero mayor que FOGARR_MAX_UPLOAD_MB responde 413 PAYLOAD_TOO_LARGE y no deja nada", async () => {
      const before = await footprint();
      // Entre el límite del fichero (1 MB) y el de la petición (1 MB + margen): lo corta el servicio.
      const overFile = Buffer.concat([fixtures.jpeg, noise(MAX_UPLOAD_MB * MB + 10_000 - fixtures.jpeg.length)]);
      const byService = await upload(ana, casaA, overFile);
      expect(byService.status).toBe(413);
      expect(byService.json).toMatchObject({ code: "PAYLOAD_TOO_LARGE", status: 413 });
      // Por encima del límite de la petición: se rechaza por su Content-Length, sin leer el cuerpo.
      const { body, contentType } = multipart([{ name: "file", filename: "enorme.jpg", data: noise(3 * MB) }]);
      let consumed = 0;
      const lazy = new ReadableStream<Uint8Array>({
        pull(controller) {
          consumed += 1;
          controller.enqueue(new Uint8Array(body));
          controller.close();
        },
      });
      const byLength = await request("POST", H(casaA, "/attachments"), {
        cookie: ana.cookie,
        headers: { "content-type": contentType, "content-length": String(body.length) },
        body: lazy,
      });
      expect(byLength.status).toBe(413);
      expect(byLength.json).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect(consumed).toBeLessThanOrEqual(1);
      expect(await footprint()).toBe(before);
      expect(temporary()).toEqual([]);
      // Justo en el límite sí entra.
      const atLimit = Buffer.concat([fixtures.jpeg, noise(MAX_UPLOAD_MB * MB - fixtures.jpeg.length)]);
      expect(atLimit.length).toBe(MAX_UPLOAD_MB * MB);
      expect((await upload(ana, casaA, atLimit)).status).toBe(201);
    });

    it("RF-NUC-70 (límite de tamaño mientras se recibe): un cuerpo sin Content-Length se corta al pasar del límite, sin leer el resto, y no deja nada", async () => {
      const before = await footprint();
      const total = 64 * MB;
      const chunk = new Uint8Array(64 * 1024).fill(0x61);
      const { body: head, contentType } = multipart([{ name: "file", filename: "sin-fin.jpg", data: fixtures.jpeg }]);
      let sent = 0;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent === 0) {
            // Empieza como una subida válida y no termina nunca.
            sent += head.length - 50;
            controller.enqueue(new Uint8Array(head.subarray(0, head.length - 50)));
          } else if (sent < total) {
            sent += chunk.length;
            controller.enqueue(chunk);
          } else {
            controller.close();
          }
        },
      });
      const reply = await request("POST", H(casaA, "/attachments"), { cookie: ana.cookie, headers: { "content-type": contentType }, body: endless });
      expect(reply.status).toBe(413);
      expect(reply.json).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      // De los 64 MB solo se leyó hasta el límite de la petición (1 MB + 1 MB de margen), más lo que ya iba en camino.
      expect(sent).toBeGreaterThan(MAX_UPLOAD_MB * MB);
      expect(sent).toBeLessThan(3 * MB);
      expect(await footprint()).toBe(before);
      expect(temporary()).toEqual([]);
    });

    it("RF-NUC-70 (subida a medias): una subida que se corta a mitad no crea el adjunto ni deja ficheros, tampoco temporales", async () => {
      const before = await footprint();
      const { body, contentType } = multipart([{ name: "file", filename: "cortada.jpg", data: fixtures.big }]);
      for (const cutAt of [10, Math.floor(body.length / 2), body.length - 5]) {
        let step = 0;
        const broken = new ReadableStream<Uint8Array>({
          pull(controller) {
            step += 1;
            if (step === 1) controller.enqueue(new Uint8Array(body.subarray(0, cutAt)));
            else controller.error(new Error("conexión cortada"));
          },
        });
        const reply = await request("POST", H(casaA, "/attachments"), { cookie: ana.cookie, headers: { "content-type": contentType }, body: broken }).catch(() => null);
        if (reply) expect(reply.status, `cortada en ${cutAt}`).toBeGreaterThanOrEqual(400);
        expect(await footprint(), `cortada en ${cutAt}`).toBe(before);
      }
      // Un `multipart` completo pero truncado (sin cierre) tampoco.
      const truncated = await request("POST", H(casaA, "/attachments"), {
        cookie: ana.cookie,
        headers: { "content-type": contentType },
        body: new Uint8Array(body.subarray(0, body.length - 30)),
      });
      expect(truncated.status).toBeGreaterThanOrEqual(400);
      expect(await footprint()).toBe(before);
      expect(temporary()).toEqual([]);
    });

    it("RF-NUC-70 (subida a medias): si la imagen no se puede procesar o falla el guardado, no queda ni el fichero recibido", async () => {
      const before = await footprint();
      // Una imagen con la cabecera correcta y los datos rotos: pasa la detección y falla al descodificar.
      const corrupt = Buffer.concat([fixtures.jpeg.subarray(0, 200), Buffer.alloc(400, 0xff)]);
      const reply = await upload(ana, casaA, corrupt, { filename: "rota.jpg" });
      expect(reply.status).toBe(422);
      expect(reply.json).toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });
      expect(await footprint()).toBe(before);
      expect(temporary()).toEqual([]);
      // Sin el campo `file`, o con `file` como texto, la validación responde 400.
      const noFile = multipart([{ name: "title", data: "sin fichero" }]);
      expect((await request("POST", H(casaA, "/attachments"), { cookie: ana.cookie, headers: { "content-type": noFile.contentType }, body: new Uint8Array(noFile.body) })).status).toBe(400);
      const textFile = multipart([{ name: "file", data: "no soy un fichero" }]);
      expect((await request("POST", H(casaA, "/attachments"), { cookie: ana.cookie, headers: { "content-type": textFile.contentType }, body: new Uint8Array(textFile.body) })).status).toBe(400);
      expect((await sendJson(ana, "POST", H(casaA, "/attachments"), { file: "data:image/png;base64,AAAA" })).status).toBe(400);
      expect(await footprint()).toBe(before);
    });
  });

  // ------------------------------------------------------------------ Límite de subidas e idempotencia

  describe("límite de subidas e idempotencia", () => {
    it("RF-NUC-70 (30 subidas por minuto y usuario): la subida 31 de un usuario en un minuto recibe 429 y no guarda nada; las de otro usuario siguen entrando", async () => {
      const rows = await countRows();
      for (let index = 0; index < 30; index += 1) expect((await upload(carlos, casaA, fixtures.png)).status, `subida ${index + 1}`).toBe(201);
      const before = await footprint();
      for (const data of [fixtures.png, fixtures.pdf, Buffer.from("no es una imagen")]) {
        const blocked = await upload(carlos, casaA, data);
        expect(blocked.status).toBe(429);
        expect(blocked.json).toMatchObject({ code: "RATE_LIMITED", status: 429 });
        expect(Number(((blocked.json?.["data"] ?? {}) as Record<string, unknown>)["retryAfterSeconds"])).toBeGreaterThan(0);
      }
      expect(await footprint()).toBe(before);
      expect(await countRows()).toBe(rows + 30);
      // El límite es por usuario, no por hogar ni por IP.
      expect((await upload(dani, casaA, fixtures.png)).status).toBe(201);
    });

    it("RF-NUC-70 (50 subidas al día por hogar para los invitados): los GUEST comparten el tope del hogar y el resto de miembros no", async () => {
      const otherGuest = await createUser("Hugo");
      await join(casaA, otherGuest, "GUEST");
      for (let index = 0; index < 30; index += 1) expect((await upload(gus, casaA, fixtures.png)).status, `invitado 1, subida ${index + 1}`).toBe(201);
      for (let index = 0; index < 20; index += 1) expect((await upload(otherGuest, casaA, fixtures.png)).status, `invitado 2, subida ${index + 1}`).toBe(201);
      const blocked = await upload(otherGuest, casaA, fixtures.png);
      expect(blocked.status).toBe(429);
      expect(blocked.json).toMatchObject({ code: "RATE_LIMITED" });
      expect((await upload(eva, casaA, fixtures.png)).status).toBe(201);
    }, 60_000);

    it("RF-NUC-70 (Idempotency-Key), RF-NUC-160 (subida de adjuntos): repetir la subida con la misma clave devuelve el mismo adjunto sin guardar otro", async () => {
      const key = `cola-${createId()}`;
      const first = await upload(ana, casaA, fixtures.jpeg, { headers: { "idempotency-key": key } });
      expect(first.status).toBe(201);
      const before = await footprint();
      const again = await upload(ana, casaA, fixtures.jpeg, { headers: { "idempotency-key": key } });
      expect(again.status).toBe(201);
      expect(again.json).toEqual(first.json);
      // La clave es de ESA subida: con otro contenido responde 409 y no devuelve el primer adjunto.
      const otherContent = await upload(ana, casaA, fixtures.pdf, { headers: { "idempotency-key": key } });
      expect(otherContent.status).toBe(409);
      expect(otherContent.text).not.toContain(String(first.json?.["id"]));
      expect(await footprint()).toBe(before);
      // Dos envíos simultáneos con la misma clave: un solo adjunto y un solo fichero.
      const parallelKey = `cola-${createId()}`;
      const rows = await countRows();
      const files = stored().length;
      const both = await Promise.all([1, 2, 3].map(() => upload(ana, casaA, fixtures.jpeg, { headers: { "idempotency-key": parallelKey } })));
      expect(both.map((reply) => reply.status)).toEqual([201, 201, 201]);
      expect(new Set(both.map((reply) => reply.json?.["id"])).size).toBe(1);
      expect(await countRows()).toBe(rows + 1);
      expect(stored().length).toBe(files + 2); // el original y su miniatura
      expect(temporary()).toEqual([]);
      // La clave es del hogar y de quien la usó: otra persona no recibe ese adjunto, y en otro hogar es otra subida.
      const other = await upload(dani, casaA, fixtures.jpeg, { headers: { "idempotency-key": key } });
      expect(other.status).toBe(409);
      expect(other.text).not.toContain(String(first.json?.["id"]));
      const elsewhere = await upload(ana, personalA, fixtures.jpeg, { headers: { "idempotency-key": key } });
      expect(elsewhere.status).toBe(201);
      expect(elsewhere.json?.["id"]).not.toBe(first.json?.["id"]);
      // Una clave que no es texto imprimible corto se rechaza.
      expect((await upload(ana, casaA, fixtures.jpeg, { headers: { "idempotency-key": "x".repeat(129) } })).status).toBe(422);
    });
  });

  // ------------------------------------------------------------------ Descarga

  describe("descarga con control de acceso", () => {
    it("RF-NUC-71, RNF-NUC-01 (descarga de adjuntos): sin sesión responde 401; a quien no es miembro, 404 idéntico al de un hogar o un adjunto que no existen; y un adjunto de otro hogar, 404", async () => {
      const inA = await uploaded(ana, casaA);
      const inB = await uploaded(berta, casaB);
      await link(await contextOf(ana, casaA), inA, memberRef(String(members["ana"])), "photo");
      await link(await contextOf(berta, casaB), inB, memberRef(String(members["berta"])), "photo");
      for (const variant of [undefined, "thumb", "original"]) {
        // Quien puede, lo recibe.
        expect((await content(ana, casaA, inA, variant)).status).toBe(200);
        expect((await content(carlos, casaA, inA, variant)).status).toBe(200);
        expect((await content(berta, casaB, inB, variant)).status).toBe(200);
        // Sin sesión: 401, exista o no.
        for (const [household, id] of [[casaA, inA], [casaA, createId()], [createId(), inA]] as const) {
          const anonymous = await content(null, household, id, variant);
          expect(anonymous.status).toBe(401);
          expect(anonymous.json).toMatchObject({ code: "UNAUTHORIZED" });
        }
        // No es miembro del hogar: 404, y nada distingue «ajeno» de «no existe».
        const missingHousehold = await content(berta, createId(), inA, variant);
        const missingAttachment = await content(ana, casaA, createId(), variant);
        for (const outsider of [berta, fede]) {
          const foreign = await content(outsider, casaA, inA, variant);
          expect(foreign.status).toBe(404);
          expect(foreign.json).toMatchObject({ code: "NOT_FOUND", status: 404 });
          expect(foreign.text).toBe(missingHousehold.text);
          expect(foreign.headers.get("content-type")).toContain("application/json");
          expect(foreign.bytes.includes("RIFF")).toBe(false);
        }
        // Miembro de SU hogar pidiendo, por su ruta, el adjunto de otro hogar: 404.
        for (const [user, household, id] of [[berta, casaB, inA], [ana, casaA, inB], [ana, personalA, inA], [carlos, casaA, inB]] as const) {
          const crossed = await content(user, household, id, variant);
          expect(crossed.status).toBe(404);
          expect(crossed.text).toBe(missingAttachment.text);
        }
      }
      // Tampoco aparece en las listas del otro hogar ni se puede borrar desde él.
      expect((await del(berta, H(casaB, `/attachments/${inA}`))).status).toBe(404);
      expect((await del(berta, H(casaA, `/attachments/${inA}`))).status).toBe(404);
      expect((await rowOf(inA)).deletedAt).toBeNull();
      const listed = await get(berta, H(casaB, `/attachments?refModule=core&refType=member&refId=${members["ana"]}`));
      expect(listed.json).toEqual({ items: [], nextCursor: null });
    });

    it("RF-NUC-71 (cabeceras de la descarga): se sirve con un Content-Type de la lista cerrada, nosniff, Content-Disposition y caché privada, de modo que nada subido se ejecuta como página del origen", async () => {
      const image = await uploaded(ana, casaA, fixtures.jpeg, { filename: "informe.html", type: "text/html" });
      // Un nombre guardado por otra vía (una importación) con comillas y saltos de línea: tampoco inyecta cabeceras.
      await integrationDb().updateTable("core_attachment").set({ originalName: 'informe "final"\r\nSet-Cookie: x=1\r\n\r\n<script>.html' }).where("id", "=", image).execute();
      // Un PDF que además es una página: se guarda tal cual, así que lo que protege son las cabeceras.
      const hybrid = Buffer.concat([fixtures.pdf, Buffer.from("<html><script>alert(document.cookie)</script></html>")]);
      const pdf = await uploaded(ana, casaA, hybrid, { filename: "página.html", type: "text/html" });

      const servedImage = await content(ana, casaA, image);
      expect(servedImage.status).toBe(200);
      expect(servedImage.headers.get("content-type")).toBe("image/webp");
      expect(servedImage.headers.get("x-content-type-options")).toBe("nosniff");
      expect(servedImage.headers.get("content-disposition")).toBe(`inline; filename="informe _final_Set-Cookie_ x=1_script_.webp"; filename*=UTF-8''informe%20_final_Set-Cookie_%20x%3D1_script_.webp`);
      expect(servedImage.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(servedImage.headers.get("set-cookie")).toBeNull();
      expect(Number(servedImage.headers.get("content-length"))).toBe(servedImage.bytes.length);
      expect(servedImage.bytes.equals(readFileSync(path.join(attachmentsRoot(), (await rowOf(image)).storageKey)))).toBe(true);

      const servedThumb = await content(ana, casaA, image, "thumb");
      expect(servedThumb.headers.get("content-type")).toBe("image/webp");
      expect(servedThumb.bytes.length).toBeLessThan(servedImage.bytes.length);
      expect((await sharp(servedThumb.bytes).metadata()).width).toBe(400);

      const servedPdf = await content(ana, casaA, pdf);
      expect(servedPdf.status).toBe(200);
      // El contenido lleva una página dentro, pero se entrega como PDF, para descargar y sin adivinar el tipo.
      expect(servedPdf.bytes.equals(hybrid)).toBe(true);
      expect(servedPdf.headers.get("content-type")).toBe("application/pdf");
      expect(servedPdf.headers.get("x-content-type-options")).toBe("nosniff");
      expect(servedPdf.headers.get("content-disposition")).toMatch(/^attachment; filename="p_gina\.pdf"; filename\*=UTF-8''p%C3%A1gina\.pdf$/);
      // La política de contenido del servidor también va en estas respuestas.
      for (const served of [servedImage, servedThumb, servedPdf]) {
        const csp = served.headers.get("content-security-policy") ?? "";
        expect(csp).toContain("script-src 'self'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(served.headers.get("x-frame-options")).toBe("DENY");
        expect(["image/webp", "application/pdf"]).toContain(served.headers.get("content-type"));
      }
      // Un PDF no tiene miniatura, y una variante inventada no pasa la validación.
      expect((await content(ana, casaA, pdf, "thumb")).status).toBe(404);
      expect((await content(ana, casaA, image, "../../etc/passwd")).status).toBe(400);
      // No hay más rutas hacia el contenido que esa: ni por identificador suelto ni por la clave del disco.
      const row = await rowOf(image);
      for (const guess of [H(casaA, `/attachments/${image}`), H(casaA, `/attachments/${encodeURIComponent(row.storageKey)}/content`), H(casaA, `/attachments/..%2F..%2F${image}/content`)]) {
        expect([404, 405], guess).toContain((await get(ana, guess)).status);
      }
    });

    it("RF-NUC-71 (adjunto sin enlaces): hasta que se enlaza a una entidad, solo lo descargan quien lo subió y los administradores", async () => {
      const id = await uploaded(carlos, casaA);
      expect((await content(carlos, casaA, id)).status).toBe(200);
      expect((await content(ana, casaA, id)).status).toBe(200); // OWNER
      expect((await content(dani, casaA, id)).status).toBe(200); // ADMIN
      const missing = await content(eva, casaA, createId());
      for (const other of [eva, gus]) {
        const hidden = await content(other, casaA, id);
        expect(hidden.status).toBe(404);
        expect(hidden.text).toBe(missing.text);
        expect((await content(other, casaA, id, "thumb")).status).toBe(404);
      }
      // Enlazado a una entidad del núcleo, lo ve cualquier miembro del hogar (y nadie de fuera).
      await link(await contextOf(carlos, casaA), id, memberRef(String(members["carlos"])), "photo");
      for (const member of [eva, gus, ana]) expect((await content(member, casaA, id)).status).toBe(200);
      expect((await content(berta, casaA, id)).status).toBe(404);
    });

    it("RF-NUC-71 (módulo activo y acceso del miembro): un adjunto enlazado a una entidad de un módulo exige el módulo activo y que el miembro tenga acceso a él", async () => {
      const pet = await createPet(casaA, "Lúa");
      const id = await uploaded(carlos, casaA);
      await link(await contextOf(carlos, casaA), id, pet, "photo");
      const listUrl = H(casaA, `/attachments?refModule=pets&refType=pet&refId=${pet.entityId}`);
      for (const member of [ana, carlos, eva]) expect((await content(member, casaA, id)).status).toBe(200);
      expect((((await get(eva, listUrl)).json?.["items"] ?? []) as unknown[]).length).toBe(1);

      // Eva pierde el acceso a Mascotas: para ella el adjunto no existe; para los demás, sí.
      await integrationDb().insertInto("core_member_module_access").values({ householdId: casaA, memberId: String(members["eva"]), moduleId: "pets", access: "NONE" }).execute();
      const missing = await content(eva, casaA, createId());
      const hidden = await content(eva, casaA, id);
      expect(hidden.status).toBe(404);
      expect(hidden.text).toBe(missing.text);
      expect((await content(eva, casaA, id, "thumb")).status).toBe(404);
      expect((await get(eva, listUrl)).status).toBe(404);
      expect((await content(carlos, casaA, id)).status).toBe(200);
      // Solo lectura sí basta para verlo.
      await integrationDb().updateTable("core_member_module_access").set({ access: "READ" }).where("memberId", "=", String(members["eva"])).execute();
      expect((await content(eva, casaA, id)).status).toBe(200);
      await integrationDb().deleteFrom("core_member_module_access").where("memberId", "=", String(members["eva"])).execute();

      // Módulo desactivado en el hogar: nadie lo descarga ni lo lista, tampoco quien lo subió ni el propietario.
      expect((await sendJson(ana, "PUT", H(casaA, "/modules/pets"), { enabled: false })).status).toBe(200);
      for (const member of [ana, carlos, eva]) expect((await content(member, casaA, id)).status).toBe(404);
      expect((await get(ana, listUrl)).status).toBe(404);
      // El fichero no se ha tocado: al reactivar el módulo vuelve.
      expect((await sendJson(ana, "PUT", H(casaA, "/modules/pets"), { enabled: true })).status).toBe(200);
      expect((await content(eva, casaA, id)).status).toBe(200);

      // Enlazado ADEMÁS a una entidad del núcleo, basta el acceso a una de las dos.
      await link(await contextOf(carlos, casaA), id, memberRef(String(members["carlos"])), "photo");
      await integrationDb().insertInto("core_member_module_access").values({ householdId: casaA, memberId: String(members["eva"]), moduleId: "pets", access: "NONE" }).execute();
      expect((await content(eva, casaA, id)).status).toBe(200);
      await integrationDb().deleteFrom("core_member_module_access").where("memberId", "=", String(members["eva"])).execute();
    });

    it("RF-NUC-70 (permiso de subida): suben todos los roles, también LIMITED y GUEST; sin sesión, 401; quien no es miembro, 404", async () => {
      for (const member of [ana, dani, carlos, eva, gus]) expect((await upload(member, casaA, fixtures.png)).status, member.name).toBe(201);
      const before = await footprint();
      expect((await upload(null, casaA, fixtures.png)).status).toBe(401);
      for (const outsider of [berta, fede]) {
        const reply = await upload(outsider, casaA, fixtures.png);
        expect(reply.status).toBe(404);
        expect(reply.text).toBe((await upload(outsider, createId(), fixtures.png)).text);
      }
      expect(await footprint()).toBe(before);
    });
  });

  // ------------------------------------------------------------------ Enlaces

  describe("enlaces a entidades", () => {
    it("RF-NUC-72: `link` falla con 422 si la entidad no declara attachable o no pertenece al hogar, y con 404 si el adjunto es de otro hogar; nada queda enlazado", async () => {
      const ctxA = await contextOf(ana, casaA);
      const ctxB = await contextOf(berta, casaB);
      const inA = await uploaded(ana, casaA);
      const inB = await uploaded(berta, casaB);
      const petA = await createPet(casaA, "Lúa");
      const petB = await createPet(casaB, "Trasno");

      const invalid: Array<[string, EntityRef]> = [
        ["una lista (attachable: false)", { moduleId: "lists", entityType: "list", entityId: createId() }],
        ["una categoría de gastos (attachable: false)", { moduleId: "expenses", entityType: "category", entityId: createId() }],
        ["un tipo que el módulo no declara", { moduleId: "pets", entityType: "collar", entityId: petA.entityId }],
        ["un tipo del núcleo que no admite adjuntos", { moduleId: "core", entityType: "invite", entityId: createId() }],
        ["un módulo inventado", { moduleId: "robots" as never, entityType: "robot", entityId: createId() }],
        ["una mascota de OTRO hogar", petB],
        ["una mascota que no existe", { ...petA, entityId: createId() }],
        ["un miembro de OTRO hogar", memberRef(String(members["berta"]))],
        ["OTRO hogar", { moduleId: "core", entityType: "household", entityId: casaB }],
        ["un usuario que no es de este hogar", { moduleId: "core", entityType: "user", entityId: berta.id }],
        ["una entidad de un módulo inactivo en el hogar", { moduleId: "vehicles", entityType: "vehicle", entityId: createId() }],
      ];
      await integrationDb().updateTable("core_household_module").set({ enabled: false }).where("householdId", "=", casaA).where("moduleId", "=", "vehicles").execute();
      const fresh = await contextOf(ana, casaA);
      for (const [label, ref] of invalid) {
        await expect(link(fresh, inA, ref, "photo"), label).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
      }
      await expect(link(ctxA, inA, petA, "selfie"), "papel inventado").rejects.toMatchObject({ status: 422 });
      expect(await linksOf(inA)).toEqual([]);

      // Un adjunto de un hogar NO se enlaza a una entidad de otro, se llame desde donde se llame.
      await expect(link(ctxA, inB, petA, "photo")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
      await expect(link(ctxB, inA, petB, "photo")).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
      await expect(link(ctxB, inB, petA, "photo")).rejects.toMatchObject({ status: 422 });
      await expect(link(ctxA, createId(), petA, "photo")).rejects.toMatchObject({ status: 404 });
      expect(await linksOf(inA)).toEqual([]);
      expect(await linksOf(inB)).toEqual([]);
      // Ni siquiera escribiendo la fila a mano: la clave foránea compuesta lo impide.
      await expect(
        integrationDb().insertInto("core_attachment_link").values({ id: createId(), householdId: casaB, attachmentId: inA, refModule: "pets", refType: "pet", refId: petB.entityId, role: "photo" }).execute(),
      ).rejects.toThrow(/foreign key/i);

      // Quien no puede ver un adjunto sin enlaces tampoco puede enlazarlo.
      const ofCarlos = await uploaded(carlos, casaA);
      await expect(link(await contextOf(eva, casaA), ofCarlos, petA, "photo")).rejects.toMatchObject({ status: 404 });
      expect(await linksOf(ofCarlos)).toEqual([]);
    });

    it("RF-NUC-72: un mismo adjunto se enlaza a dos entidades; borrar un enlace no borra el fichero mientras queden otros, y cada entidad lista los suyos", async () => {
      const ctx = await contextOf(ana, casaA);
      const pet = await createPet(casaA, "Lúa");
      const member = await freshRef(casaA);
      const invoice = await uploaded(ana, casaA, fixtures.pdf, { filename: "factura-taller.pdf", title: "Factura del taller" });
      const photo = await uploaded(ana, casaA, fixtures.jpeg, { filename: "lua.jpg" });

      await link(ctx, invoice, pet, "invoice");
      await link(ctx, invoice, member, "document");
      await link(ctx, photo, pet); // papel por defecto: `photo`
      await link(ctx, photo, pet); // repetirlo no duplica
      expect(await linksOf(invoice)).toEqual([
        { refModule: "core", refType: "member", refId: member.entityId, role: "document", householdId: casaA },
        { refModule: "pets", refType: "pet", refId: pet.entityId, role: "invoice", householdId: casaA },
      ]);
      expect((await linksOf(photo)).length).toBe(1);

      expect((await listFor(ctx, pet)).map((item) => item.id)).toEqual([invoice, photo]);
      expect((await listFor(ctx, pet, "invoice")).map((item) => item.id)).toEqual([invoice]);
      expect((await listFor(ctx, member)).map((item) => item.id)).toEqual([invoice]);
      const many = await listForMany(ctx, [pet, member, await freshRef(casaA)]);
      expect([...many.values()].map((items) => items.map((item) => item.id))).toEqual([[invoice, photo], [invoice], []]);
      // Por la API, igual: nunca ruta ni clave de disco.
      const listed = await get(carlos, H(casaA, `/attachments?refModule=pets&refType=pet&refId=${pet.entityId}`));
      expect(listed.status).toBe(200);
      const items = listed.json?.["items"] as Array<Record<string, unknown>>;
      expect(items.map((item) => item["id"])).toEqual([invoice, photo]);
      expect(Object.keys(items[0] as object).sort()).toEqual(["createdAt", "hasThumb", "height", "id", "mimeType", "originalName", "sizeBytes", "title", "uploadedByMemberId", "width"]);
      expect(items[0]).toMatchObject({ title: "Factura del taller", originalName: "factura-taller.pdf", mimeType: "application/pdf" });
      expect(listed.text).not.toMatch(/storageKey|sha256|\/attachments\/|\.webp|householdId/);
      expect((((await get(carlos, H(casaA, `/attachments?refModule=pets&refType=pet&refId=${pet.entityId}&role=photo`))).json?.["items"] ?? []) as unknown[]).length).toBe(1);
      expect((await get(carlos, H(casaA, "/attachments?refModule=pets&refType=pet"))).status).toBe(400);
      expect((await get(carlos, H(casaA, `/attachments?refModule=robots&refType=pet&refId=${pet.entityId}`))).status).toBe(400);

      // Se quita el enlace con la mascota: el fichero sigue, enlazado al miembro.
      const file = path.join(attachmentsRoot(), (await rowOf(invoice)).storageKey);
      await unlink(ctx, invoice, pet);
      expect((await linksOf(invoice)).map((row) => row.refModule)).toEqual(["core"]);
      expect(existsSync(file)).toBe(true);
      expect((await rowOf(invoice)).deletedAt).toBeNull();
      expect((await content(carlos, casaA, invoice)).status).toBe(200);
      expect((await listFor(ctx, pet)).map((item) => item.id)).toEqual([photo]);
      // Desenlazar desde otro hogar no toca nada.
      await unlink(await contextOf(berta, casaB), invoice, member);
      expect((await linksOf(invoice)).length).toBe(1);
      // Tras el último enlace, el adjunto queda huérfano (lo recogerá la purga), pero no se borra al desenlazar.
      await unlink(ctx, invoice, member);
      expect(await linksOf(invoice)).toEqual([]);
      expect(existsSync(file)).toBe(true);
    });
  });

  // ------------------------------------------------------------------ Copia entre hogares

  describe("copia a otro hogar del mismo actor", () => {
    it("RF-NUC-78: crea en el destino un adjunto nuevo con copia del fichero y de la miniatura, sin enlaces y sin tocar el de origen; exige el mismo actor y que el adjunto sea del hogar de origen", async () => {
      const source = await contextOf(ana, personalA);
      const target = await contextOf(ana, casaA);
      const original = await uploaded(ana, personalA, fixtures.jpeg, { filename: "ticket.jpg", title: "Ticket" });
      await link(source, original, { moduleId: "core", entityType: "household", entityId: personalA }, "receipt");
      const before = await rowOf(original);

      const copy = await copyToHousehold(source, target, original);
      const row = await rowOf(copy.id);
      expect(copy.id).not.toBe(original);
      expect(row).toMatchObject({
        householdId: casaA,
        uploadedByMemberId: members["ana"],
        sha256: before.sha256,
        sizeBytes: before.sizeBytes,
        mimeType: "image/webp",
        originalName: "ticket.jpg",
        title: "Ticket",
        deletedAt: null,
      });
      expect(row.storageKey).toMatch(new RegExp(`^${casaA}/\\d{4}/\\d{2}/${copy.id}\\.webp$`));
      expect(await linksOf(copy.id)).toEqual([]);
      for (const suffix of [".webp", ".thumb.webp"]) {
        const from = path.join(attachmentsRoot(), before.storageKey.replace(/\.webp$/, suffix));
        const to = path.join(attachmentsRoot(), row.storageKey.replace(/\.webp$/, suffix));
        expect(readFileSync(to).equals(readFileSync(from)), suffix).toBe(true);
      }
      // El de origen no se toca, y cada hogar sirve el suyo.
      expect(await rowOf(original)).toEqual(before);
      expect((await linksOf(original)).length).toBe(1);
      expect((await content(ana, casaA, copy.id)).status).toBe(200);
      expect((await content(ana, personalA, copy.id)).status).toBe(404);
      expect((await content(ana, casaA, original)).status).toBe(404);
      // Con `rename` no llega nada de lo que la persona escribió: ni el nombre del fichero ni el título.
      const neutral = await copyToHousehold(source, target, original, { rename: "ticket" });
      expect(neutral).toMatchObject({ originalName: "ticket.webp", title: null });
      expect((await content(ana, casaA, neutral.id)).headers.get("content-disposition")).toContain('filename="ticket.webp"');
      expect((await del(ana, H(casaA, `/attachments/${neutral.id}`))).status).toBe(200);
      // Borrar la copia no afecta al original.
      expect((await del(ana, H(casaA, `/attachments/${copy.id}`))).status).toBe(200);
      expect((await content(ana, personalA, original)).status).toBe(200);

      // Otro actor en el destino: prohibido, aunque sea miembro de ese hogar.
      const rows = await countRows();
      await expect(copyToHousehold(source, await contextOf(dani, casaA), original)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
      await expect(copyToHousehold(await contextOf(berta, casaB), target, original)).rejects.toMatchObject({ status: 403 });
      // El adjunto no es del hogar de origen.
      await expect(copyToHousehold(target, source, original)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
      await expect(copyToHousehold(source, target, createId())).rejects.toMatchObject({ status: 404 });
      expect(await countRows()).toBe(rows);
    });
  });

  // ------------------------------------------------------------------ Avatar

  describe("avatar con imagen del perfil", () => {
    const me = async (user: User) => (await get(user, "/api/v1/me")).json as Record<string, unknown>;
    const patchMe = (user: User, body: unknown) => sendJson(user, "PATCH", "/api/v1/me", body);

    it("RF-NUC-12 (avatar con imagen): la imagen es un adjunto del hogar personal; cambiarla o quitarla borra la anterior, y solo la ve su dueño", async () => {
      const first = await uploaded(ana, personalA, fixtures.jpeg, { filename: "yo.jpg" });
      const set = await patchMe(ana, { imageAttachmentId: first });
      expect(set.status).toBe(200);
      expect(set.json).toMatchObject({ image: null, imageAttachment: { householdId: personalA, attachmentId: first } });
      expect(await me(ana)).toMatchObject({ imageAttachment: { householdId: personalA, attachmentId: first } });
      expect(await linksOf(first)).toEqual([{ refModule: "core", refType: "user", refId: ana.id, role: "avatar", householdId: personalA }]);
      expect((await content(ana, personalA, first, "thumb")).status).toBe(200);
      // Nadie más entra en el hogar personal de Ana.
      for (const other of [dani, berta]) expect((await content(other, personalA, first)).status).toBe(404);

      // Otra imagen: la anterior deja de descargarse.
      const second = await uploaded(ana, personalA, fixtures.png, { filename: "yo-2.png" });
      expect((await patchMe(ana, { imageAttachmentId: second })).json).toMatchObject({ imageAttachment: { attachmentId: second } });
      expect((await content(ana, personalA, first)).status).toBe(404);
      expect((await rowOf(first)).deletedAt).not.toBeNull();
      expect((await content(ana, personalA, second)).status).toBe(200);

      // Un emoji sustituye a la imagen, que se borra.
      expect((await patchMe(ana, { image: "🦊" })).json).toMatchObject({ image: "🦊", imageAttachment: null });
      expect((await content(ana, personalA, second)).status).toBe(404);
      // Quitar la imagen cuando el avatar es un emoji no toca el emoji.
      expect((await patchMe(ana, { imageAttachmentId: null })).json).toMatchObject({ image: "🦊", imageAttachment: null });

      // Con imagen otra vez, `imageAttachmentId: null` la quita y la borra.
      const third = await uploaded(ana, personalA, fixtures.webp);
      expect((await patchMe(ana, { imageAttachmentId: third })).json).toMatchObject({ image: null, imageAttachment: { attachmentId: third } });
      expect((await patchMe(ana, { imageAttachmentId: null })).json).toMatchObject({ image: null, imageAttachment: null });
      expect((await content(ana, personalA, third)).status).toBe(404);
      expect((await integrationDb().selectFrom("core_user").select("image").where("id", "=", ana.id).executeTakeFirstOrThrow()).image).toBeNull();
    });

    it("RF-NUC-12 (avatar con imagen): solo vale una imagen propia del hogar personal; lo demás se rechaza sin cambiar el perfil", async () => {
      const current = await uploaded(ana, personalA, fixtures.jpeg);
      expect((await patchMe(ana, { imageAttachmentId: current })).status).toBe(200);
      const before = await me(ana);
      const inShared = await uploaded(ana, casaA, fixtures.jpeg);
      const ofBerta = await uploaded(berta, casaB, fixtures.jpeg);
      const pdf = await uploaded(ana, personalA, fixtures.pdf);
      const rejected: Array<[string, unknown, number]> = [
        ["un adjunto de un hogar compartido", { imageAttachmentId: inShared }, 404],
        ["un adjunto de otra persona", { imageAttachmentId: ofBerta }, 404],
        ["un adjunto que no existe", { imageAttachmentId: createId() }, 404],
        ["un PDF", { imageAttachmentId: pdf }, 422],
        ["una ruta", { imageAttachmentId: "../../etc/passwd" }, 404],
        ["un emoji y una imagen a la vez", { image: "🦊", imageAttachmentId: current }, 400],
        ["un identificador en `image`", { image: current }, 400],
        ["una URL en `image`", { image: `/api/v1/households/${personalA}/attachments/${current}/content` }, 400],
        ["un valor que no es texto", { imageAttachmentId: 7 }, 400],
      ];
      for (const [label, body, status] of rejected) {
        expect((await patchMe(ana, { name: "No debe guardarse", ...(body as object) })).status, label).toBe(status);
      }
      expect(await me(ana)).toEqual(before);
      expect((await content(ana, personalA, current)).status).toBe(200);
      // Berta, con su propio hogar personal, no puede apuntar su avatar al adjunto de Ana.
      await createPersonalHousehold(berta);
      expect((await patchMe(berta, { imageAttachmentId: current })).status).toBe(404);
      // Y quien no tiene hogar personal no tiene dónde guardar una imagen.
      expect((await patchMe(fede, { imageAttachmentId: current })).status).toBe(422);
      expect((await me(berta))["imageAttachment"]).toBeNull();
      // Un identificador escrito a mano en la columna que no es un adjunto propio vivo se muestra como «sin avatar».
      await integrationDb().updateTable("core_user").set({ image: ofBerta }).where("id", "=", carlos.id).execute();
      expect(await me(carlos)).toMatchObject({ image: null, imageAttachment: null });
      await integrationDb().updateTable("core_user").set({ image: null }).where("id", "=", carlos.id).execute();
      expect((await patchMe(ana, { imageAttachmentId: null })).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ CSRF

  describe("protección CSRF", () => {
    it("RNF-NUC-02 (origen de las mutaciones): la subida y el borrado con la cookie de sesión desde otro origen responden 403 y no guardan ni borran nada", async () => {
      const victim = await uploaded(ana, casaA);
      const before = await footprint();
      const { body, contentType } = multipart([{ name: "file", filename: "csrf.jpg", type: "image/jpeg", data: fixtures.jpeg }]);
      const post = (headers: Record<string, string>, origin: string | null, data: BodyInit = new Uint8Array(body)) =>
        request("POST", H(casaA, "/attachments"), { cookie: ana.cookie, headers, body: data, origin });
      const attempts: Array<[string, Reply]> = [
        // Un <form enctype="multipart/form-data"> de otra web: el navegador manda la cookie y SU origen.
        ["formulario multipart de otra web", await post({ "content-type": contentType }, "https://atacante.example")],
        ["origen parecido", await post({ "content-type": contentType }, `${ORIGIN}.atacante.example`)],
        ["origen http del mismo anfitrión", await post({ "content-type": contentType }, ORIGIN.replace("https://", "http://"))],
        ["origen `null` (iframe aislado)", await post({ "content-type": contentType }, "null")],
        ["sin Origin ni Sec-Fetch-Site", await post({ "content-type": contentType }, null)],
        ["sin Origin y cross-site", await post({ "content-type": contentType, "sec-fetch-site": "cross-site" }, null)],
        ["sin Origin y same-site", await post({ "content-type": contentType, "sec-fetch-site": "same-site" }, null)],
        // Aun con el origen propio, un formulario simple (text/plain, urlencoded) no es un cuerpo admitido.
        ["text/plain", await post({ "content-type": "text/plain" }, ORIGIN, "file=x")],
        ["urlencoded", await post({ "content-type": "application/x-www-form-urlencoded" }, ORIGIN, "file=x")],
        ["borrado desde otra web", await request("DELETE", H(casaA, `/attachments/${victim}`), { cookie: ana.cookie, origin: "https://atacante.example" })],
        ["borrado sin origen", await request("DELETE", H(casaA, `/attachments/${victim}`), { cookie: ana.cookie, origin: null })],
      ];
      // Con un `Origin` ajeno, el error dice la dirección correcta; en los demás casos, no.
      const foreign = new Set(["formulario multipart de otra web", "origen parecido", "origen http del mismo anfitrión", "origen `null` (iframe aislado)", "borrado desde otra web"]);
      for (const [label, reply] of attempts) {
        expect(reply.status, label).toBe(403);
        expect(reply.json, label).toMatchObject({ code: foreign.has(label) ? "WRONG_ADDRESS" : "FORBIDDEN" });
      }
      expect(await footprint()).toBe(before);
      expect((await rowOf(victim)).deletedAt).toBeNull();
      // Con el origen propio, o sin `Origin` pero con `Sec-Fetch-Site: same-origin`, sí entra.
      expect((await post({ "content-type": contentType }, ORIGIN)).status).toBe(201);
      expect((await post({ "content-type": contentType, "sec-fetch-site": "same-origin" }, null)).status).toBe(201);
      // Una lectura (GET) desde otra web no lleva cabeceras que comprobar, pero su respuesta no la puede leer
      // esa web (no hay CORS) y no cambia nada.
      const read = await request("GET", H(casaA, `/attachments/${victim}/content`), { cookie: ana.cookie, origin: "https://atacante.example" });
      expect(read.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  // ------------------------------------------------------------------ Hogar archivado

  describe("hogar archivado", () => {
    it("RF-NUC-25 (adjuntos en ARCHIVED): no admite subir, borrar ni enlazar (409 HOUSEHOLD_NOT_WRITABLE) y sigue sirviendo y listando lo que tenía", async () => {
      const household = await createHousehold(ana, "Casa cerrada");
      const guestId = await join(household, eva, "LIMITED");
      const ctx = await contextOf(ana, household);
      const ref = memberRef(guestId);
      const kept = await uploaded(ana, household, fixtures.jpeg);
      const loose = await uploaded(ana, household, fixtures.pdf);
      await link(ctx, kept, ref, "photo");
      expect((await sendJson(ana, "POST", H(household, "/status"), { status: "ARCHIVED" })).status).toBe(200);

      const before = await footprint();
      for (const member of [ana, eva]) {
        const reply = await upload(member, household, fixtures.jpeg);
        expect(reply.status, member.name).toBe(409);
        expect(reply.json, member.name).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE", status: 409 });
      }
      const removal = await del(ana, H(household, `/attachments/${kept}`));
      expect(removal.status).toBe(409);
      expect(removal.json).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE" });
      const archived = await contextOf(ana, household);
      await expect(link(archived, loose, ref, "document")).rejects.toMatchObject({ status: 409, code: "HOUSEHOLD_NOT_WRITABLE" });
      await expect(unlink(archived, kept, ref)).rejects.toMatchObject({ status: 409 });
      await expect(copyToHousehold(await contextOf(ana, casaA), archived, await uploaded(ana, casaA))).rejects.toMatchObject({ status: 409 });
      expect((await rowOf(kept)).deletedAt).toBeNull();
      expect((await linksOf(kept)).length).toBe(1);
      expect((await rowsOf(household)).length).toBe(2);
      expect(tree(attachmentsRoot()).filter((file) => file.startsWith(household))).toEqual(JSON.parse(before).files.filter((file: string) => file.startsWith(household)));

      // Las lecturas siguen: descargar, la miniatura y la lista.
      for (const member of [ana, eva]) {
        expect((await content(member, household, kept)).status).toBe(200);
        expect((await content(member, household, kept, "thumb")).status).toBe(200);
        expect((((await get(member, H(household, `/attachments?refModule=core&refType=member&refId=${guestId}`))).json?.["items"] ?? []) as unknown[]).length).toBe(1);
      }
      expect((await content(ana, household, loose)).status).toBe(200);
      // Y se puede copiar DESDE un hogar archivado a uno activo (leer no escribe en él).
      expect((await copyToHousehold(archived, await contextOf(ana, casaA), kept)).id).not.toBe(kept);
      // Al reabrirlo vuelven las escrituras.
      expect((await sendJson(ana, "POST", H(household, "/status"), { status: "ACTIVE" })).status).toBe(200);
      expect((await upload(ana, household, fixtures.jpeg)).status).toBe(201);
      expect((await del(ana, H(household, `/attachments/${kept}`))).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Borrado y purga

  describe("borrado y purga", () => {
    it("RF-NUC-74 (borrado lógico): borra quien lo subió o un ADMIN; desde ese momento no se descarga ni se lista, y el fichero sigue en disco hasta la purga", async () => {
      const ctx = await contextOf(carlos, casaA);
      const ref = await freshRef(casaA);
      const own = await uploaded(carlos, casaA, fixtures.jpeg);
      const byAdmin = await uploaded(carlos, casaA, fixtures.pdf);
      const hidden = await uploaded(carlos, casaA, fixtures.png);
      await link(ctx, own, ref, "photo");
      await link(ctx, byAdmin, ref, "document");

      // Otro miembro que SÍ lo ve no puede borrarlo (403); uno que ni lo ve recibe 404.
      const missing = await del(eva, H(casaA, `/attachments/${createId()}`));
      for (const other of [eva, gus]) {
        const denied = await del(other, H(casaA, `/attachments/${own}`));
        expect(denied.status).toBe(403);
        expect(denied.json).toMatchObject({ code: "FORBIDDEN" });
        const unseen = await del(other, H(casaA, `/attachments/${hidden}`));
        expect(unseen.status).toBe(404);
        expect(unseen.text).toBe(missing.text);
      }
      expect((await del(carlos, H(casaA, `/attachments/..%2F${own}`))).status).toBe(404);
      for (const id of [own, byAdmin, hidden]) expect((await rowOf(id)).deletedAt).toBeNull();

      // Lo borra quien lo subió…
      const removed = await del(carlos, H(casaA, `/attachments/${own}`));
      expect(removed.status).toBe(200);
      expect(removed.json).toEqual({ id: own, removed: true });
      // …y un ADMIN borra el de otro.
      expect((await del(dani, H(casaA, `/attachments/${byAdmin}`))).status).toBe(200);
      const rows = [await rowOf(own), await rowOf(byAdmin)];
      for (const row of rows) {
        expect(row.deletedAt).toBeInstanceOf(Date);
        // Deja de servirse de inmediato, para todos, también para quien lo subió y para los administradores.
        for (const member of [carlos, ana, dani]) {
          expect((await content(member, casaA, row.id)).status).toBe(404);
          expect((await content(member, casaA, row.id, "thumb")).status).toBe(404);
        }
        // El fichero sigue en disco: lo elimina la purga a los 30 días.
        expect(existsSync(path.join(attachmentsRoot(), row.storageKey))).toBe(true);
        // Borrarlo otra vez: ya no existe.
        expect((await del(carlos, H(casaA, `/attachments/${row.id}`))).status).toBe(404);
      }
      expect((await get(carlos, H(casaA, `/attachments?refModule=core&refType=member&refId=${ref.entityId}`))).json).toEqual({ items: [], nextCursor: null });
      expect(await listFor(ctx, ref)).toEqual([]);
      await expect(link(ctx, own, memberRef(String(members["ana"])), "photo")).rejects.toMatchObject({ status: 404 });
    });

    it("RF-NUC-74 (purga): elimina del disco y de la base de datos los borrados hace más de 30 días y los que llevan más de 24 h sin enlaces, y nada más", async () => {
      // Parte de cero: lo que dejaron las pruebas anteriores no cuenta aquí.
      await integrationDb().deleteFrom("core_attachment").execute();
      rmSync(attachmentsRoot(), { recursive: true, force: true });
      const now = new Date();
      const ctx = await contextOf(ana, casaA);
      const ref = memberRef(String(members["ana"]));
      const linked = await uploaded(ana, casaA, fixtures.jpeg);
      const linkedPdf = await uploaded(ana, casaA, fixtures.pdf);
      const orphan = await uploaded(ana, casaA, fixtures.jpeg);
      const orphanInB = await uploaded(berta, casaB, fixtures.pdf);
      const deleted = await uploaded(ana, casaA, fixtures.jpeg);
      await link(ctx, linked, ref, "photo");
      await link(ctx, linkedPdf, ref, "document");
      await link(ctx, deleted, ref, "photo");
      expect((await del(ana, H(casaA, `/attachments/${deleted}`))).status).toBe(200);
      const fileOf = async (id: string) => path.join(attachmentsRoot(), (await rowOf(id)).storageKey);
      const files = { linked: await fileOf(linked), linkedPdf: await fileOf(linkedPdf), orphan: await fileOf(orphan), orphanInB: await fileOf(orphanInB), deleted: await fileOf(deleted) };
      const thumb = (file: string) => file.replace(/\.webp$/, ".thumb.webp");
      expect(stored().length).toBe(8); // tres imágenes con miniatura y dos PDF

      // Recién subidos: no se purga nada.
      expect(await purgeAttachments(new Date(now.getTime() + 23 * 60 * 60_000))).toEqual({ deleted: 0, orphans: 0 });
      expect(stored().length).toBe(8);

      // Pasadas 24 h: caen los huérfanos de TODOS los hogares, con su miniatura. Lo enlazado y lo borrado hace poco, no.
      expect(await purgeAttachments(new Date(now.getTime() + DAY + 60_000))).toEqual({ deleted: 0, orphans: 2 });
      for (const gone of [files.orphan, thumb(files.orphan), files.orphanInB]) expect(existsSync(gone), gone).toBe(false);
      for (const kept of [files.linked, thumb(files.linked), files.linkedPdf, files.deleted, thumb(files.deleted)]) expect(existsSync(kept), kept).toBe(true);
      expect((await integrationDb().selectFrom("core_attachment").select("id").orderBy("id").execute()).map((row) => row.id)).toEqual([linked, linkedPdf, deleted].sort());

      // A los 29 días del borrado sigue ahí; pasados 30, desaparece del disco y de la base de datos con sus enlaces.
      expect(await purgeAttachments(new Date(now.getTime() + 29 * DAY))).toEqual({ deleted: 0, orphans: 0 });
      expect(existsSync(files.deleted)).toBe(true);
      expect(await purgeAttachments(new Date(now.getTime() + 30 * DAY + 5 * 60_000))).toEqual({ deleted: 1, orphans: 0 });
      expect(existsSync(files.deleted)).toBe(false);
      expect(existsSync(thumb(files.deleted))).toBe(false);
      expect(await linksOf(deleted)).toEqual([]);
      // Lo enlazado no se toca nunca, por viejo que sea, y se sigue sirviendo.
      expect(await purgeAttachments(new Date(now.getTime() + 400 * DAY))).toEqual({ deleted: 0, orphans: 0 });
      expect(stored().sort()).toEqual([files.linked, thumb(files.linked), files.linkedPdf].map((file) => path.relative(attachmentsRoot(), file)).sort());
      expect((await content(ana, casaA, linked)).status).toBe(200);
      expect((await content(ana, casaA, linkedPdf)).status).toBe(200);
      // Repetirla no hace nada, y un fichero que ya no está no la rompe.
      rmSync(files.linkedPdf);
      await unlink(ctx, linkedPdf, ref);
      expect(await purgeAttachments(new Date(now.getTime() + 400 * DAY))).toEqual({ deleted: 0, orphans: 1 });
      expect(await purgeAttachments(new Date(now.getTime() + 400 * DAY))).toEqual({ deleted: 0, orphans: 0 });
    });
  });
});
