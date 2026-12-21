import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { documentExpiryDedupeKey, type EntityRef, type MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { archiveDocumentsFor, removeDocumentsFor, restoreDocumentsFor } from "@/core/documents";
import { configureExports, ExportStorage, runExports } from "@/core/export";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type HouseholdContext } from "@/core/kernel";
import { scanReminders } from "@/core/reminders";
import { registerDocumentSubject, withDocumentableTestModule } from "@/core/testing/documentable";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { readZip } from "@/core/testing/zip";
import { registry as installed } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Archivador de documentos (RF-NUC-75, RF-NUC-76, RF-NUC-167; descarga RF-NUC-71; exportación
// RF-NUC-134) de extremo a extremo por la API HTTP, contra PostgreSQL REAL y un disco real. Ningún
// módulo declara aún tipos de documento ni `readPermission`: Vehículos se envuelve con
// `withDocumentableTestModule` (`vehicles.registration`; `vehicles.insurance`, que exige
// `vehicles.settings.manage`, de `ADMIN`; `serviceRecord` solo se ve desde `MEMBER`).

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");

interface Reply {
  status: number;
  json: Record<string, unknown>;
  text: string;
  bytes: Buffer;
}
interface User {
  id: string;
  name: string;
  cookie: string;
}
type Json = Record<string, unknown>;

const registry = defineRegistry(withDocumentableTestModule(installed.manifests));

describe.skipIf(!integrationDatabaseAvailable())("archivador de documentos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let dataDir = "";
  let ip = 0;
  let passwordHash = "";

  // Casa A: Ana OWNER, Dani ADMIN, Carlos MEMBER, Eva LIMITED. Casa B: Berta OWNER.
  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;
  let berta: User;
  let casaA = "";
  let casaB = "";
  const members: Record<string, string> = {};

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  async function request(method: string, url: string, user: User | null, init: { body?: BodyInit; contentType?: string } = {}): Promise<Reply> {
    const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-for": `198.51.100.${(ip += 1) % 250}` };
    if (user) headers["cookie"] = user.cookie;
    if (init.contentType) headers["content-type"] = init.contentType;
    const response = await app.request(url, { method, headers, ...(init.body === undefined ? {} : { body: init.body }) });
    const bytes = Buffer.from(await response.arrayBuffer());
    const text = bytes.toString("utf8");
    let json: Json = {};
    try {
      json = text ? (JSON.parse(text) as Json) : {};
    } catch {
      json = {};
    }
    return { status: response.status, json, text, bytes };
  }
  const get = (user: User, url: string) => request("GET", url, user);
  const send = (user: User, method: string, url: string, body: unknown = {}) => request(method, url, user, { body: JSON.stringify(body), contentType: "application/json" });

  /** Sube un PDF y devuelve su `id`. */
  async function upload(user: User, householdId: string, name = "fichero.pdf"): Promise<string> {
    const boundary = `----fogarr${createId()}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`),
      PDF,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const reply = await request("POST", H(householdId, "/attachments"), user, { body: new Uint8Array(body), contentType: `multipart/form-data; boundary=${boundary}` });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json["id"]);
  }

  async function signIn(email: string): Promise<string> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ip += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    return String(response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))).split(";")[0] as string;
  }
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return { id, name, cookie: await signIn(email) };
  }
  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  async function newHousehold(owner: User, name: string): Promise<string> {
    const created = await send(owner, "POST", "/api/v1/households", { name, type: "HOME" });
    expect(created.status, created.text).toBe(201);
    return String(created.json["id"]);
  }
  const contextOf = async (user: User, householdId: string): Promise<HouseholdContext> =>
    (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [] })).ctx;

  /** Una entidad de Vehículos que existe en el hogar (para la prueba). */
  const subjectIn = (householdId: string, type: "vehicle" | "serviceRecord" = "vehicle") => registerDocumentSubject(householdId, createId(), type);
  const subjectBody = (ref: EntityRef) => ({ moduleId: ref.moduleId, entityType: ref.entityType, entityId: ref.entityId });

  async function createDoc(user: User, householdId: string, body: Json): Promise<Json> {
    const reply = await send(user, "POST", H(householdId, "/documents"), { title: "Contrato de alquiler", kind: "contract", ...body });
    expect(reply.status, reply.text).toBe(201);
    return reply.json;
  }
  const getDoc = (user: User, householdId: string, id: unknown) => get(user, H(householdId, `/documents/${String(id)}`));
  const patchDoc = (user: User, householdId: string, id: unknown, body: Json) => send(user, "PATCH", H(householdId, `/documents/${String(id)}`), body);
  const deleteDoc = (user: User, householdId: string, id: unknown) => send(user, "DELETE", H(householdId, `/documents/${String(id)}`));
  async function archive(user: User, householdId: string, query = ""): Promise<Json[]> {
    const reply = await get(user, H(householdId, `/documents${query}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json["items"] as Json[];
  }
  /** Identificadores del archivador: `d:<id>` (documento) y `a:<id>` (fichero de una entidad). */
  const idsOf = (items: Json[]) => items.map((item) => (item["type"] === "document" ? `d:${String((item["document"] as Json)["id"])}` : `a:${String((item["attachment"] as Json)["id"])}`));
  const content = (user: User, householdId: string, attachmentId: string) => get(user, H(householdId, `/attachments/${attachmentId}/content`));
  /** Enlace directo de un adjunto a una entidad de un módulo (como lo haría el módulo). */
  const linkTo = (householdId: string, attachmentId: string, ref: EntityRef, role: string) =>
    integrationDb().insertInto("core_attachment_link").values({ id: createId(), householdId, attachmentId, refModule: ref.moduleId, refType: ref.entityType, refId: ref.entityId, role }).execute();
  const remindersOf = (documentId: unknown) =>
    integrationDb().selectFrom("core_reminder").selectAll().where("refModule", "=", "core").where("refType", "=", "document").where("refId", "=", String(documentId)).orderBy("createdAt").execute();
  const pendingOf = async (documentId: unknown) => (await remindersOf(documentId)).filter((row) => row.status === "PENDING");
  const linksOf = (attachmentId: string) => integrationDb().selectFrom("core_attachment_link").select(["refModule", "refType", "refId", "role"]).where("attachmentId", "=", attachmentId).execute();
  const setVehicles = (householdId: string, enabled: boolean) =>
    integrationDb().updateTable("core_household_module").set({ enabled }).where("householdId", "=", householdId).where("moduleId", "=", "vehicles").execute();
  const setAccess = async (householdId: string, memberId: string, access: "NONE" | "READ" | null) => {
    await integrationDb().deleteFrom("core_member_module_access").where("memberId", "=", memberId).where("moduleId", "=", "vehicles").execute();
    if (access) await integrationDb().insertInto("core_member_module_access").values({ householdId, memberId, moduleId: "vehicles", access }).execute();
  };
  /** Destinatarios de los avisos de caducidad de un documento. */
  const notifiedFor = async (documentId: unknown) =>
    (
      await integrationDb()
        .selectFrom("core_notification")
        .select("recipientMemberId")
        .where("type", "=", "core.reminder.due")
        .where("refModule", "=", "core")
        .where("refType", "=", "document")
        .where("refId", "=", String(documentId))
        .execute()
    )
      .map((row) => row.recipientMemberId)
      .sort();
  const activityOf = (documentId: unknown) =>
    integrationDb().selectFrom("core_activity").selectAll().where("refModule", "=", "core").where("refType", "=", "document").where("refId", "=", String(documentId)).execute();
  async function activityIds(user: User, householdId: string): Promise<string[]> {
    const reply = await get(user, H(householdId, "/activity?refModule=core&refType=document&limit=100"));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json["items"] as Json[]).map((item) => `${String(item["event"])}:${String((item["ref"] as Json | null)?.["entityId"])}`);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_documents");
    dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-documents-"));
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_PUSH: "off",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    const setup = await request("POST", "/api/v1/setup", null, {
      contentType: "application/json",
      body: JSON.stringify({ name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" } }),
    });
    expect(setup.status, setup.text).toBe(201);
    casaA = String(setup.json["householdId"]);
    ana = { id: String(setup.json["userId"]), name: "Ana", cookie: await signIn("ana@fogarr.test") };
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    members["ana"] = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow()).id;
    [dani, carlos, eva, berta] = (await Promise.all(["Dani", "Carlos", "Eva", "Berta"].map(createUser))) as [User, User, User, User];
    members["dani"] = await join(casaA, dani, "ADMIN");
    members["carlos"] = await join(casaA, carlos, "MEMBER");
    members["eva"] = await join(casaA, eva, "LIMITED");
    casaB = await newHousehold(berta, "Casa B");
    // Vehículos activo en los dos (por defecto en un hogar HOME).
    for (const householdId of [casaA, casaB]) {
      const row = await integrationDb().selectFrom("core_household_module").select("enabled").where("householdId", "=", householdId).where("moduleId", "=", "vehicles").executeTakeFirst();
      expect(row?.enabled).toBe(true);
    }
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await integrationDb().deleteFrom("core_rate_limit").execute();
  });

  // ------------------------------------------------------------------------- Alta y edición

  it("RF-NUC-76 (a, b, g): alta con ficheros, lectura, edición que sustituye ficheros y borrado que quita enlaces y conserva el fichero enlazado a otra entidad", async () => {
    const first = await upload(carlos, casaA, "contrato.pdf");
    const second = await upload(carlos, casaA, "anexo.pdf");
    const third = await upload(carlos, casaA, "renovación.pdf");
    const created = await createDoc(carlos, casaA, { title: "Contrato del piso", documentNumber: "AB-12", issuerName: "Inmobiliaria Pérez", issuedOn: "2026-01-01", notes: "Firmado", attachmentIds: [first, second] });
    expect(created).toMatchObject({
      title: "Contrato del piso", kind: "contract", subject: null, documentNumber: "AB-12", issuerName: "Inmobiliaria Pérez", issuedOn: "2026-01-01", expiresOn: null,
      notes: "Firmado", archivedAt: null, archivedWithSubject: false, createdByMemberId: members["carlos"], canUpdate: true, canDelete: true,
    });
    expect((created["attachments"] as Json[]).map((file) => file["id"])).toEqual([first, second]);
    expect(await linksOf(first)).toEqual([{ refModule: "core", refType: "document", refId: created["id"], role: "document" }]);
    const searchText = (await integrationDb().selectFrom("core_document").select("searchText").where("id", "=", String(created["id"])).executeTakeFirstOrThrow()).searchText;
    expect(searchText).toBe("contrato del piso ab-12 inmobiliaria perez");

    expect((await getDoc(eva, casaA, created["id"])).json).toMatchObject({ id: created["id"], canUpdate: false, canDelete: false });
    expect((await content(eva, casaA, first)).status).toBe(200);

    // Editar: lo no enviado no cambia; `null` vacía; `attachmentIds` sustituye el conjunto.
    const edited = await patchDoc(carlos, casaA, created["id"], { title: "Contrato del piso (2027)", notes: null, attachmentIds: [second, third] });
    expect(edited.status, edited.text).toBe(200);
    expect(edited.json).toMatchObject({ title: "Contrato del piso (2027)", notes: null, documentNumber: "AB-12" });
    expect((edited.json["attachments"] as Json[]).map((file) => file["id"])).toEqual([second, third]);
    expect(await linksOf(first)).toEqual([]);

    // El tercero también es la factura de un vehículo: al borrar el documento se conserva.
    const car = subjectIn(casaA);
    await linkTo(casaA, third, car, "document");
    const removed = await deleteDoc(carlos, casaA, created["id"]);
    expect(removed.status, removed.text).toBe(200);
    expect(removed.json).toEqual({ id: created["id"], removed: true });
    expect((await getDoc(carlos, casaA, created["id"])).status).toBe(404);
    expect(await linksOf(second)).toEqual([]);
    expect(await linksOf(third)).toEqual([{ refModule: "vehicles", refType: "vehicle", refId: car.entityId, role: "document" }]);
    expect((await content(carlos, casaA, third)).status).toBe(200);
    // Sin enlaces, solo quien lo subió o un administrador (y la purga, a las 24 h).
    expect((await content(eva, casaA, second)).status).toBe(404);
  });

  it("RF-NUC-76 (a), RF-NUC-167 (a, b), RF-NUC-75 (a): 422 por tipo de otro módulo o desconocido, entidad sin adjuntos y fechas al revés", async () => {
    const car = subjectIn(casaA);
    const list = await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow();
    const cases: Json[] = [
      { kind: "pets.card", subject: subjectBody(car) },
      { kind: "vehicles.unknown", subject: subjectBody(car) },
      { kind: "vehicles.registration" },
      { kind: "folder" },
      { kind: "contract", subject: { moduleId: "lists", entityType: "list", entityId: list.id } },
      { kind: "contract", subject: { moduleId: "vehicles", entityType: "trailer", entityId: createId() } },
      { kind: "contract", issuedOn: "2026-05-01", expiresOn: "2026-04-30" },
    ];
    for (const body of cases) {
      const reply = await send(ana, "POST", H(casaA, "/documents"), { title: "Mal", ...body });
      expect(reply.status, JSON.stringify(body)).toBe(422);
    }
    const ok = await createDoc(ana, casaA, { kind: "contract", issuedOn: "2026-05-01", expiresOn: "2027-05-01" });
    expect((await patchDoc(ana, casaA, ok["id"], { issuedOn: "2027-06-01" })).status).toBe(422);
    expect((await patchDoc(ana, casaA, ok["id"], { kind: "vehicles.registration" })).status).toBe(422);
    expect((await createDoc(ana, casaA, { kind: "vehicles.registration", subject: subjectBody(car) }))["kind"]).toBe("vehicles.registration");
    expect(await integrationDb().selectFrom("core_document").select("id").where("title", "=", "Mal").execute()).toEqual([]);
  });

  it("RF-NUC-76 (f), RF-NUC-167 (a, g): 404 de una entidad que no existe o es de otro hogar, de un contacto de otro hogar y de un documento ajeno", async () => {
    const foreignCar = subjectIn(casaB);
    const foreignContact = createId();
    await integrationDb().insertInto("core_contact").values({ id: foreignContact, householdId: casaB, name: "Taller de Berta", kinds: ["workshop"], searchText: "taller de berta" }).execute();
    const ownContact = createId();
    await integrationDb().insertInto("core_contact").values({ id: ownContact, householdId: casaA, name: "Taller", kinds: ["workshop"], searchText: "taller" }).execute();
    const notFound: Json[] = [
      { subject: { moduleId: "vehicles", entityType: "vehicle", entityId: createId() } },
      { subject: subjectBody(foreignCar) },
      { issuerContactId: foreignContact },
      { attachmentIds: [await upload(berta, casaB)] },
    ];
    for (const body of notFound) {
      const reply = await send(ana, "POST", H(casaA, "/documents"), { title: "Ajeno", kind: "contract", ...body });
      expect(reply.status, JSON.stringify(body)).toBe(404);
    }
    const withIssuer = await createDoc(ana, casaA, { issuerContactId: ownContact });
    expect(withIssuer["issuerContactId"]).toBe(ownContact);
    expect((await patchDoc(ana, casaA, withIssuer["id"], { issuerContactId: foreignContact })).status).toBe(404);

    const theirs = await createDoc(berta, casaB, { title: "Escritura de Berta", kind: "deed" });
    expect((await getDoc(ana, casaA, theirs["id"])).status).toBe(404);
    expect((await patchDoc(ana, casaA, theirs["id"], { title: "Mía" })).status).toBe(404);
    expect((await deleteDoc(ana, casaA, theirs["id"])).status).toBe(404);
    // Quien no es miembro del hogar, 404 también.
    expect((await getDoc(berta, casaA, withIssuer["id"])).status).toBe(404);
    expect((await getDoc(berta, casaB, theirs["id"])).json).toMatchObject({ title: "Escritura de Berta" });
  });

  it("RF-NUC-76, RF-NUC-166 (e): guardar un documento con el mismo emisor mientras se borra ese contacto no los bloquea entre sí", async () => {
    const home = await newHousehold(ana, "Emisor");
    const contactId = createId();
    await integrationDb().insertInto("core_contact").values({ id: contactId, householdId: home, name: "Aseguradora", kinds: ["insurer"], searchText: "aseguradora" }).execute();
    const first = await createDoc(ana, home, { title: "Primera", issuerContactId: contactId });
    const second = await createDoc(ana, home, { title: "Segunda", issuerContactId: contactId });
    // El borrado ya tiene el contacto y se queda a punto de vaciar el emisor del primer documento.
    const held = await holdInTransaction((trx) => trx.selectFrom("core_document").select("id").where("id", "=", String(first["id"])).forUpdate().execute());
    const replies: Array<ReturnType<typeof send>> = [];
    try {
      replies.push(send(ana, "DELETE", H(home, `/contacts/${contactId}`)));
      await waitForLockWaiters(1);
      const saving = patchDoc(ana, home, second["id"], { title: "Segunda, corregida", issuerContactId: contactId });
      replies.push(saving);
      await Promise.race([saving, waitForLockWaiters(2)]);
    } finally {
      await held.release();
    }
    for (const reply of await Promise.all(replies)) expect(reply.status, reply.text).toBe(200);
    expect((await getDoc(ana, home, second["id"])).json).toMatchObject({ title: "Segunda, corregida", issuerContactId: null });
    // Ya no es su emisor: volver a ponerlo sí se comprueba.
    expect((await patchDoc(ana, home, second["id"], { issuerContactId: contactId })).status).toBe(404);
  });

  it("RF-NUC-76 (e): LIMITED lee los generales y no crea; MEMBER crea y edita y borra solo los suyos; ADMIN borra cualquiera", async () => {
    const byAna = await createDoc(ana, casaA, { title: "Escritura", kind: "deed" });
    expect(idsOf(await archive(eva, casaA))).toContain(`d:${String(byAna["id"])}`);
    expect((await getDoc(eva, casaA, byAna["id"])).status).toBe(200);
    expect((await send(eva, "POST", H(casaA, "/documents"), { title: "No", kind: "other" })).status).toBe(403);
    expect((await patchDoc(eva, casaA, byAna["id"], { title: "No" })).status).toBe(403);
    expect((await deleteDoc(eva, casaA, byAna["id"])).status).toBe(403);

    const byCarlos = await createDoc(carlos, casaA, { title: "Garantía de la nevera", kind: "warranty" });
    expect((await patchDoc(carlos, casaA, byAna["id"], { notes: "Revisada" })).json).toMatchObject({ notes: "Revisada", canDelete: false });
    expect((await deleteDoc(carlos, casaA, byAna["id"])).status).toBe(403);
    expect((await deleteDoc(carlos, casaA, byCarlos["id"])).status).toBe(200);
    const again = await createDoc(carlos, casaA, { title: "Manual del horno", kind: "manual" });
    expect((await deleteDoc(dani, casaA, again["id"])).status).toBe(200);
    expect((await getDoc(ana, casaA, byAna["id"])).status).toBe(200);
  });

  // --------------------------------------------------------------- Tipo con permiso propio

  it("RF-NUC-167 (d), RF-NUC-75 (d), RF-NUC-71: un tipo con permiso no existe para quien no lo tiene: lista, ficha, fichero, resolución, recordatorio y aviso", async () => {
    const car = subjectIn(casaA);
    const file = await upload(ana, casaA, "poliza.pdf");
    const policy = await createDoc(ana, casaA, { title: "Póliza del coche", kind: "vehicles.insurance", subject: subjectBody(car), expiresOn: "2027-07-31", attachmentIds: [file] });
    const papers = await createDoc(ana, casaA, { title: "Permiso de circulación", kind: "vehicles.registration", subject: subjectBody(car), expiresOn: "2027-07-31" });
    const id = String(policy["id"]);

    for (const [user, sees] of [[ana, true], [dani, true], [carlos, false], [eva, false]] as const) {
      expect(idsOf(await archive(user, casaA)).includes(`d:${id}`), user.name).toBe(sees);
      expect((await getDoc(user, casaA, id)).status, user.name).toBe(sees ? 200 : 404);
      expect((await content(user, casaA, file)).status, user.name).toBe(sees ? 200 : 404);
      const resolved = await send(user, "POST", H(casaA, "/entities/resolve"), { refs: [{ moduleId: "core", entityType: "document", entityId: id }] });
      expect((resolved.json["items"] as Json[]).length, user.name).toBe(sees ? 1 : 0);
      const reminders = await get(user, H(casaA, `/reminders?refModule=core&refType=document&refId=${id}`));
      expect((reminders.json["items"] as Json[]).length, user.name).toBe(sees ? 1 : 0);
      // Sin el permiso, 404; Eva (LIMITED) no edita ningún documento: 403 sin mirar cuál.
      expect((await patchDoc(user, casaA, id, { notes: "x" })).status, user.name).toBe(sees ? 200 : user === eva ? 403 : 404);
    }
    const resolved = await send(ana, "POST", H(casaA, "/entities/resolve"), { refs: [{ moduleId: "core", entityType: "document", entityId: id }] });
    expect(resolved.json["items"]).toEqual([{ ref: { moduleId: "core", entityType: "document", entityId: id }, title: "Póliza del coche", icon: "FileText", href: `/h/${casaA}/documents?open=${id}` }]);
    const [reminder] = (await get(ana, H(casaA, `/reminders?refModule=core&refType=document&refId=${id}`))).json["items"] as Json[];
    expect(reminder).toMatchObject({ kind: "core.document.expiry", title: "Caduca «Póliza del coche»", dueDate: "2027-07-31", leadTimes: [43_200, 10_080] });
    // Completar el recordatorio de quien no lo ve: 404.
    expect((await send(carlos, "POST", H(casaA, `/reminders/${String(reminder?.["id"])}/complete`), {})).status).toBe(404);
    // Ni crearlo ni pasar otro a ese tipo sin el permiso.
    expect((await send(carlos, "POST", H(casaA, "/documents"), { title: "Otra póliza", kind: "vehicles.insurance", subject: subjectBody(car) })).status).toBe(403);
    expect((await patchDoc(carlos, casaA, papers["id"], { kind: "vehicles.insurance" })).status).toBe(403);

    // El aviso de 30 días antes (2027-07-01, 09:00 en Madrid), solo a quien puede leerlo.
    await scanReminders({ now: new Date("2027-07-01T07:05:00Z") });
    expect(await notifiedFor(id)).toEqual([members["ana"], members["dani"]].sort());
    expect(await notifiedFor(papers["id"])).toEqual([members["ana"], members["dani"], members["carlos"], members["eva"]].sort());
  });

  // -------------------------------------------------------------- Acceso por módulo

  it("RF-NUC-167 (d), RF-NUC-36: con acceso READ al módulo se lee y no se escribe; con NONE el documento y su fichero no existen", async () => {
    const car = subjectIn(casaA);
    const file = await upload(ana, casaA);
    const doc = await createDoc(ana, casaA, { title: "Ficha técnica", kind: "vehicles.registration", subject: subjectBody(car), attachmentIds: [file] });
    const general = await createDoc(ana, casaA, { title: "Seguro de hogar", kind: "policy" });
    try {
      await setAccess(casaA, members["carlos"]!, "READ");
      expect((await getDoc(carlos, casaA, doc["id"])).json).toMatchObject({ canUpdate: false, canDelete: false });
      expect((await content(carlos, casaA, file)).status).toBe(200);
      expect((await patchDoc(carlos, casaA, doc["id"], { title: "No" })).status).toBe(403);
      expect((await send(carlos, "POST", H(casaA, "/documents"), { title: "No", kind: "contract", subject: subjectBody(car) })).status).toBe(403);
      // Los generales no dependen del módulo.
      expect((await patchDoc(carlos, casaA, general["id"], { notes: "Sí" })).status).toBe(200);

      await setAccess(casaA, members["carlos"]!, "NONE");
      expect((await getDoc(carlos, casaA, doc["id"])).status).toBe(404);
      expect((await content(carlos, casaA, file)).status).toBe(404);
      expect(idsOf(await archive(carlos, casaA))).not.toContain(`d:${String(doc["id"])}`);
      expect((await send(carlos, "POST", H(casaA, "/documents"), { title: "No", kind: "contract", subject: subjectBody(car) })).status).toBe(404);
    } finally {
      await setAccess(casaA, members["carlos"]!, null);
    }
    expect((await patchDoc(carlos, casaA, doc["id"], { title: "Ficha técnica (copia)" })).status).toBe(200);
  });

  it("RF-NUC-167 (f): con el módulo desactivado sus documentos no se ven ni avisan, pero no se borran; al reactivarlo vuelven", async () => {
    const car = subjectIn(casaA);
    const doc = await createDoc(ana, casaA, { title: "ITV", kind: "vehicles.registration", subject: subjectBody(car), expiresOn: "2027-08-31" });
    const id = String(doc["id"]);
    try {
      await setVehicles(casaA, false);
      expect((await getDoc(ana, casaA, id)).status).toBe(404);
      expect(idsOf(await archive(ana, casaA))).not.toContain(`d:${id}`);
      expect(((await get(ana, H(casaA, `/reminders?refModule=core&refType=document&refId=${id}`))).json["items"] as Json[]).length).toBe(0);
      await scanReminders({ now: new Date("2027-08-01T07:05:00Z") });
      expect(await notifiedFor(id)).toEqual([]);
      expect(await pendingOf(id)).toHaveLength(1);
    } finally {
      await setVehicles(casaA, true);
    }
    expect((await getDoc(ana, casaA, id)).json).toMatchObject({ title: "ITV" });
    expect(idsOf(await archive(ana, casaA))).toContain(`d:${id}`);
  });

  // ---------------------------------------------------------------- El archivador

  it("RF-NUC-76 (c), RF-NUC-71: une los ficheros document e invoice de las entidades con su readPermission; LIMITED no ve facturas; receipt nunca; sin duplicados", async () => {
    const home = await newHousehold(ana, "Casa del archivador");
    await join(home, eva, "LIMITED");
    await join(home, carlos, "MEMBER");
    const car = subjectIn(home);
    const service = subjectIn(home, "serviceRecord");
    const onCar = await upload(ana, home, "permiso.pdf");
    const invoice = await upload(ana, home, "factura.pdf");
    const receipt = await upload(ana, home, "ticket.pdf");
    const both = await upload(ana, home, "doble.pdf");
    const serviceDoc = await upload(ana, home, "revision.pdf");
    await linkTo(home, onCar, car, "document");
    await linkTo(home, onCar, service, "document");
    await linkTo(home, invoice, service, "invoice");
    await linkTo(home, receipt, car, "receipt");
    await linkTo(home, serviceDoc, service, "document");
    await linkTo(home, both, car, "document");
    const doc = await createDoc(ana, home, { title: "Permiso", kind: "vehicles.registration", subject: subjectBody(car), attachmentIds: [both] });

    const forAna = await archive(ana, home);
    expect(idsOf(forAna).sort()).toEqual([`d:${String(doc["id"])}`, `a:${onCar}`, `a:${invoice}`, `a:${serviceDoc}`].sort());
    expect(forAna.find((item) => item["type"] === "attachment" && (item["attachment"] as Json)["id"] === invoice)).toMatchObject({ role: "invoice", ref: service });
    expect(idsOf(await archive(carlos, home)).sort()).toEqual(idsOf(forAna).sort());
    // Eva: sin facturas, y `serviceRecord` exige `vehicles.record.update` (MEMBER).
    expect(idsOf(await archive(eva, home)).sort()).toEqual([`d:${String(doc["id"])}`, `a:${onCar}`].sort());
    expect((await archive(eva, home)).find((item) => item["type"] === "attachment")).toMatchObject({ ref: car, role: "document" });
    expect((await content(eva, home, serviceDoc)).status).toBe(404);
    expect((await content(carlos, home, serviceDoc)).status).toBe(200);
    expect((await content(eva, home, onCar)).status).toBe(200);
    // Los de un módulo: solo con `module=vehicles`; con `module=core`, solo los generales.
    expect(idsOf(await archive(ana, home, "?module=core"))).toEqual([]);
    expect(idsOf(await archive(ana, home, "?module=vehicles")).length).toBe(4);
    expect(idsOf(await archive(ana, home, `?subjectModule=vehicles&subjectType=serviceRecord&subjectId=${service.entityId}`)).sort()).toEqual([`a:${onCar}`, `a:${invoice}`, `a:${serviceDoc}`].sort());
    expect((await get(ana, H(home, "/documents?subjectModule=vehicles"))).status).toBe(422);
    // Filtros que dejan solo documentos.
    expect(idsOf(await archive(ana, home, "?kind=vehicles.registration"))).toEqual([`d:${String(doc["id"])}`]);
    expect(idsOf(await archive(ana, home, "?q=REVISIÓN"))).toEqual([`a:${serviceDoc}`]);
  });

  it("RF-NUC-76 (d): filtros por módulo, tipo, texto sin tildes, «caduca pronto», caducidad, archivados y paginación por cursor sin repetidos", async () => {
    const home = await newHousehold(ana, "Casa de los filtros");
    const car = subjectIn(home);
    const today = new Date().toISOString().slice(0, 10);
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const dni = await createDoc(ana, home, { title: "DNI de Ana", kind: "identity", documentNumber: "12345678Z", expiresOn: inDays(10) });
    const policy = await createDoc(ana, home, { title: "Póliza del hogar", kind: "policy", issuerName: "Aseguradora Núñez", expiresOn: inDays(200) });
    const deed = await createDoc(ana, home, { title: "Escritura", kind: "deed" });
    const old = await createDoc(ana, home, { title: "Garantía vieja", kind: "warranty", expiresOn: today });
    const carDoc = await createDoc(ana, home, { title: "Permiso del coche", kind: "vehicles.registration", subject: subjectBody(car), expiresOn: inDays(5) });
    expect((await patchDoc(ana, home, old["id"], { archived: true })).json).toMatchObject({ archivedWithSubject: false });
    const d = (doc: Json) => `d:${String(doc["id"])}`;

    expect(idsOf(await archive(ana, home))).toEqual([d(carDoc), d(deed), d(policy), d(dni)]);
    expect(idsOf(await archive(ana, home, "?includeArchived=true"))).toEqual([d(carDoc), d(old), d(deed), d(policy), d(dni)]);
    expect(idsOf(await archive(ana, home, "?module=core"))).toEqual([d(deed), d(policy), d(dni)]);
    expect(idsOf(await archive(ana, home, "?module=vehicles"))).toEqual([d(carDoc)]);
    expect(idsOf(await archive(ana, home, "?kind=policy"))).toEqual([d(policy)]);
    expect(idsOf(await archive(ana, home, "?q=poliza"))).toEqual([d(policy)]);
    expect(idsOf(await archive(ana, home, "?q=NUNEZ"))).toEqual([d(policy)]);
    expect(idsOf(await archive(ana, home, "?q=678z"))).toEqual([d(dni)]);
    expect(idsOf(await archive(ana, home, "?q=%25"))).toEqual([]);
    expect(idsOf(await archive(ana, home, "?expiringSoon=true"))).toEqual([d(carDoc), d(dni)]);
    expect(idsOf(await archive(ana, home, "?expiringSoon=true&includeArchived=true"))).toEqual([d(carDoc), d(old), d(dni)]);
    expect(idsOf(await archive(ana, home, `?expiresBefore=${inDays(7)}`))).toEqual([d(carDoc)]);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const reply = await get(ana, H(home, `/documents?includeArchived=true&limit=2${cursor ? `&cursor=${cursor}` : ""}`));
      expect(reply.status, reply.text).toBe(200);
      seen.push(...idsOf(reply.json["items"] as Json[]));
      cursor = reply.json["nextCursor"] as string | null;
    } while (cursor);
    expect(seen).toEqual([d(carDoc), d(old), d(deed), d(policy), d(dni)]);
    expect((await get(ana, H(home, "/documents?cursor=nope"))).status).toBe(422);
  });

  // ---------------------------------------------------------------- Caducidad

  it("RF-NUC-75 (b, c): con fecha nace el recordatorio; cambiarla lo mueve (también dos cambios a la vez); quitarla, archivar o borrar lo cancela; desarchivar lo recrea", async () => {
    const doc = await createDoc(ana, casaA, { title: "Pasaporte", kind: "identity", expiresOn: "2028-03-01" });
    const id = String(doc["id"]);
    const [created] = await remindersOf(id);
    expect(created).toMatchObject({ status: "PENDING", kind: "core.document.expiry", dueDate: "2028-03-01", dedupeKey: documentExpiryDedupeKey(id), leadTimes: [43_200, 10_080], titleKey: "core.documents.expiry.reminder" });
    expect(created?.titleParams).toEqual({ title: "Pasaporte" });

    expect((await patchDoc(ana, casaA, id, { expiresOn: "2028-04-01", title: "Pasaporte de Ana" })).status).toBe(200);
    expect(await remindersOf(id)).toMatchObject([{ id: created?.id, status: "PENDING", dueDate: "2028-04-01", titleParams: { title: "Pasaporte de Ana" } }]);

    const replies = await Promise.all(["2028-05-01", "2028-06-01", "2028-07-01"].map((expiresOn) => patchDoc(ana, casaA, id, { expiresOn })));
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    const pending = await pendingOf(id);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.dueDate).toBe((await getDoc(ana, casaA, id)).json["expiresOn"]);
    expect(await remindersOf(id)).toHaveLength(1);

    await patchDoc(ana, casaA, id, { expiresOn: null });
    expect(await pendingOf(id)).toEqual([]);
    await patchDoc(ana, casaA, id, { expiresOn: "2028-09-01" });
    expect(await pendingOf(id)).toMatchObject([{ dueDate: "2028-09-01" }]);
    await patchDoc(ana, casaA, id, { archived: true });
    expect(await pendingOf(id)).toEqual([]);
    expect((await patchDoc(ana, casaA, id, { archived: false })).json).toMatchObject({ archivedAt: null });
    expect(await pendingOf(id)).toMatchObject([{ dueDate: "2028-09-01" }]);
    expect(await remindersOf(id)).toHaveLength(1);
    await deleteDoc(ana, casaA, id);
    expect(await remindersOf(id)).toMatchObject([{ status: "CANCELLED" }]);
  });

  it("RF-NUC-167 (e): archivar la entidad archiva y cancela; recuperarla devuelve SOLO lo que se archivó con ella; borrarla borra documentos, enlaces y avisos", async () => {
    const car = subjectIn(casaA);
    const kept = await createDoc(ana, casaA, { title: "Archivado a mano", kind: "vehicles.registration", subject: subjectBody(car), expiresOn: "2028-01-15" });
    const live = await createDoc(ana, casaA, { title: "Seguro", kind: "vehicles.registration", subject: subjectBody(car), expiresOn: "2028-02-15", attachmentIds: [await upload(ana, casaA)] });
    const other = await createDoc(ana, casaA, { title: "De otro coche", kind: "vehicles.registration", subject: subjectBody(subjectIn(casaA)), expiresOn: "2028-02-15" });
    await patchDoc(ana, casaA, kept["id"], { archived: true });
    const ctx = await contextOf(ana, casaA);

    await ctx.db.transaction(async (tx) => archiveDocumentsFor({ ...ctx, db: tx }, car, { tx }));
    expect((await getDoc(ana, casaA, live["id"])).json).toMatchObject({ archivedWithSubject: true });
    expect((await getDoc(ana, casaA, kept["id"])).json).toMatchObject({ archivedWithSubject: false });
    expect(await pendingOf(live["id"])).toEqual([]);
    expect(await pendingOf(other["id"])).toHaveLength(1);

    await restoreDocumentsFor(ctx, car);
    expect((await getDoc(ana, casaA, live["id"])).json).toMatchObject({ archivedAt: null, archivedWithSubject: false });
    expect((await getDoc(ana, casaA, kept["id"])).json["archivedAt"]).not.toBeNull();
    expect(await pendingOf(live["id"])).toMatchObject([{ dueDate: "2028-02-15" }]);
    expect(await pendingOf(kept["id"])).toEqual([]);

    const [file] = (await getDoc(ana, casaA, live["id"])).json["attachments"] as Json[];
    await removeDocumentsFor(ctx, car);
    expect((await getDoc(ana, casaA, live["id"])).status).toBe(404);
    expect((await getDoc(ana, casaA, kept["id"])).status).toBe(404);
    expect(await linksOf(String(file?.["id"]))).toEqual([]);
    expect(await pendingOf(live["id"])).toEqual([]);
    expect((await getDoc(ana, casaA, other["id"])).status).toBe(200);
  });

  // ---------------------------------------------------------------- Actividad y estado

  it("RF-NUC-76, RF-NUC-167 (d): la actividad no lleva el título y solo la ve quien puede leer el documento, también después de borrarlo", async () => {
    const car = subjectIn(casaA);
    const secret = await createDoc(ana, casaA, { title: "Póliza secreta", kind: "vehicles.insurance", subject: subjectBody(car) });
    const open = await createDoc(ana, casaA, { title: "Contrato visible", kind: "contract" });
    const entries = [...(await activityOf(secret["id"])), ...(await activityOf(open["id"]))];
    expect(entries.map((entry) => entry.event).sort()).toEqual(["core.document.created", "core.document.created"]);
    expect(JSON.stringify(entries)).not.toMatch(/Póliza secreta|Contrato visible/);

    expect(await activityIds(carlos, casaA)).toContain(`core.document.created:${String(open["id"])}`);
    expect(await activityIds(carlos, casaA)).not.toContain(`core.document.created:${String(secret["id"])}`);
    expect(await activityIds(dani, casaA)).toContain(`core.document.created:${String(secret["id"])}`);

    await deleteDoc(ana, casaA, secret["id"]);
    const deleted = `core.document.deleted:${String(secret["id"])}`;
    expect(JSON.stringify(await activityOf(secret["id"]))).not.toContain("Póliza secreta");
    expect(await activityIds(dani, casaA)).toEqual(expect.arrayContaining([deleted, `core.document.created:${String(secret["id"])}`]));
    expect(await activityIds(carlos, casaA)).not.toContain(deleted);
    expect(await activityIds(carlos, casaA)).not.toContain(`core.document.created:${String(secret["id"])}`);
    try {
      await setVehicles(casaA, false);
      expect(await activityIds(dani, casaA)).not.toContain(deleted);
    } finally {
      await setVehicles(casaA, true);
    }
  });

  it("RF-NUC-76 (f): un hogar archivado no admite escrituras (409) y se sigue leyendo", async () => {
    const home = await newHousehold(ana, "Casa que se archiva");
    const doc = await createDoc(ana, home, { title: "Escritura", kind: "deed" });
    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", home).execute();
    expect((await send(ana, "POST", H(home, "/documents"), { title: "Otro", kind: "deed" })).status).toBe(409);
    expect((await patchDoc(ana, home, doc["id"], { title: "Cambio" })).status).toBe(409);
    expect((await deleteDoc(ana, home, doc["id"])).status).toBe(409);
    expect((await getDoc(ana, home, doc["id"])).json).toMatchObject({ title: "Escritura", canUpdate: false, canDelete: false });
  });

  // ---------------------------------------------------------------- Exportación

  it("RF-NUC-134 (contactos y documentos): core.json lleva la agenda y los documentos sin `searchText`; los de una entidad que no sale, tampoco; sus ficheros y su recordatorio salen con ellos", async () => {
    const home = await newHousehold(ana, "Casa que se exporta");
    const vehicleId = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicleId, householdId: home, type: "CAR", name: "León" }).execute();
    const car = registerDocumentSubject(home, vehicleId);
    const ghost = subjectIn(home);
    const contactId = createId();
    await integrationDb().insertInto("core_contact").values({ id: contactId, householdId: home, name: "Taller Pepe", kinds: ["workshop"], phone: "600 000 000", searchText: "taller pepe" }).execute();
    const file = await upload(ana, home, "escritura.pdf");
    const general = await createDoc(ana, home, { title: "Escritura", kind: "deed", issuerContactId: contactId, expiresOn: "2030-01-01", attachmentIds: [file] });
    const ofCar = await createDoc(ana, home, { title: "Permiso", kind: "vehicles.registration", subject: subjectBody(car) });
    const ofGhost = await createDoc(ana, home, { title: "Sin entidad exportada", kind: "vehicles.registration", subject: subjectBody(ghost), expiresOn: "2030-01-01" });

    configureExports({
      storage: new ExportStorage(dataDir),
      modules: registry.manifests.map(({ descriptor, providers }) => ({ id: descriptor.id, exporter: providers!.export! })),
      enqueue: async () => null,
    });
    const asked = await send(ana, "POST", H(home, "/exports"));
    expect(asked.status, asked.text).toBe(202);
    await runExports({ now: new Date(), signal: new AbortController().signal });
    const zip = await get(ana, H(home, `/exports/${String(asked.json["id"])}/download`));
    expect(zip.status, zip.text.slice(0, 200)).toBe(200);
    const core = JSON.parse(String(readZip(zip.bytes).get("core.json"))) as Record<string, Json[]>;

    expect(core["contacts"]).toMatchObject([{ id: contactId, name: "Taller Pepe", kinds: ["workshop"], phone: "600 000 000" }]);
    expect(core["documents"]?.map((row) => row["id"]).sort()).toEqual([general["id"], ofCar["id"]].sort());
    expect(core["documents"]?.find((row) => row["id"] === general["id"])).toMatchObject({ title: "Escritura", kind: "deed", issuerContactId: contactId, expiresOn: "2030-01-01", subjectModule: null });
    expect(JSON.stringify(core["documents"])).not.toContain("searchText");
    expect(JSON.stringify(core["contacts"])).not.toContain("searchText");
    expect(core["attachments"]?.find((item) => item["id"] === file)).toMatchObject({ references: [{ moduleId: "core", entityType: "document", entityId: general["id"], role: "document" }] });
    const reminders = (core["reminders"] ?? []).filter((row) => row["refModule"] === "core");
    expect(reminders.map((row) => row["refId"])).toEqual([general["id"]]);
    expect(JSON.stringify(core)).not.toContain(String(ofGhost["id"]));
  });
});
