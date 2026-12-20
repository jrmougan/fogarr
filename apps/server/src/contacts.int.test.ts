import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Contact, ContactUsages } from "@fogarr/core/contract";
import { NotFoundError, type MemberRole, type ModuleAccess } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { normalizeText } from "@fogarr/core/lib/text";
import { loadEnv } from "@/core/config";
import { assertContact, getContacts } from "@/core/contacts";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type HouseholdContext, type ServerModuleManifest } from "@/core/kernel";
import { failContactUsage, registerContactUsage, resetContactUsage, withContactUsageTestProviders } from "@/core/testing/contact-usage";
import { integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry as installed } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Agenda de contactos de extremo a extremo contra PostgreSQL REAL (docs/spec/01-nucleo.md,
// RF-NUC-165 y RF-NUC-166): el arranque de verdad sobre una base de datos recién creada, por la
// API HTTP. Ningún módulo enlaza contactos todavía: los usos los declara un proveedor
// `contactUsage` de prueba en Vehículos y Mascotas (`@/core/testing/contact-usage`), y los
// documentos con emisor se insertan a mano.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

/** Datos personales de prueba: no pueden aparecer en la actividad ni en los eventos. */
const SECRET = { phone: "+34 600 111 222", emergencyPhone: "+34 600 999 888", email: "secreto@veterinaria.test", address: "Rúa do Segredo 7, Lugo", taxId: "B12345678" };

describe.skipIf(!integrationDatabaseAvailable())("agenda de contactos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-contacts-"));

  // El registro real, con usos de prueba en Vehículos y Mascotas y Vehículos suscrito a los
  // eventos de la agenda: con la cola parada, cada emisión se queda en `core_event_outbox`.
  const registry = defineRegistry(
    withContactUsageTestProviders([...installed.manifests]).map(
      (manifest): ServerModuleManifest =>
        manifest.descriptor.id === "vehicles"
          ? { ...manifest, consumes: ["created", "updated", "deleted"].map((verb) => ({ event: `core.contact.${verb}`, handler: async () => async () => {} })) }
          : manifest,
    ),
  );

  async function call(method: string, url: string, body?: unknown, cookie?: string): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie) headers["cookie"] = cookie;
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  interface User {
    id: string;
    name: string;
    get(url: string): Promise<Reply>;
    send(method: string, url: string, body?: unknown): Promise<Reply>;
  }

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

  const userOf = (id: string, name: string, cookie: string): User => ({
    id,
    name,
    get: (url) => call("GET", url, undefined, cookie),
    send: (method, url, body = {}) => call(method, url, body, cookie),
  });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  let ana: User;
  let berta: User;
  let carlos: User;
  let dani: User;
  let eva: User;

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }
  const setAccess = async (householdId: string, memberId: string, moduleId: string, access: ModuleAccess) =>
    void (await integrationDb().insertInto("core_member_module_access").values({ householdId, memberId, moduleId, access }).execute());

  /** Hogar de `owner` con Vehículos y Mascotas activos. */
  async function newHome(owner = ana): Promise<string> {
    const created = await owner.send("POST", "/api/v1/households", { name: `Hogar ${createId()}`, type: "HOME", timezone: "Europe/Madrid" });
    expect(created.status, created.text).toBe(201);
    const id = String(created.json?.["id"]);
    for (const moduleId of ["vehicles", "pets"]) await setModule(id, moduleId, true, owner);
    return id;
  }
  /** Hogar con Ana (OWNER), Dani (ADMIN), Carlos (MEMBER) y Eva (LIMITED). */
  async function fullHome() {
    const id = await newHome();
    return { id, dani: await join(id, dani, "ADMIN"), carlos: await join(id, carlos, "MEMBER"), eva: await join(id, eva, "LIMITED") };
  }
  async function setModule(householdId: string, moduleId: string, enabled: boolean, owner = ana): Promise<void> {
    const reply = await owner.send("PUT", H(householdId, `/modules/${moduleId}`), { enabled });
    expect(reply.status, reply.text).toBe(200);
  }

  async function create(user: User, householdId: string, body: Record<string, unknown> = {}): Promise<Contact> {
    const reply = await user.send("POST", H(householdId, "/contacts"), { name: "Clínica Veterinaria", kinds: ["vetClinic"], ...body });
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as Contact;
  }
  async function list(user: User, householdId: string, query = ""): Promise<{ items: Contact[]; nextCursor: string | null }> {
    const reply = await user.get(H(householdId, `/contacts${query}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as { items: Contact[]; nextCursor: string | null };
  }
  const namesIn = async (user: User, householdId: string, query = "") => (await list(user, householdId, query)).items.map((item) => item.name);
  async function usagesOf(user: User, householdId: string, contactId: string): Promise<ContactUsages> {
    const reply = await user.get(H(householdId, `/contacts/${contactId}/usages`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as ContactUsages;
  }
  const groupIds = (usages: ContactUsages, moduleId: string) => usages.groups.find((group) => group.moduleId === moduleId)?.items.map((item) => item.ref.entityId);

  async function vehicleIn(householdId: string, name = "León"): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id, householdId, type: "CAR", name }).execute();
    return id;
  }
  /** Un documento con el contacto como emisor, escrito a mano (como lo dejaría `@/core/documents`). */
  async function documentIssuedBy(householdId: string, contactId: string): Promise<string> {
    const id = createId();
    await integrationDb()
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto("core_document").values({ id, householdId, title: "Póliza del hogar", kind: "policy", issuerContactId: contactId, searchText: normalizeText("Póliza del hogar") }).execute();
      });
    return id;
  }
  async function contextOf(user: User, householdId: string): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [], now: new Date() })).ctx;
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_contacts");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_PUSH: "off",
        FOGARR_TRUST_PROXY: "true",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
    app = createApp(deps);
    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    });
    expect(setup.status, setup.text).toBe(201);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    [berta, carlos, dani, eva] = (await Promise.all(["Berta", "Carlos", "Dani", "Eva"].map(createUser))) as [User, User, User, User];
  });
  beforeEach(() => resetContactUsage());
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------------- Alta y edición

  it("RF-NUC-165 (a): crea un contacto con todos sus campos y lo devuelve igual al leerlo; los tipos repetidos se guardan una vez", async () => {
    const home = await newHome();
    const body = {
      name: "Clínica Veterinaria Ñandú",
      kinds: ["vetClinic", "vetEmergency", "vetClinic"],
      contactName: "Dra. Pérez",
      ...SECRET,
      phoneAlt: "982 000 000",
      website: "https://nandu.example/es",
      openingHours: "L-V 9-20",
      notes: "Aparcar detrás",
      rating: 5,
      isFavorite: true,
    };
    const created = await create(ana, home, body);
    expect(created).toMatchObject({ ...body, kinds: ["vetClinic", "vetEmergency"], archivedAt: null, canUpdate: true, canDelete: true });
    const reply = await ana.get(H(home, `/contacts/${created.id}`));
    expect(reply.status).toBe(200);
    expect(reply.json).toEqual(created);
    const row = await integrationDb().selectFrom("core_contact").select(["householdId", "createdByMemberId", "searchText"]).where("id", "=", created.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ householdId: home, searchText: "clinica veterinaria nandu dra. perez" });
    expect(row.createdByMemberId).not.toBeNull();
  });

  // La especificación pide 422; el contrato los rechaza antes de llegar al servicio y oRPC responde
  // 400 (BAD_REQUEST), como en el resto de rutas cuyo esquema los cubre.
  it("RF-NUC-165 (a): un tipo desconocido, ninguno, sin nombre, o un correo, una web o un teléfono mal formados se rechazan sin guardar nada", async () => {
    const home = await newHome();
    const invalid: Array<Record<string, unknown>> = [
      { kinds: [] },
      { kinds: ["dentist"] },
      { kinds: undefined },
      { name: "" },
      { name: "x".repeat(121) },
      { email: "no-es-un-correo" },
      { website: "javascript:alert(1)" },
      { website: "/relativa" },
      { phone: "llámame" },
      { rating: 6 },
    ];
    for (const patch of invalid) {
      const reply = await ana.send("POST", H(home, "/contacts"), { name: "Taller", kinds: ["workshop"], ...patch });
      expect(reply.status, JSON.stringify(patch)).toBe(400);
    }
    const contact = await create(ana, home);
    for (const patch of [{ kinds: [] }, { kinds: ["dentist"] }, { email: "mal" }, { website: "ftp://x.example" }]) {
      expect((await ana.send("PATCH", H(home, `/contacts/${contact.id}`), patch)).status, JSON.stringify(patch)).toBe(400);
    }
    expect(await integrationDb().selectFrom("core_contact").select("id").where("householdId", "=", home).execute()).toHaveLength(1);
  });

  it("RF-NUC-165 (e): editar cambia solo lo enviado; null vacía un campo; archived archiva y desarchiva", async () => {
    const home = await newHome();
    const contact = await create(ana, home, { phone: "982 111 111", email: "a@b.example", notes: "Nota" });
    const patched = await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { phone: "982 222 222", notes: null });
    expect(patched.status, patched.text).toBe(200);
    expect(patched.json).toMatchObject({ name: contact.name, phone: "982 222 222", email: "a@b.example", notes: null, kinds: ["vetClinic"] });
    expect(Date.parse(String(patched.json?.["updatedAt"]))).toBeGreaterThanOrEqual(Date.parse(contact.updatedAt));

    const archived = await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { archived: true });
    expect(archived.json?.["archivedAt"]).toEqual(expect.any(String));
    const again = await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { archived: true });
    expect(again.json?.["archivedAt"]).toBe(archived.json?.["archivedAt"]);
    const restored = await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { archived: false });
    expect(restored.json?.["archivedAt"]).toBeNull();

    // Cambiar el nombre o la persona de contacto recalcula el texto de búsqueda.
    await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { name: "Fontanería Núñez" });
    expect(await namesIn(ana, home, "?q=nunez")).toEqual(["Fontanería Núñez"]);
    await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { contactName: "Íñigo" });
    expect(await namesIn(ana, home, "?q=INIGO")).toEqual(["Fontanería Núñez"]);
    await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { contactName: null });
    expect(await namesIn(ana, home, "?q=inigo")).toEqual([]);
  });

  it("RF-NUC-165 (e): dos ediciones simultáneas de campos distintos no se pisan", async () => {
    const home = await newHome();
    for (let round = 0; round < 5; round += 1) {
      const contact = await create(ana, home);
      const [first, second, third] = await Promise.all([
        ana.send("PATCH", H(home, `/contacts/${contact.id}`), { phone: "982 333 333" }),
        ana.send("PATCH", H(home, `/contacts/${contact.id}`), { email: "nuevo@vet.example" }),
        ana.send("PATCH", H(home, `/contacts/${contact.id}`), { contactName: "Marta" }),
      ]);
      expect([first?.status, second?.status, third?.status]).toEqual([200, 200, 200]);
      const final = (await ana.get(H(home, `/contacts/${contact.id}`))).json;
      expect(final).toMatchObject({ phone: "982 333 333", email: "nuevo@vet.example", contactName: "Marta", name: "Clínica Veterinaria" });
      const row = await integrationDb().selectFrom("core_contact").select("searchText").where("id", "=", contact.id).executeTakeFirstOrThrow();
      expect(row.searchText).toBe("clinica veterinaria marta");
    }
  });

  // ------------------------------------------------------------------------- Lista

  it("RF-NUC-165 (b): por nombre sin distinguir mayúsculas ni tildes, búsqueda literal, filtro por tipo y archivados solo si se piden", async () => {
    const home = await newHome();
    await create(ana, home, { name: "beta Talleres", kinds: ["workshop"] });
    await create(ana, home, { name: "Álvaro Pérez", kinds: ["plumber", "electrician"], contactName: "Álvaro" });
    await create(ana, home, { name: "Clínica Ñandú", kinds: ["vetClinic"], isFavorite: true });
    const archived = await create(ana, home, { name: "Antiguo 100% taller_bueno", kinds: ["workshop"] });
    await ana.send("PATCH", H(home, `/contacts/${archived.id}`), { archived: true });

    expect(await namesIn(ana, home)).toEqual(["Álvaro Pérez", "beta Talleres", "Clínica Ñandú"]);
    expect(await namesIn(ana, home, "?includeArchived=true")).toEqual(["Álvaro Pérez", "Antiguo 100% taller_bueno", "beta Talleres", "Clínica Ñandú"]);
    expect(await namesIn(ana, home, "?q=NANDU")).toEqual(["Clínica Ñandú"]);
    expect(await namesIn(ana, home, "?q=perez")).toEqual(["Álvaro Pérez"]);
    expect(await namesIn(ana, home, "?q=taller")).toEqual(["beta Talleres"]);
    expect(await namesIn(ana, home, `?q=${encodeURIComponent("%")}`)).toEqual([]);
    expect(await namesIn(ana, home, `?q=${encodeURIComponent("100%")}&includeArchived=true`)).toEqual(["Antiguo 100% taller_bueno"]);
    expect(await namesIn(ana, home, `?q=${encodeURIComponent("r_b")}&includeArchived=true`)).toEqual(["Antiguo 100% taller_bueno"]);
    expect(await namesIn(ana, home, "?q=r_b")).toEqual([]);
    expect(await namesIn(ana, home, "?kind=workshop")).toEqual(["beta Talleres"]);
    expect(await namesIn(ana, home, "?kind=workshop&includeArchived=true")).toEqual(["Antiguo 100% taller_bueno", "beta Talleres"]);
    expect(await namesIn(ana, home, "?kind=electrician")).toEqual(["Álvaro Pérez"]);
    expect(await namesIn(ana, home, "?kind=insurer")).toEqual([]);
    expect((await list(ana, home)).items.find((item) => item.name === "Clínica Ñandú")?.isFavorite).toBe(true);
    expect((await ana.get(H(home, "/contacts?kind=dentist"))).status).toBe(400);
  });

  it("RF-NUC-165 (b): paginada por cursor, sin repetidos ni huecos", async () => {
    const home = await newHome();
    const names = ["Ana", "ana", "Bea", "Carlos", "Dora", "Elena", "Fermín"];
    for (const name of names) await create(ana, home, { name });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await list(ana, home, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);
    expect(pages).toBe(4);
    expect(new Set(seen).size).toBe(names.length);
    expect((await list(ana, home)).items.map((item) => item.id)).toEqual(seen);
  });

  // ------------------------------------------------------------------------- Permisos

  it("RF-NUC-165 (c): LIMITED lee y no escribe; MEMBER crea, edita y borra solo los suyos; ADMIN borra todos", async () => {
    const home = await fullHome();
    const byAna = await create(ana, home.id, { name: "De Ana" });

    expect((await list(eva, home.id)).items.map((item) => item.id)).toEqual([byAna.id]);
    expect((await eva.get(H(home.id, `/contacts/${byAna.id}`))).json).toMatchObject({ canUpdate: false, canDelete: false });
    expect((await eva.get(H(home.id, `/contacts/${byAna.id}/usages`))).status).toBe(200);
    expect((await eva.send("POST", H(home.id, "/contacts"), { name: "No", kinds: ["other"] })).status).toBe(403);
    expect((await eva.send("PATCH", H(home.id, `/contacts/${byAna.id}`), { name: "No" })).status).toBe(403);
    expect((await eva.send("DELETE", H(home.id, `/contacts/${byAna.id}`))).status).toBe(403);

    const byCarlos = await create(carlos, home.id, { name: "De Carlos" });
    expect(byCarlos).toMatchObject({ canUpdate: true, canDelete: true });
    expect((await carlos.get(H(home.id, `/contacts/${byAna.id}`))).json).toMatchObject({ canUpdate: true, canDelete: false });
    expect((await carlos.send("PATCH", H(home.id, `/contacts/${byAna.id}`), { notes: "Editado por Carlos" })).status).toBe(200);
    const forbidden = await carlos.send("DELETE", H(home.id, `/contacts/${byAna.id}`));
    expect(forbidden.status).toBe(403);
    expect(forbidden.json).toMatchObject({ code: "FORBIDDEN" });
    expect((await carlos.send("DELETE", H(home.id, `/contacts/${byCarlos.id}`))).json).toEqual({ id: byCarlos.id, removed: true });

    const another = await create(carlos, home.id, { name: "Otro de Carlos" });
    expect((await dani.get(H(home.id, `/contacts/${another.id}`))).json).toMatchObject({ canDelete: true });
    expect((await dani.send("DELETE", H(home.id, `/contacts/${another.id}`))).status).toBe(200);
    expect((await ana.send("DELETE", H(home.id, `/contacts/${byAna.id}`))).status).toBe(200);
    expect((await ana.get(H(home.id, `/contacts/${byAna.id}`))).status).toBe(404);
  });

  it("RF-NUC-165 (d): un contacto de otro hogar responde 404, igual que uno que no existe", async () => {
    const home = await newHome();
    const other = await newHome(berta);
    const foreign = await create(berta, other, { name: "De Berta" });
    for (const id of [foreign.id, "no-existe"]) {
      expect((await ana.get(H(home, `/contacts/${id}`))).status, id).toBe(404);
      expect((await ana.send("PATCH", H(home, `/contacts/${id}`), { name: "Mío" })).status, id).toBe(404);
      expect((await ana.send("DELETE", H(home, `/contacts/${id}`))).status, id).toBe(404);
      expect((await ana.get(H(home, `/contacts/${id}/usages`))).status, id).toBe(404);
    }
    // Ni por el hogar ajeno, del que no es miembro.
    expect((await ana.get(H(other, `/contacts/${foreign.id}`))).status).toBe(404);
    expect(await namesIn(ana, home)).toEqual([]);
    expect((await integrationDb().selectFrom("core_contact").select("name").where("id", "=", foreign.id).executeTakeFirstOrThrow()).name).toBe("De Berta");
  });

  it("RF-NUC-165 (d): un hogar ARCHIVED no admite escrituras (409) y se sigue leyendo", async () => {
    const home = await newHome();
    const contact = await create(ana, home);
    expect((await ana.send("POST", H(home, "/status"), { status: "ARCHIVED" })).status).toBe(200);
    for (const [method, url, body] of [
      ["POST", H(home, "/contacts"), { name: "Nuevo", kinds: ["other"] }],
      ["PATCH", H(home, `/contacts/${contact.id}`), { name: "Otro" }],
      ["DELETE", H(home, `/contacts/${contact.id}`), undefined],
    ] as const) {
      const reply = await ana.send(method, url, body);
      expect(reply.status, `${method} ${url}`).toBe(409);
      expect(reply.json).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE" });
    }
    expect((await list(ana, home)).items.map((item) => item.id)).toEqual([contact.id]);
    expect((await ana.get(H(home, `/contacts/${contact.id}`))).json).toMatchObject({ canUpdate: false, canDelete: false });
    expect((await ana.get(H(home, `/contacts/${contact.id}/usages`))).status).toBe(200);
  });

  // ------------------------------------------------------------------------- Actividad

  it("RF-NUC-165 (g): crear y borrar quedan en la actividad con el identificador; ni la actividad ni los eventos llevan datos personales", async () => {
    const home = await newHome();
    const contact = await create(ana, home, { name: "Veterinaria Secreta", contactName: "Doctora Oculta", ...SECRET });
    await ana.send("PATCH", H(home, `/contacts/${contact.id}`), { phone: "+34 611 222 333", notes: "Nota privada" });
    expect((await ana.send("DELETE", H(home, `/contacts/${contact.id}`))).status).toBe(200);

    const activity = await integrationDb().selectFrom("core_activity").selectAll().where("householdId", "=", home).where("event", "like", "core.contact.%").orderBy("createdAt").execute();
    expect(activity.map((row) => [row.event, row.refModule, row.refType, row.refId, row.summaryKey])).toEqual([
      ["core.contact.created", "core", "contact", contact.id, "core.activity.contact.created"],
      ["core.contact.deleted", "core", "contact", contact.id, "core.activity.contact.deleted"],
    ]);
    const outbox = await integrationDb().selectFrom("core_event_outbox").selectAll().where("householdId", "=", home).where("event", "like", "core.contact.%").orderBy("createdAt").execute();
    expect(outbox.map((row) => [row.event, row.payload])).toEqual([
      ["core.contact.created", { contactId: contact.id }],
      ["core.contact.updated", { contactId: contact.id }],
      ["core.contact.deleted", { contactId: contact.id }],
    ]);
    const written = JSON.stringify([activity, outbox]);
    for (const value of [...Object.values(SECRET), "+34 611 222 333", "Veterinaria Secreta", "Doctora Oculta", "Nota privada"]) expect(written, value).not.toContain(value);
  });

  // ------------------------------------------------------------------------- Usos

  it("RF-NUC-166 (d): los usos, agrupados por módulo y resueltos; solo de módulos activos a los que el miembro tiene acceso; el total, todos", async () => {
    const home = await fullHome();
    const contact = await create(ana, home.id, { name: "Taller Ruedas", kinds: ["workshop"] });
    const cars = [await vehicleIn(home.id, "León"), await vehicleIn(home.id, "Ibiza")];
    for (const id of cars) registerContactUsage(home.id, contact.id, { moduleId: "vehicles", entityType: "vehicle", entityId: id });
    registerContactUsage(home.id, contact.id, { moduleId: "pets", entityType: "pet", entityId: createId() });

    const full = await usagesOf(ana, home.id, contact.id);
    expect(full).toMatchObject({ totalCount: 3, incomplete: false });
    expect(full.groups.map((group) => group.moduleId)).toEqual(["vehicles"]);
    expect(full.groups[0]?.items.map((item) => [item.ref, item.title, item.href])).toEqual([
      [{ moduleId: "vehicles", entityType: "vehicle", entityId: cars[0] }, "León", `/h/${home.id}/vehicles/${cars[0]}`],
      [{ moduleId: "vehicles", entityType: "vehicle", entityId: cars[1] }, "Ibiza", `/h/${home.id}/vehicles/${cars[1]}`],
    ]);

    // Sin acceso de Carlos a Vehículos: cuenta, pero no lo ve.
    await setAccess(home.id, home.carlos, "vehicles", "NONE");
    expect(await usagesOf(carlos, home.id, contact.id)).toEqual({ totalCount: 3, incomplete: false, groups: [] });
    expect(groupIds(await usagesOf(eva, home.id, contact.id), "vehicles")).toEqual(cars);

    // Con el módulo desactivado: sigue contando y nadie lo ve.
    await setModule(home.id, "vehicles", false);
    expect(await usagesOf(ana, home.id, contact.id)).toEqual({ totalCount: 3, incomplete: false, groups: [] });
  });

  it("RF-NUC-166 (g): un módulo que falla al contar o al listar no impide ver el contacto: incomplete", async () => {
    const home = await newHome();
    const contact = await create(ana, home, { name: "Taller", kinds: ["workshop"] });
    const car = await vehicleIn(home);
    registerContactUsage(home, contact.id, { moduleId: "vehicles", entityType: "vehicle", entityId: car });
    registerContactUsage(home, contact.id, { moduleId: "pets", entityType: "pet", entityId: createId() });

    failContactUsage("pets", ["count", "list"]);
    const petsDown = await usagesOf(ana, home, contact.id);
    expect(petsDown).toMatchObject({ totalCount: 1, incomplete: true });
    expect(groupIds(petsDown, "vehicles")).toEqual([car]);

    failContactUsage("pets", []);
    failContactUsage("vehicles", ["list"]);
    expect(await usagesOf(ana, home, contact.id)).toEqual({ totalCount: 2, incomplete: true, groups: [] });
    expect((await ana.get(H(home, `/contacts/${contact.id}`))).status).toBe(200);
    expect((await namesIn(ana, home)).length).toBe(1);
  });

  it("RF-NUC-166 (e): los documentos que lo tienen como emisor cuentan; borrarlo deja vacías las referencias y conserva los documentos", async () => {
    const home = await newHome();
    const contact = await create(ana, home, { name: "Aseguradora", kinds: ["insurer"] });
    const documents = [await documentIssuedBy(home, contact.id), await documentIssuedBy(home, contact.id)];
    const car = await vehicleIn(home);
    registerContactUsage(home, contact.id, { moduleId: "vehicles", entityType: "vehicle", entityId: car });

    expect((await usagesOf(ana, home, contact.id)).totalCount).toBe(3);
    expect((await ana.send("DELETE", H(home, `/contacts/${contact.id}`))).status).toBe(200);
    const rows = await integrationDb().selectFrom("core_document").select(["id", "issuerContactId"]).where("id", "in", documents).execute();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.issuerContactId)).toEqual([null, null]);
  });

  it("RF-NUC-166 (d): los documentos emisores salen en el grupo core, resueltos", async () => {
    const home = await newHome();
    const contact = await create(ana, home, { name: "Aseguradora", kinds: ["insurer"] });
    const document = await documentIssuedBy(home, contact.id);
    const usages = await usagesOf(ana, home, contact.id);
    expect(usages).toMatchObject({ totalCount: 1, incomplete: false });
    expect(groupIds(usages, "core")).toEqual([document]);
  });

  // ------------------------------------------------------------------------- Para los módulos

  it("RF-NUC-166 (c): assertContact y getContacts solo ven los contactos del hogar (los archivados también)", async () => {
    const home = await newHome();
    const other = await newHome(berta);
    const mine = await create(ana, home, { name: "Mío", ...SECRET });
    const foreign = await create(berta, other, { name: "Ajeno" });
    await ana.send("PATCH", H(home, `/contacts/${mine.id}`), { archived: true });

    const ctx = await contextOf(ana, home);
    await expect(assertContact(ctx, mine.id)).resolves.toBeUndefined();
    await expect(assertContact(ctx, foreign.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(assertContact(ctx, "no-existe")).rejects.toBeInstanceOf(NotFoundError);
    const found = await getContacts(ctx, [mine.id, foreign.id, mine.id]);
    expect([...found.keys()]).toEqual([mine.id]);
    expect(found.get(mine.id)).toMatchObject({ name: "Mío", kinds: ["vetClinic"], phone: SECRET.phone, emergencyPhone: SECRET.emergencyPhone, archivedAt: expect.any(String) });
  });

  it("RF-NUC-164: core/contact se resuelve por su nombre, con la ruta de su ficha, sin subtítulo; los de otro hogar no", async () => {
    const home = await newHome();
    const other = await newHome(berta);
    const mine = await create(ana, home, { name: "Fontanero Luis", ...SECRET });
    const archived = await create(ana, home, { name: "Archivado" });
    await ana.send("PATCH", H(home, `/contacts/${archived.id}`), { archived: true });
    const foreign = await create(berta, other, { name: "Ajeno" });
    const refs = [mine.id, foreign.id, archived.id, "no-existe"].map((entityId) => ({ moduleId: "core", entityType: "contact", entityId }));
    const reply = await ana.send("POST", H(home, "/entities/resolve"), { refs });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.json?.["items"]).toEqual([
      { ref: refs[0], title: "Fontanero Luis", icon: "Contact", href: `/h/${home}/contacts/${mine.id}` },
      { ref: refs[2], title: "Archivado", icon: "Contact", href: `/h/${home}/contacts/${archived.id}` },
    ]);
  });
});
