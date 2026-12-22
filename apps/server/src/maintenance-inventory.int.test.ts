import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { hashPassword } from "@/core/auth";
import { loadEnv } from "@/core/config";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { holdHouseholdKey, holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { SYSTEM_TEMPLATES } from "@fogarr/module-maintenance/domain/system-templates";
import { seedMaintenance } from "@/modules/maintenance/seed";
import { createDefaultProperty } from "@/modules/maintenance/server/default-property";
import { onMemberLeft } from "@/modules/maintenance/server/member-events";
import { usableAsset, usableProperty } from "@/modules/maintenance/server/property-refs";
import { expiringWarranties, syncWarrantyReminders } from "@/modules/maintenance/server/warranty-reminders";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Inventario de Mantenimiento (viviendas, estancias, elementos y garantías; docs/spec/06-mantenimiento.md,
// apartados 3.1 a 3.3) por la API HTTP, contra PostgreSQL REAL. Cada prueba, en un hogar nuevo. Las
// tareas e intervenciones que hacen falta se siembran a mano: sus servicios tienen sus pruebas.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const PDF = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  json: Json;
  text: string;
}
interface User {
  id: string;
  name: string;
  cookie: string;
}

describe.skipIf(!integrationDatabaseAvailable())("mantenimiento: inventario (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let dataDir = "";
  let ip = 0;
  let passwordHash = "";
  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;
  let berta: User;

  async function request(method: string, url: string, user: User | null, body?: BodyInit, contentType?: string): Promise<Reply> {
    const headers: Record<string, string> = { origin: ORIGIN, "x-forwarded-for": `198.51.100.${(ip += 1) % 250}` };
    if (user) headers["cookie"] = user.cookie;
    if (contentType) headers["content-type"] = contentType;
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body }) });
    const text = await response.text();
    let json: Json = {};
    try {
      json = text ? (JSON.parse(text) as Json) : {};
    } catch {
      json = {};
    }
    return { status: response.status, json, text };
  }

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ip += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    return { id, name, cookie: String(response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))).split(";")[0] as string };
  }

  const today = () => todayIn("Europe/Madrid", new Date());
  const inDays = (days: number) => addToPlainDate(today(), { days });

  /** Un hogar con Ana (OWNER), Dani (ADMIN), Carlos (MEMBER) y Eva (LIMITED), y su vivienda por defecto. */
  class Home {
    constructor(
      readonly id: string,
      readonly property: string,
    ) {}
    url = (rest: string) => `/api/v1/households/${this.id}${rest}`;
    call = (user: User, method: string, rest: string, body?: Json) =>
      request(method, this.url(rest), user, ...(method === "GET" ? ([] as const) : ([JSON.stringify(body ?? {}), "application/json"] as const)));
    async ok(user: User, method: string, rest: string, body?: Json): Promise<Json> {
      const reply = await this.call(user, method, `/maintenance${rest}`, body);
      expect(reply.status, `${method} ${rest}: ${reply.text}`).toBeLessThan(300);
      return reply.json;
    }
    async fails(user: User, method: string, rest: string, body: Json | undefined, status: number, code?: string): Promise<Json> {
      const reply = await this.call(user, method, `/maintenance${rest}`, body);
      expect(reply.status, `${method} ${rest}: ${reply.text}`).toBe(status);
      if (code) expect(reply.json["code"]).toBe(code);
      return reply.json;
    }
    asset = (body: Json = {}, user = carlos) => this.ok(user, "POST", "/assets", { name: "Caldera", ...body });
    list = async (query = "", user = carlos) => {
      const page = await this.ok(user, "GET", `/assets${query}`);
      return { items: page["items"] as Json[], nextCursor: page["nextCursor"] as string | null };
    };
    names = async (query = "") => (await this.list(query)).items.map((item) => item["name"]);
    room = (body: Json, property = this.property) => this.ok(ana, "POST", `/properties/${property}/rooms`, body);
    properties = async (query = "") => (await this.ok(ana, "GET", `/properties${query}`))["items"] as Json[];
    ctx = async (user = ana): Promise<HouseholdContext> =>
      (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, this.id, { descriptors: registry.descriptors, disabledModules: [] })).ctx;
    async upload(user = carlos): Promise<string> {
      const form = new FormData();
      form.set("file", new File([PDF], "factura.pdf", { type: "application/pdf" }));
      const reply = await request("POST", this.url("/attachments"), user, form);
      expect(reply.status, reply.text).toBe(201);
      return String(reply.json["id"]);
    }
    async contact(name = "Climas Pérez"): Promise<string> {
      const reply = await this.call(ana, "POST", "/contacts", { name, kinds: ["hvac"], phone: "600000000" });
      expect(reply.status, reply.text).toBe(201);
      return String(reply.json["id"]);
    }
    async task(over: Json = {}): Promise<string> {
      const id = createId();
      await integrationDb()
        .insertInto("maintenance_task")
        .values({ id, householdId: this.id, propertyId: this.property, title: "Revisión", nextDueDate: inDays(10), anchorDate: inDays(10), seriesDate: inDays(10), ...over })
        .execute();
      return id;
    }
    async intervention(over: Json = {}): Promise<string> {
      const id = createId();
      await integrationDb().insertInto("maintenance_intervention").values({ id, householdId: this.id, propertyId: this.property, kind: "REPAIR", title: "Avería", performedOn: today(), ...over }).execute();
      return id;
    }
    links = (entityId: unknown) => integrationDb().selectFrom("core_attachment_link").select(["attachmentId", "role"]).where("refId", "=", String(entityId)).orderBy("position").execute();
    reminders = (entityId: unknown) => integrationDb().selectFrom("core_reminder").selectAll().where("householdId", "=", this.id).where("refId", "=", String(entityId)).execute();
    pending = async (entityId: unknown) => (await this.reminders(entityId)).filter((row) => row.status === "PENDING");
  }

  async function newHome(owner = ana): Promise<Home> {
    const reply = await request("POST", "/api/v1/households", owner, JSON.stringify({ name: "Piso de Lugo", type: "HOME" }), "application/json");
    expect(reply.status, reply.text).toBe(201);
    const id = String(reply.json["id"]);
    if (owner === ana) {
      for (const [user, role] of [[dani, "ADMIN"], [carlos, "MEMBER"], [eva, "LIMITED"]] as Array<[User, MemberRole]>) {
        await integrationDb().insertInto("core_member").values({ id: createId(), householdId: id, userId: user.id, displayName: user.name, role }).execute();
      }
    }
    const property = await integrationDb().selectFrom("maintenance_property").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
    return new Home(id, property.id);
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_inventory");
    dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-inventory-"));
    deps = await bootstrap(
      registry,
      loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789", FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_PUSH: "off", FOGARR_DATA_DIR: dataDir }),
    );
    app = createApp(deps);
    passwordHash = await hashPassword(PASSWORD);
    [ana, dani, carlos, eva, berta] = (await Promise.all(["Ana", "Dani", "Carlos", "Eva", "Berta"].map(createUser))) as [User, User, User, User, User];
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await integrationDb().deleteFrom("core_rate_limit").execute();
  });

  // ------------------------------------------------------------------- Viviendas y estancias

  it("RF-MAN-01 (a y b, sin c): el hogar nace con una vivienda por defecto con su nombre; reactivar el módulo no crea otra", async () => {
    const home = await newHome();
    expect(await home.properties()).toMatchObject([{ name: "Piso de Lugo", isDefault: true, isEmpty: true, rooms: [] }]);
    for (const enabled of [false, true]) expect((await home.call(ana, "PUT", "/modules/maintenance", { enabled })).status).toBe(200);
    expect(await home.properties()).toHaveLength(1);
  });

  it("RF-MAN-01 (a): dos creaciones a la vez dejan una sola, y un hogar antiguo sin ninguna la recibe al necesitarla", async () => {
    const home = await newHome();
    await integrationDb().deleteFrom("maintenance_property").where("householdId", "=", home.id).execute();
    await Promise.all(Array.from({ length: 4 }, async () => createDefaultProperty(await home.ctx())));
    expect(await home.properties()).toHaveLength(1);
    await integrationDb().deleteFrom("maintenance_property").where("householdId", "=", home.id).execute();
    const ctx = await home.ctx();
    const [first, second] = await Promise.all([0, 1].map(() => ctx.db.transaction((tx) => usableProperty(ctx, tx))));
    expect(first).toEqual(second);
    expect(await home.properties()).toMatchObject([{ id: first?.id, isDefault: true, name: "Piso de Lugo" }]);
  });

  it("RF-MAN-02 (a, c y e): segunda vivienda; siempre hay una por defecto entre las activas", async () => {
    const home = await newHome();
    const second = await home.ok(dani, "POST", "/properties", { name: "Casa del pueblo", kind: "SECOND_RESIDENCE" });
    expect(second).toMatchObject({ isDefault: false, kind: "SECOND_RESIDENCE", tenure: "OWNED", sortOrder: 1 });
    await home.fails(dani, "POST", `/properties/${home.property}/archive`, {}, 409, "DEFAULT_PROPERTY_REQUIRED");
    await home.fails(dani, "POST", `/properties/${home.property}/archive`, { newDefaultPropertyId: home.property }, 422);
    const archived = await home.ok(dani, "POST", `/properties/${home.property}/archive`, { newDefaultPropertyId: second["id"] });
    expect(archived).toMatchObject({ isDefault: false });
    expect(archived["archivedAt"]).not.toBeNull();
    expect((await home.properties()).map((row) => [row["id"], row["isDefault"]])).toEqual([[second["id"], true]]);
    expect(await home.properties("?includeArchived=true")).toHaveLength(2);
    await home.fails(dani, "POST", `/properties/${home.property}/set-default`, {}, 409, "PROPERTY_ARCHIVED");
    await home.fails(carlos, "POST", "/assets", { name: "Horno", propertyId: home.property }, 409, "PROPERTY_ARCHIVED");
    // La única activa no se puede archivar ni borrar.
    await home.fails(dani, "POST", `/properties/${String(second["id"])}/archive`, {}, 409, "DEFAULT_PROPERTY_REQUIRED");
    await home.fails(dani, "DELETE", `/properties/${String(second["id"])}`, {}, 409, "DEFAULT_PROPERTY_REQUIRED");
    expect(await home.ok(dani, "POST", `/properties/${home.property}/unarchive`)).toMatchObject({ archivedAt: null, isDefault: false });
    await home.ok(dani, "POST", `/properties/${home.property}/set-default`);
    expect((await home.properties()).filter((row) => row["isDefault"]).map((row) => row["id"])).toEqual([home.property]);
  });

  it("RF-MAN-02 (c): dos cambios simultáneos de vivienda por defecto dejan exactamente una", async () => {
    const home = await newHome();
    const ids = await Promise.all(["B", "C", "D"].map(async (name) => String((await home.ok(ana, "POST", "/properties", { name }))["id"])));
    await Promise.all([
      ...ids.map((id) => home.ok(ana, "POST", `/properties/${id}/set-default`)),
      home.ok(ana, "POST", `/properties/${home.property}/archive`, { newDefaultPropertyId: ids[0] }),
    ]);
    expect((await home.properties()).filter((row) => row["isDefault"])).toHaveLength(1);
  });

  it("RF-MAN-02 (d): una vivienda con un elemento, una tarea, una intervención, una incidencia o un contrato no se borra; vacía, sí, con sus estancias", async () => {
    const home = await newHome();
    const create = async () => String((await home.ok(ana, "POST", "/properties", { name: "Trastero", rooms: [{ name: "Fondo" }] }))["id"]);
    const [withAsset, withTask, withIntervention, empty] = await Promise.all([create(), create(), create(), create()]);
    const asset = await home.asset({ propertyId: withAsset });
    await home.ok(carlos, "POST", `/assets/${String(asset["id"])}/retire`, { retiredOn: today() });
    await home.task({ propertyId: withTask, status: "PAUSED" });
    await home.intervention({ propertyId: withIntervention });
    for (const id of [withAsset, withTask, withIntervention]) await home.fails(ana, "DELETE", `/properties/${id}`, {}, 409, "PROPERTY_NOT_EMPTY");
    // Con una incidencia o con un contrato, aunque esté de baja, tampoco.
    const [withIssue, withContract] = await Promise.all([create(), create()]);
    await integrationDb().insertInto("maintenance_issue").values({ id: createId(), householdId: home.id, propertyId: withIssue, title: "Gotera", status: "RESOLVED", resolvedOn: today() }).execute();
    const contract = await home.ok(carlos, "POST", "/contracts", { kind: "GAS", name: "Gas", propertyId: withContract });
    await home.ok(carlos, "POST", `/contracts/${String(contract["id"])}/end`, { endedOn: today() });
    for (const id of [withIssue, withContract]) {
      expect(await home.ok(ana, "GET", `/properties/${id}`)).toMatchObject({ isEmpty: false });
      await home.fails(ana, "DELETE", `/properties/${id}`, {}, 409, "PROPERTY_NOT_EMPTY");
    }
    expect(await home.ok(ana, "GET", `/properties/${empty}`)).toMatchObject({ isEmpty: true });
    expect(await home.ok(ana, "DELETE", `/properties/${empty}`)).toEqual({ id: empty, deleted: true });
    await home.fails(ana, "GET", `/properties/${empty}`, undefined, 404);
  });

  it("RF-MAN-04 (a): los datos de la vivienda son opcionales, se editan y se vacían", async () => {
    const home = await newHome();
    const url = `/properties/${home.property}`;
    expect(await home.ok(dani, "PATCH", url, { city: "Lugo", builtYear: 1984, surfaceM2: 90, tenure: "RENTED", country: "ES" })).toMatchObject({ city: "Lugo", builtYear: 1984, surfaceM2: 90, tenure: "RENTED", name: "Piso de Lugo" });
    expect(await home.ok(dani, "PATCH", url, { city: null })).toMatchObject({ city: null, builtYear: 1984 });
  });

  it("RF-MAN-03 (b, c y d): nombre único sin distinguir mayúsculas, orden, y borrar una estancia conserva sus elementos", async () => {
    const home = await newHome();
    const [kitchen, bath, garage] = await Promise.all([home.room({ name: "Cocina", kindKey: "kitchen" }), home.room({ name: "Baño", floor: 1 }), home.room({ name: "Garaje" })]);
    expect(kitchen).toMatchObject({ kindName: "Cocina", assetCount: 0 });
    await home.fails(ana, "POST", `/properties/${home.property}/rooms`, { name: "COCINA" }, 409, "ROOM_NAME_TAKEN");
    await home.fails(ana, "PATCH", `/rooms/${String(bath?.["id"])}`, { name: "cocina" }, 409, "ROOM_NAME_TAKEN");
    await home.fails(ana, "POST", `/properties/${home.property}/rooms`, { name: "Otra", kindKey: "inventada" }, 422);
    await home.fails(ana, "POST", "/properties", { name: "X", rooms: [{ name: "a" }, { name: "A" }] }, 409, "ROOM_NAME_TAKEN");
    expect(await home.properties()).toHaveLength(1);
    // El mismo nombre en otra vivienda, sí.
    const other = await home.ok(ana, "POST", "/properties", { name: "Otra", rooms: [{ name: "Cocina" }] });
    const foreignRoom = (other["rooms"] as Json[])[0]?.["id"];

    const order = `/properties/${home.property}/rooms/order`;
    await home.ok(ana, "PUT", order, { roomIds: [kitchen?.["id"], bath?.["id"], garage?.["id"]] });
    const reordered = (await home.ok(ana, "PUT", order, { roomIds: [garage?.["id"]] }))["items"] as Json[];
    expect(reordered.map((room) => room["name"])).toEqual(["Garaje", "Cocina", "Baño"]);
    await home.fails(ana, "PUT", order, { roomIds: [foreignRoom] }, 422);

    const asset = await home.asset({ roomId: kitchen?.["id"] });
    await home.fails(carlos, "POST", "/assets", { name: "Horno", roomId: foreignRoom }, 422);
    expect((await home.ok(ana, "GET", `/properties/${home.property}`))["rooms"]).toContainEqual(expect.objectContaining({ name: "Cocina", assetCount: 1 }));
    await home.ok(ana, "DELETE", `/rooms/${String(kitchen?.["id"])}`);
    expect(await home.ok(carlos, "GET", `/assets/${String(asset["id"])}`)).toMatchObject({ roomId: null, roomName: null });
  });

  // ----------------------------------------------------------------------------- Elementos

  it("RF-MAN-05 (a y b): basta el nombre: vivienda por defecto, categoría «other»; el tipo sale de la categoría", async () => {
    const home = await newHome();
    expect(await home.asset({ name: "Cosa" })).toMatchObject({ propertyId: home.property, roomId: null, categoryKey: "other", kind: "OTHER", status: "IN_USE", warranty: { status: "NONE", endDate: null } });
    const boiler = await home.asset({ categoryKey: "boiler" });
    expect(boiler).toMatchObject({ kind: "INSTALLATION", categoryName: "Caldera" });
    expect(await home.ok(carlos, "PATCH", `/assets/${String(boiler["id"])}`, { categoryKey: "tv" })).toMatchObject({ kind: "ELECTRONICS" });
    await home.fails(carlos, "POST", "/assets", { name: "Cosa", categoryKey: "inventada" }, 422);
  });

  it("RF-MAN-24 (b, en el servidor) y RF-MAN-05: el alta crea en el mismo paso las tareas aceptadas desde plantilla", async () => {
    await seedMaintenance({ db: integrationDb() } as Parameters<typeof seedMaintenance>[0]);
    const home = await newHome();
    const templateKey = SYSTEM_TEMPLATES[0]?.key ?? "";
    const asset = await home.asset({ scheduledTemplates: [{ templateKey, dueDate: inDays(40) }] });
    const [task] = asset["tasks"] as Json[];
    expect(task).toMatchObject({ nextDueDate: inDays(40), status: "ACTIVE", assetId: asset["id"] });
    expect(asset["nextTask"]).toMatchObject({ id: task?.["id"], dueDate: inDays(40) });
    // Una plantilla que no existe deshace también el alta.
    const reply = await home.call(carlos, "POST", "/maintenance/assets", { name: "Fantasma", scheduledTemplates: [{ templateKey: "inventada", dueDate: today() }] });
    expect([404, 422]).toContain(reply.status);
    expect(await home.names()).toEqual(["Caldera"]);
  });

  it("RF-MAN-06 (a, b y c) y RF-MAN-43 (b): ficha completa editable; el precio, solo con permiso de costes", async () => {
    const home = await newHome();
    const contactId = await home.contact();
    const fields = { brand: "Vaillant", model: "ecoTEC", serialNumber: "SN-1", purchaseDate: "2024-01-31", purchasePriceCents: 145_050, purchasedFrom: "Climas", installedOn: "2024-02-10", expectedLifeYears: 15, manualUrl: "https://ejemplo.test/m.pdf", notes: "En el lavadero", specs: [{ label: "Tamaño de filtro", value: "60×20" }] };
    const asset = await home.asset({ ...fields, contactId });
    const url = `/assets/${String(asset["id"])}`;
    expect(asset).toMatchObject({ ...fields, currency: "EUR", contact: { id: contactId, name: "Climas Pérez", phone: "600000000", archived: false } });
    expect(await home.ok(eva, "GET", url)).toMatchObject({ brand: "Vaillant", purchasePriceCents: null, costs: null });
    expect(await home.ok(carlos, "PATCH", url, { brand: null, specs: [] })).toMatchObject({ brand: null, model: "ecoTEC", specs: [], purchasePriceCents: 145_050 });
    await home.fails(carlos, "PATCH", url, { specs: Array.from({ length: 31 }, () => ({ label: "a", value: "b" })) }, 400);
  });

  it("RF-MAN-07 (b y d, sin a ni c): la primera foto es la miniatura; la factura va con su papel, y el cuerpo lleva el conjunto completo", async () => {
    const home = await newHome();
    const [photo, second, invoice] = [await home.upload(), await home.upload(), await home.upload()];
    const asset = await home.asset({ photoAttachmentIds: [photo, second], invoiceAttachmentIds: [invoice] });
    expect(await home.links(asset["id"])).toEqual([{ attachmentId: photo, role: "photo" }, { attachmentId: second, role: "photo" }, { attachmentId: invoice, role: "invoice" }]);
    expect((await home.list()).items).toMatchObject([{ photoAttachmentId: photo }]);
    const url = `/assets/${String(asset["id"])}`;
    expect(await home.ok(dani, "PATCH", url, { photoAttachmentIds: [second] })).toMatchObject({ photoAttachmentId: second });
    expect((await home.links(asset["id"])).map((link) => link.attachmentId)).toEqual([second, invoice]);
    await home.ok(dani, "PATCH", url, { notes: "sin tocar los adjuntos" });
    expect(await home.links(asset["id"])).toHaveLength(2);
    // De factura a foto: cambia de papel, no se pierde.
    await home.ok(dani, "PATCH", url, { photoAttachmentIds: [second, invoice], invoiceAttachmentIds: [] });
    expect(await home.links(asset["id"])).toEqual(expect.arrayContaining([{ attachmentId: second, role: "photo" }, { attachmentId: invoice, role: "photo" }]));
    expect(await home.links(asset["id"])).toHaveLength(2);
    // Un adjunto que no existe deshace el alta entera.
    await home.fails(carlos, "POST", "/assets", { name: "Fantasma", photoAttachmentIds: ["inventado"] }, 404);
    expect(await home.names()).toEqual(["Caldera"]);
  });

  it("RF-MAN-54: los ajustes completan los valores por defecto, los cambia solo un administrador y dos cambios a la vez no se pisan", async () => {
    const home = await newHome();
    expect(await home.ok(eva, "GET", "/settings")).toEqual({ taskLeadTimes: [10_080, 1_440], warrantyLeadTimes: [43_200], contractLeadTimes: [43_200, 10_080], legalWarrantyMonths: 36, warrantySoonDays: 30 });
    await home.fails(carlos, "PUT", "/settings", { legalWarrantyMonths: 0 }, 403);
    await home.fails(dani, "PUT", "/settings", { taskLeadTimes: [90] }, 400);
    await Promise.all([home.ok(dani, "PUT", "/settings", { legalWarrantyMonths: 24 }), home.ok(dani, "PUT", "/settings", { warrantySoonDays: 60 })]);
    expect(await home.ok(eva, "GET", "/settings")).toMatchObject({ legalWarrantyMonths: 24, warrantySoonDays: 60 });
  });

  it("RF-MAN-08 (a y b): retirar pausa las tareas, cancela los avisos y lo saca del listado; se puede volver a usar", async () => {
    const home = await newHome();
    const asset = await home.asset({ warranty: { startDate: today(), endDate: inDays(100) } });
    const id = String(asset["id"]);
    const warrantyId = (asset["warranties"] as Json[])[0]?.["id"];
    const task = await home.task({ assetId: id });
    expect(await home.pending(warrantyId)).toHaveLength(1);
    expect(await home.ok(carlos, "POST", `/assets/${id}/retire`, { retiredOn: today(), reason: "Se rompió" })).toMatchObject({ status: "RETIRED", retiredOn: today(), retiredReason: "Se rompió" });
    const statusOf = async () => (await integrationDb().selectFrom("maintenance_task").select("status").where("id", "=", task).executeTakeFirstOrThrow()).status;
    expect(await statusOf()).toBe("PAUSED");
    expect(await home.pending(warrantyId)).toHaveLength(0);
    expect(await home.names()).toEqual([]);
    expect(await home.names("?status=RETIRED")).toEqual(["Caldera"]);

    await home.fails(carlos, "POST", `/assets/${id}/retire`, { retiredOn: today() }, 409, "ASSET_RETIRED");
    await home.fails(carlos, "POST", `/assets/${id}/warranties`, { startDate: today(), endDate: inDays(9) }, 409, "ASSET_RETIRED");
    const room = await home.room({ name: "Cocina" });
    await home.fails(carlos, "PATCH", `/assets/${id}`, { roomId: room["id"] }, 409, "ASSET_RETIRED");
    expect(await home.ok(carlos, "PATCH", `/assets/${id}`, { notes: "Vendida" })).toMatchObject({ status: "RETIRED", notes: "Vendida" });

    expect(await home.ok(carlos, "PATCH", `/assets/${id}`, { status: "IN_USE", roomId: room["id"] })).toMatchObject({ status: "IN_USE", retiredOn: null, retiredReason: null, roomName: "Cocina" });
    expect(await home.pending(warrantyId)).toHaveLength(1);
    expect(await statusOf()).toBe("PAUSED");
  });

  it("RF-MAN-08 (a): retirar espera a quien ya está usando el elemento, y quien llega después lo ve retirado", async () => {
    const home = await newHome();
    const id = String((await home.asset())["id"]);
    const held = await holdInTransaction((trx) => trx.selectFrom("maintenance_asset").select("id").where("id", "=", id).forKeyShare().execute());
    const retiring = home.ok(carlos, "POST", `/assets/${id}/retire`, { retiredOn: today() });
    await waitForLockWaiters(1);
    await held.release();
    await retiring;
    const ctx = await home.ctx();
    await expect(ctx.db.transaction((tx) => usableAsset(ctx, tx, id))).rejects.toMatchObject({ code: "ASSET_RETIRED" });
    expect(await ctx.db.transaction((tx) => usableAsset(ctx, tx, id, { allowRetired: true }))).toMatchObject({ id, propertyId: home.property });
  });

  it("RF-MAN-09 (a): el listado trae estancia, garantía y próxima tarea", async () => {
    const home = await newHome();
    const room = await home.room({ name: "Cocina" });
    const asset = await home.asset({ roomId: room["id"], warranty: { startDate: today(), endDate: inDays(200) } });
    const task = await home.task({ assetId: asset["id"], nextDueDate: inDays(-1) });
    await home.task({ assetId: asset["id"], title: "Otra", nextDueDate: inDays(30) });
    expect((await home.list("", eva)).items).toMatchObject([
      { roomName: "Cocina", propertyName: "Piso de Lugo", warranty: { status: "ACTIVE", endDate: inDays(200) }, nextTask: { id: task, title: "Revisión", overdue: true }, photoAttachmentId: null },
    ]);
  });

  it("RF-MAN-09 (b): busca en nombre, marca, modelo y número de serie sin tildes ni mayúsculas, y los comodines son texto", async () => {
    const home = await newHome();
    const id = String((await home.asset({ name: "Frigorífico", brand: "Öko", serialNumber: "AB_100%" }))["id"]);
    await home.asset({ name: "Lavadora", serialNumber: "ABX1000" });
    for (const q of ["frigorifico", "ÖKO", "ab_100", "100%", "%"]) expect(await home.names(`?q=${encodeURIComponent(q)}`), q).toEqual(["Frigorífico"]);
    expect(await home.names("?q=inexistente")).toEqual([]);
    await home.ok(carlos, "PATCH", `/assets/${id}`, { model: "Nórdico" });
    expect(await home.names("?q=nordico")).toEqual(["Frigorífico"]);
  });

  it("RF-MAN-09 (c): pagina por cursor en cada orden sin repetir ni saltarse nada; sin estancia, al final", async () => {
    const home = await newHome();
    const first = await home.room({ name: "Zaguán" });
    const second = await home.room({ name: "Aseo" });
    for (const [name, roomId, categoryKey] of [["b", null, "tv"], ["Á", second["id"], "boiler"], ["c", first["id"], "tv"], ["a", first["id"], "oven"], ["a", null, "boiler"], ["d", second["id"], "oven"]] as const) {
      await home.asset({ name, roomId, categoryKey });
    }
    const walk = async (sort: string) => {
      const seen: Json[] = [];
      let cursor: string | null = null;
      do {
        const page = await home.list(`?limit=2&sort=${sort}${cursor ? `&cursor=${cursor}` : ""}`);
        seen.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      expect(new Set(seen.map((item) => item["id"])).size).toBe(6);
      return seen;
    };
    expect((await walk("name")).map((item) => String(item["name"]).toLowerCase().replace("á", "a"))).toEqual(["a", "a", "a", "b", "c", "d"]);
    expect((await walk("room")).map((item) => [item["roomName"], item["name"]])).toEqual([["Zaguán", "a"], ["Zaguán", "c"], ["Aseo", "Á"], ["Aseo", "d"], [null, "a"], [null, "b"]]);
    expect((await walk("category")).map((item) => item["categoryKey"])).toEqual(["boiler", "boiler", "oven", "oven", "tv", "tv"]);
    expect(await home.names(`?roomId=${String(first["id"])}`)).toEqual(["a", "c"]);
    expect(await home.names("?categoryKey=tv")).toEqual(["b", "c"]);
    // Un cursor de otro hogar no encuentra nada.
    const other = await newHome();
    const foreign = await other.asset();
    expect(await home.names(`?cursor=${String(foreign["id"])}`)).toEqual([]);
  });

  it("RF-MAN-10 (a, sin incidencias): mover de vivienda lleva tareas y garantías; las intervenciones conservan la suya", async () => {
    const home = await newHome();
    const room = await home.room({ name: "Cocina" });
    const other = await home.ok(ana, "POST", "/properties", { name: "Pueblo", rooms: [{ name: "Bodega" }] });
    const otherId = String(other["id"]);
    const cellar = (other["rooms"] as Json[])[0]?.["id"];
    const asset = await home.asset({ roomId: room["id"] });
    const url = `/assets/${String(asset["id"])}`;
    const task = await home.task({ assetId: asset["id"], roomId: room["id"] });
    const intervention = await home.intervention({ assetId: asset["id"] });
    await home.fails(carlos, "PATCH", url, { propertyId: otherId, roomId: room["id"] }, 422);
    expect(await home.ok(carlos, "PATCH", url, { propertyId: otherId })).toMatchObject({ propertyId: otherId, propertyName: "Pueblo", roomId: null });
    expect(await integrationDb().selectFrom("maintenance_task").select(["propertyId", "roomId"]).where("id", "=", task).executeTakeFirst()).toEqual({ propertyId: otherId, roomId: null });
    expect(await integrationDb().selectFrom("maintenance_intervention").select("propertyId").where("id", "=", intervention).executeTakeFirst()).toEqual({ propertyId: home.property });
    expect(await home.ok(carlos, "PATCH", url, { roomId: cellar })).toMatchObject({ roomName: "Bodega" });
    await home.ok(ana, "POST", `/properties/${otherId}/archive`);
    // Lo de una vivienda archivada solo sale pidiéndola; llevarlo a otra lo devuelve.
    expect(await home.names()).toEqual([]);
    expect(await home.names(`?propertyId=${otherId}`)).toEqual(["Caldera"]);
    await home.ok(carlos, "PATCH", url, { propertyId: home.property });
    await home.fails(carlos, "PATCH", url, { propertyId: otherId }, 409, "PROPERTY_ARCHIVED");
  });

  it("RF-MAN-10 (b): duplicar copia la ficha sin número de serie, adjuntos, garantías, tareas ni historial", async () => {
    const home = await newHome();
    const asset = await home.asset({ brand: "Balay", serialNumber: "SN", specs: [{ label: "a", value: "b" }], photoAttachmentIds: [await home.upload()], warranty: { startDate: today(), endDate: inDays(9) } });
    await home.task({ assetId: asset["id"] });
    await home.intervention({ assetId: asset["id"] });
    const copy = await home.ok(carlos, "POST", `/assets/${String(asset["id"])}/duplicate`);
    expect(copy).toMatchObject({ name: "Caldera", brand: "Balay", specs: [{ label: "a", value: "b" }], serialNumber: null, photoAttachmentId: null, warranties: [], tasks: [], hasHistory: false, replaces: null });
    expect(copy["id"]).not.toBe(asset["id"]);
    expect(await home.names("?q=SN")).toEqual(["Caldera"]);
  });

  it("RF-MAN-11 (a y b): sustituir hereda estancia y categoría, copia las tareas periódicas si se pide y enlaza los dos", async () => {
    const home = await newHome();
    const room = await home.room({ name: "Cocina" });
    const old = await home.asset({ roomId: room["id"], categoryKey: "boiler" });
    const oldId = String(old["id"]);
    const yearly = { recurrenceUnit: "YEAR", recurrenceEvery: 1, recurrenceAnchor: "DUE" };
    const periodic = await home.task({ assetId: oldId, title: "Revisión anual", ...yearly });
    await home.task({ assetId: oldId, title: "Puntual" });
    const next = await home.ok(carlos, "POST", `/assets/${oldId}/replace`, { retiredOn: today(), reason: "Vieja", newAsset: { name: "Caldera nueva" }, copyTasks: true });
    expect(next).toMatchObject({ name: "Caldera nueva", roomName: "Cocina", categoryKey: "boiler", replaces: { id: oldId, name: "Caldera" }, replacedBy: null });
    expect((next["tasks"] as Json[]).map((task) => [task["title"], task["status"]])).toEqual([["Revisión anual", "ACTIVE"]]);
    expect(await home.ok(carlos, "GET", `/assets/${oldId}`)).toMatchObject({ status: "RETIRED", replacedBy: { id: next["id"], name: "Caldera nueva" } });
    expect((await integrationDb().selectFrom("maintenance_task").select("status").where("id", "=", periodic).executeTakeFirstOrThrow()).status).toBe("PAUSED");
    await home.fails(carlos, "POST", `/assets/${oldId}/replace`, { retiredOn: today(), newAsset: { name: "Otra" }, copyTasks: false }, 409, "ASSET_RETIRED");
    // De vuelta en uso ya no está sustituido, y se puede sustituir otra vez.
    expect(await home.ok(carlos, "PATCH", `/assets/${oldId}`, { status: "STORED" })).toMatchObject({ replacedBy: null });
    expect(await home.ok(carlos, "POST", `/assets/${oldId}/replace`, { retiredOn: today(), newAsset: { name: "Tercera" }, copyTasks: false })).toMatchObject({ tasks: [], replaces: { id: oldId } });
  });

  it("RF-MAN-12 (a y b): con intervenciones no se borra; sin ellas se lleva garantías, tareas, avisos, adjuntos y documentos", async () => {
    const home = await newHome();
    const withHistory = await home.asset({ name: "Con historial" });
    await home.intervention({ assetId: withHistory["id"] });
    await home.fails(dani, "DELETE", `/assets/${String(withHistory["id"])}`, {}, 409, "ASSET_HAS_HISTORY");

    const [photo, certificate] = [await home.upload(), await home.upload()];
    const asset = await home.asset({ photoAttachmentIds: [photo], warranty: { startDate: today(), endDate: inDays(50), attachmentIds: [certificate] } });
    const id = String(asset["id"]);
    const warrantyId = (asset["warranties"] as Json[])[0]?.["id"];
    const task = await home.task({ assetId: id });
    const document = await home.call(ana, "POST", "/documents", { title: "Manual", kind: "manual", subject: { moduleId: "maintenance", entityType: "asset", entityId: id } });
    expect(document.status, document.text).toBe(201);
    await home.fails(carlos, "DELETE", `/assets/${id}`, {}, 403);
    expect(await home.ok(dani, "DELETE", `/assets/${id}`)).toEqual({ id, deleted: true });
    await home.fails(dani, "GET", `/assets/${id}`, undefined, 404);
    await home.fails(dani, "GET", `/warranties/${String(warrantyId)}`, undefined, 404);
    expect(await integrationDb().selectFrom("maintenance_task").select("id").where("id", "=", task).execute()).toEqual([]);
    expect(await home.links(id)).toEqual([]);
    expect(await home.links(warrantyId)).toEqual([]);
    expect(await home.pending(warrantyId)).toEqual([]);
    expect(await home.pending(task)).toEqual([]);
    expect((await home.call(ana, "GET", `/documents/${String(document.json["id"])}`)).status).toBe(404);
  });

  // ----------------------------------------------------------------------------- Garantías

  it("RF-MAN-13 (b y c, sin la propuesta de a): varias garantías con su certificado; el fin no puede ser anterior al inicio", async () => {
    const home = await newHome();
    const id = String((await home.asset())["id"]);
    const file = await home.upload();
    const url = `/assets/${id}/warranties`;
    await home.fails(carlos, "POST", url, { startDate: inDays(1), endDate: today() }, 422);
    const legal = await home.ok(carlos, "POST", url, { startDate: today(), endDate: today() });
    expect(legal).toMatchObject({ assetId: id, kind: "LEGAL", status: "EXPIRING" });
    const extended = await home.ok(carlos, "POST", url, { kind: "EXTENDED", startDate: today(), endDate: inDays(400), reference: "R-1", attachmentIds: [file] });
    expect(await home.links(extended["id"])).toEqual([{ attachmentId: file, role: "document" }]);
    await home.fails(carlos, "PATCH", `/warranties/${String(extended["id"])}`, { endDate: inDays(-1) }, 422);
    expect(((await home.ok(carlos, "GET", `/assets/${id}`))["warranties"] as Json[]).map((row) => row["id"])).toEqual([extended["id"], legal["id"]]);
    expect(await home.ok(carlos, "DELETE", `/warranties/${String(extended["id"])}`)).toEqual({ id: extended["id"], deleted: true });
    expect(await home.links(extended["id"])).toEqual([]);
  });

  it("RF-MAN-14 (a, b y c): el estado sale de la que termina más tarde, con los días del ajuste", async () => {
    const home = await newHome();
    const id = String((await home.asset())["id"]);
    const statusOf = async () => ((await home.list()).items as Array<{ warranty: { status: string } }>)[0]?.warranty.status;
    expect(await statusOf()).toBe("NONE");
    const add = (endDate: string) => home.ok(carlos, "POST", `/assets/${id}/warranties`, { startDate: inDays(-900), endDate });
    await add(inDays(-1));
    expect(await statusOf()).toBe("EXPIRED");
    await add(inDays(30));
    expect(await statusOf()).toBe("EXPIRING");
    await home.ok(ana, "PUT", "/settings", { warrantySoonDays: 29 });
    expect(await statusOf()).toBe("ACTIVE");
  });

  it("RF-MAN-15 (a, b y c): un aviso por garantía vigente, sin asignados; cambiar el fin mueve el mismo y borrarla lo cancela", async () => {
    const home = await newHome();
    const asset = await home.asset({ warranty: { startDate: today(), endDate: today() } });
    const id = String(asset["id"]);
    const warrantyId = String((asset["warranties"] as Json[])[0]?.["id"]);
    const [reminder] = await home.pending(warrantyId);
    expect(reminder).toMatchObject({ kind: "maintenance.warranty", dedupeKey: `maintenance:warranty:${warrantyId}`, dueDate: today(), leadTimes: [43_200], titleKey: "maintenance.reminder.warranty", titleParams: { asset: "Caldera" }, recurrence: null });
    expect(await integrationDb().selectFrom("core_reminder_assignee").selectAll().where("reminderId", "=", String(reminder?.id)).execute()).toEqual([]);

    await home.ok(carlos, "PATCH", `/warranties/${warrantyId}`, { endDate: inDays(90) });
    await home.ok(carlos, "PATCH", `/assets/${id}`, { name: "Caldera vieja" });
    expect(await home.pending(warrantyId)).toMatchObject([{ id: reminder?.id, dueDate: inDays(90), titleParams: { asset: "Caldera vieja" } }]);

    const past = await home.ok(carlos, "POST", `/assets/${id}/warranties`, { startDate: inDays(-9), endDate: inDays(-1) });
    expect(await home.reminders(past["id"])).toEqual([]);
    // Pasada la fecha, la reconciliación retira el aviso.
    const ctx = await home.ctx();
    const later = { householdId: home.id, db: ctx.db, actor: { kind: "system" as const, memberId: null }, now: new Date(Date.now() + 100 * 86_400_000) };
    await syncWarrantyReminders({ ...later, now: new Date() }, "all");
    expect(await home.pending(warrantyId)).toHaveLength(1);
    await syncWarrantyReminders(later, "all");
    expect(await home.pending(warrantyId)).toHaveLength(0);
    await syncWarrantyReminders({ ...later, now: new Date() }, "all");
    await home.ok(carlos, "DELETE", `/warranties/${warrantyId}`);
    expect(await home.pending(warrantyId)).toHaveLength(0);
  });

  it("RF-MAN-02 (e) y RF-MAN-15: archivar la vivienda cancela los avisos de garantía y recuperarla los rehace", async () => {
    const home = await newHome();
    const other = String((await home.ok(ana, "POST", "/properties", { name: "Pueblo" }))["id"]);
    const asset = await home.asset({ propertyId: other, warranty: { startDate: today(), endDate: inDays(20) } });
    const warrantyId = (asset["warranties"] as Json[])[0]?.["id"];
    const ctx = await home.ctx();
    const expiring = () => expiringWarranties(ctx, { until: inDays(30), limit: 5 });
    expect(await expiring()).toEqual({ items: [{ id: warrantyId, assetId: asset["id"], assetName: "Caldera", endDate: inDays(20) }], total: 1 });
    expect(await expiringWarranties(ctx, { propertyId: home.property, until: inDays(30), limit: 5 })).toEqual({ items: [], total: 0 });
    await home.ok(ana, "POST", `/properties/${other}/archive`);
    expect(await home.pending(warrantyId)).toHaveLength(0);
    expect((await expiring()).total).toBe(0);
    await home.ok(ana, "POST", `/properties/${other}/unarchive`);
    expect(await home.pending(warrantyId)).toHaveLength(1);
  });

  it("RF-MAN-04 (b) y RF-MAN-17 (b, en parte): los documentos del archivador siguen a su vivienda y a su elemento", async () => {
    const home = await newHome();
    const other = String((await home.ok(ana, "POST", "/properties", { name: "Pueblo" }))["id"]);
    const asset = String((await home.asset())["id"]);
    const documentOf = async (entityType: string, entityId: string) => {
      const reply = await home.call(ana, "POST", "/documents", { title: `Papel de ${entityType}`, kind: "manual", subject: { moduleId: "maintenance", entityType, entityId } });
      expect(reply.status, reply.text).toBe(201);
      return String(reply.json["id"]);
    };
    const [deed, manual] = [await documentOf("property", other), await documentOf("asset", asset)];
    const archivedOf = async (id: string) => (await home.call(ana, "GET", `/documents/${id}`)).json["archivedAt"] !== null;
    const listed = await home.call(ana, "GET", "/documents?moduleId=maintenance");
    for (const title of ["Papel de property", "Papel de asset"]) expect(listed.text).toContain(title);
    await home.ok(ana, "POST", `/properties/${other}/archive`);
    await home.ok(carlos, "POST", `/assets/${asset}/retire`, { retiredOn: today() });
    expect([await archivedOf(deed), await archivedOf(manual)]).toEqual([true, true]);
    await home.ok(ana, "POST", `/properties/${other}/unarchive`);
    await home.ok(carlos, "PATCH", `/assets/${asset}`, { status: "IN_USE" });
    expect([await archivedOf(deed), await archivedOf(manual)]).toEqual([false, false]);
    await home.ok(ana, "DELETE", `/properties/${other}`);
    expect((await home.call(ana, "GET", `/documents/${deed}`)).status).toBe(404);
  });

  describe("RF-NUC-167 (e, a la vez): un documento nunca se queda sin su entidad", () => {
    const documentsOf = (id: string) => integrationDb().selectFrom("core_document").select("id").where("subjectId", "=", id).execute();
    async function start() {
      const home = await newHome();
      const property = String((await home.ok(ana, "POST", "/properties", { name: "Pueblo" }))["id"]);
      const create = (body: Json) => home.call(ana, "POST", "/documents", { title: "Escritura", kind: "deed", expiresOn: inDays(90), subject: { moduleId: "maintenance", entityType: "property", entityId: property }, ...body });
      return { home, property, create };
    }

    it("si la entidad se borra mientras se crea, la creación responde 404", async () => {
      const { home, property, create } = await start();
      const contactId = await home.contact();
      // La creación ya ha comprobado la vivienda y espera a su emisor.
      const held = await holdInTransaction((trx) => trx.selectFrom("core_contact").select("id").where("id", "=", contactId).forUpdate().execute());
      const creating = create({ issuerContactId: contactId });
      try {
        await waitForLockWaiters(1);
        await home.ok(ana, "DELETE", `/properties/${property}`);
      } finally {
        await held.release();
      }
      expect((await creating).status).toBe(404);
      expect(await documentsOf(property)).toEqual([]);
    });

    it("si ya se está creando, el borrado de la entidad lo espera y se lo lleva", async () => {
      const { home, property, create } = await start();
      const file = await home.upload(ana);
      const held = await holdInTransaction((trx) => trx.selectFrom("core_attachment").select("id").where("id", "=", file).forUpdate().execute());
      const replies: Array<Promise<Reply>> = [];
      try {
        // El documento está escrito, sin confirmar, y espera a enlazar su fichero.
        replies.push(create({ attachmentIds: [file] }));
        await waitForLockWaiters(1);
        const removing = home.call(ana, "DELETE", `/maintenance/properties/${property}`);
        replies.push(removing);
        await Promise.race([removing, waitForLockWaiters(2)]);
      } finally {
        await held.release();
      }
      const [created, removed] = await Promise.all(replies);
      expect(removed?.status, removed?.text).toBe(200);
      // Creado y borrado enseguida: al volver a leerlo para la respuesta puede no estar ya.
      expect([201, 404]).toContain(created?.status);
      expect(await documentsOf(property)).toEqual([]);
      expect(await integrationDb().selectFrom("core_reminder").select("id").where("householdId", "=", home.id).where("refType", "=", "document").where("status", "=", "PENDING").execute()).toEqual([]);
      expect(await integrationDb().selectFrom("core_attachment_link").select("id").where("attachmentId", "=", file).execute()).toEqual([]);
    });

    it.each(["PATCH", "DELETE"])("borrar un elemento con tareas a la vez que se cambia o se borra uno de sus documentos (%s) no los bloquea entre sí", async (method) => {
      const home = await newHome();
      const asset = String((await home.asset())["id"]);
      await home.task({ assetId: asset });
      const document = await home.call(ana, "POST", "/documents", { title: "Manual", kind: "manual", expiresOn: inDays(90), subject: { moduleId: "maintenance", entityType: "asset", entityId: asset } });
      expect(document.status, document.text).toBe(201);
      const held = await holdHouseholdKey(home.id, "core.reminder");
      const replies: Array<Promise<Reply>> = [];
      try {
        // Los dos esperan la clave de los recordatorios; el borrado del elemento, primero.
        replies.push(home.call(ana, "DELETE", `/maintenance/assets/${asset}`));
        await waitForLockWaiters(1);
        replies.push(home.call(ana, method, `/documents/${String(document.json["id"])}`, method === "PATCH" ? { expiresOn: inDays(120) } : {}));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      const [removed, changed] = await Promise.all(replies);
      expect(removed?.status, removed?.text).toBe(200);
      expect(changed?.status, changed?.text).toBe(404);
      expect(await documentsOf(asset)).toEqual([]);
    });

    /** Carlos sale: el evento de su baja, ejecutado aquí como lo haría el trabajo. */
    async function carlosLeaves(home: Home): Promise<{ id: string; deliver: () => Promise<void> }> {
      const { id } = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", home.id).where("userId", "=", carlos.id).executeTakeFirstOrThrow();
      const { db } = await home.ctx();
      const deliver = async () => {
        await integrationDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", id).execute();
        await onMemberLeft({ id: createId(), event: "core.member.left", payload: { memberId: id }, actor: { kind: "system", memberId: null }, occurredAt: new Date(), householdId: home.id, db, now: new Date() });
      };
      return { id, deliver };
    }
    /** Lanza primero la petición y después la baja, las dos esperando a la clave de los recordatorios. */
    async function cross(home: Home, request: () => Promise<Reply>, deliver: () => Promise<void>): Promise<Reply> {
      const held = await holdHouseholdKey(home.id, "core.reminder");
      const running: [Promise<Reply>, Promise<void>?] = [request()];
      try {
        await waitForLockWaiters(1);
        running[1] = deliver();
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      const [reply] = await Promise.all(running);
      return reply;
    }

    it.each(["archive", "unarchive"])("archivar o recuperar una vivienda (%s) no se bloquea con la baja de quien tiene una de sus tareas", async (action) => {
      const { home, property } = await start();
      if (action === "unarchive") await home.ok(ana, "POST", `/properties/${property}/archive`);
      const task = await home.task({ propertyId: property, assigneeMode: "FIXED" });
      const { id: memberId, deliver } = await carlosLeaves(home);
      await integrationDb().insertInto("maintenance_task_assignee").values({ id: createId(), householdId: home.id, taskId: task, memberId }).execute();
      const reply = await cross(home, () => home.call(ana, "POST", `/maintenance/properties/${property}/${action}`), deliver);
      // Recuperarla antes de que se procese la baja se rechaza (422): la tarea aún es de quien ha salido.
      expect(reply.status, reply.text).toBe(action === "archive" ? 200 : 422);
      expect(await integrationDb().selectFrom("maintenance_task_assignee").select("memberId").where("taskId", "=", task).execute()).toEqual([]);
    });

    it("recuperar un elemento retirado y moverlo no se bloquea con la baja de quien tiene una de sus incidencias", async () => {
      const { home, property } = await start();
      const asset = String((await home.asset())["id"]);
      const { id: memberId, deliver } = await carlosLeaves(home);
      const issue = await home.ok(ana, "POST", "/issues", { title: "Gotea", assetId: asset, assignedToMemberId: memberId, appointmentAt: new Date(Date.now() + 5 * 86_400_000).toISOString() });
      await home.ok(ana, "POST", `/assets/${asset}/retire`, { retiredOn: today() });
      const reply = await cross(home, () => home.call(ana, "PATCH", `/maintenance/assets/${asset}`, { status: "IN_USE", propertyId: property }), deliver);
      expect(reply.status, reply.text).toBe(200);
      expect(await integrationDb().selectFrom("maintenance_issue").select(["propertyId", "assignedToMemberId"]).where("id", "=", String(issue["id"])).execute()).toEqual([{ propertyId: property, assignedToMemberId: null }]);
    });
  });

  // -------------------------------------------------------------- Contactos, permisos, hogares

  it("RF-MAN-43 (c y d, sin incidencias ni contratos): el contacto es del hogar; se cuentan sus usos y borrarlo deja el enlace vacío", async () => {
    const home = await newHome();
    const other = await newHome();
    await home.fails(carlos, "POST", "/assets", { name: "X", contactId: await other.contact() }, 404);
    const contactId = await home.contact();
    const asset = await home.asset({ contactId, warranty: { startDate: today(), endDate: inDays(9), contactId } });
    const id = String(asset["id"]);
    const task = await home.task({ contactId });
    const intervention = await home.intervention({ contactId });
    const usages = await home.call(ana, "GET", `/contacts/${contactId}/usages`);
    expect(usages.json).toMatchObject({ totalCount: 4, incomplete: false });
    const items = (usages.json["groups"] as Json[]).flatMap((group) => group["items"]) as Array<{ ref: { entityId: string }; href: string }>;
    const warrantyId = (asset["warranties"] as Json[])[0]?.["id"];
    expect(items.map((item) => item.ref.entityId).sort()).toEqual([id, warrantyId, task, intervention].map(String).sort());
    expect(items.find((item) => item.ref.entityId === warrantyId)?.href).toBe(`/h/${home.id}/maintenance/assets/${id}`);

    expect((await home.call(ana, "PATCH", `/contacts/${contactId}`, { archived: true })).status).toBe(200);
    expect(await home.ok(carlos, "GET", `/assets/${id}`)).toMatchObject({ contact: { archived: true } });
    expect((await home.call(ana, "DELETE", `/contacts/${contactId}`)).status).toBe(200);
    expect(await home.ok(carlos, "GET", `/assets/${id}`)).toMatchObject({ contactId: null, contact: null, warranties: [{ contactId: null }] });
  });

  it("RF-MAN-02, RF-MAN-05 y RF-MAN-13 (permisos): LIMITED solo lee; MEMBER lleva el inventario; las viviendas, ADMIN", async () => {
    const home = await newHome();
    const asset = await home.asset({ warranty: { startDate: today(), endDate: inDays(9) } });
    const id = String(asset["id"]);
    const warrantyId = String((asset["warranties"] as Json[])[0]?.["id"]);
    for (const url of ["/properties", `/properties/${home.property}`, "/assets", `/assets/${id}`, `/warranties/${warrantyId}`]) await home.ok(eva, "GET", url);
    const inventory: Array<[string, string, Json]> = [
      ["POST", "/assets", { name: "X" }],
      ["PATCH", `/assets/${id}`, { name: "X" }],
      ["POST", `/assets/${id}/retire`, { retiredOn: today() }],
      ["POST", `/assets/${id}/replace`, { retiredOn: today(), newAsset: { name: "X" }, copyTasks: false }],
      ["POST", `/assets/${id}/duplicate`, {}],
      ["POST", `/assets/${id}/warranties`, { startDate: today(), endDate: today() }],
      ["PATCH", `/warranties/${warrantyId}`, { reference: "X" }],
      ["DELETE", `/warranties/${warrantyId}`, {}],
    ];
    for (const [method, url, body] of inventory) await home.fails(eva, method, url, body, 403);
    const administration: Array<[string, string, Json]> = [
      ["POST", "/properties", { name: "X" }],
      ["PATCH", `/properties/${home.property}`, { name: "X" }],
      ["DELETE", `/properties/${home.property}`, {}],
      ["POST", `/properties/${home.property}/rooms`, { name: "X" }],
      ["DELETE", `/assets/${id}`, {}],
    ];
    for (const user of [eva, carlos]) for (const [method, url, body] of administration) await home.fails(user, method, url, body, 403);
  });

  it("RF-MAN-02, RF-MAN-03, RF-MAN-05 y RF-MAN-13 (aislamiento): lo de otro hogar responde 404, igual que lo inventado", async () => {
    const home = await newHome();
    const other = await newHome();
    const room = String((await other.room({ name: "Cocina" }))["id"]);
    const asset = await other.asset({ warranty: { startDate: today(), endDate: inDays(9) } });
    const warranty = String((asset["warranties"] as Json[])[0]?.["id"]);
    const calls: Array<[string, (ids: { property: string; room: string; asset: string; warranty: string }) => string, Json?]> = [
      ["GET", (ids) => `/properties/${ids.property}`],
      ["PATCH", (ids) => `/properties/${ids.property}`, { name: "X" }],
      ["POST", (ids) => `/properties/${ids.property}/archive`],
      ["POST", (ids) => `/properties/${ids.property}/unarchive`],
      ["POST", (ids) => `/properties/${ids.property}/set-default`],
      ["DELETE", (ids) => `/properties/${ids.property}`],
      ["POST", (ids) => `/properties/${ids.property}/rooms`, { name: "X" }],
      ["PATCH", (ids) => `/rooms/${ids.room}`, { name: "X" }],
      ["DELETE", (ids) => `/rooms/${ids.room}`],
      ["GET", (ids) => `/assets/${ids.asset}`],
      ["PATCH", (ids) => `/assets/${ids.asset}`, { name: "X" }],
      ["POST", (ids) => `/assets/${ids.asset}/retire`, { retiredOn: "2026-01-01" }],
      ["POST", (ids) => `/assets/${ids.asset}/replace`, { retiredOn: "2026-01-01", newAsset: { name: "X" }, copyTasks: true }],
      ["POST", (ids) => `/assets/${ids.asset}/duplicate`],
      ["DELETE", (ids) => `/assets/${ids.asset}`],
      ["POST", (ids) => `/assets/${ids.asset}/warranties`, { startDate: "2026-01-01", endDate: "2026-01-01" }],
      ["GET", (ids) => `/warranties/${ids.warranty}`],
      ["PATCH", (ids) => `/warranties/${ids.warranty}`, { reference: "X" }],
      ["DELETE", (ids) => `/warranties/${ids.warranty}`],
    ];
    for (const [method, url, body] of calls) {
      const foreign = await home.fails(ana, method, url({ property: other.property, room, asset: String(asset["id"]), warranty }), body, 404);
      const invented = await home.fails(ana, method, url({ property: "nada", room: "nada", asset: "nada", warranty: "nada" }), body, 404);
      expect(foreign, url({ property: "p", room: "r", asset: "a", warranty: "w" })).toEqual(invented);
    }
    await home.fails(ana, "POST", "/assets", { name: "X", propertyId: other.property }, 404);
    await home.fails(ana, "POST", "/assets", { name: "X", roomId: room }, 422);
    // Quien no es del hogar no llega a saber que existe.
    await home.fails(berta, "GET", "/assets", undefined, 404);
    expect(await other.names()).toEqual(["Caldera"]);
  });
});
