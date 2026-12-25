import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AnyContractProcedure } from "@orpc/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contract } from "@fogarr/api/contract";
import type { RouteMeta } from "@fogarr/core/contract";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { runExports } from "@/core/export";
import type { ServerModuleManifest } from "@/core/kernel";
import { defineRegistry } from "@/core/kernel";
import { forEachConcurrently } from "@/core/testing/concurrency";
import { integrationDatabaseAvailable, integrationDb, seedReplicated, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Hogares, miembros, permisos y módulos de extremo a extremo contra PostgreSQL REAL: el
// arranque de verdad (`bootstrap` + `createApp`, con Better Auth) en memoria, sobre una base
// de datos recién creada, con varios usuarios con sesión y dos hogares compartidos.
//
// Es la batería que demuestra el aislamiento entre hogares (docs/arquitectura/
// 03-tenancy-y-seguridad.md, apartado 4): la primera sección recorre TODAS las rutas de
// hogar del contrato, de modo que una ruta nueva queda cubierta sin acordarse de añadirla.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
/** Un PNG válido de 1 × 1: el adjunto REAL con el que se recorren las rutas de adjuntos. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface Procedure {
  name: string;
  method: string;
  path: string;
  meta: RouteMeta;
}

function isProcedure(value: unknown): value is AnyContractProcedure {
  return typeof value === "object" && value !== null && "~orpc" in value;
}

/** Todos los procedimientos del contrato (núcleo y módulos) con su método y su ruta. */
function procedures(node: unknown, path: string[] = []): Procedure[] {
  if (isProcedure(node)) {
    const def = node["~orpc"];
    return [{ name: path.join("."), method: def.route.method ?? "POST", path: def.route.path ?? "", meta: def.meta as RouteMeta }];
  }
  if (typeof node !== "object" || node === null) return [];
  return Object.entries(node).flatMap(([key, child]) => procedures(child, [...path, key]));
}

const householdRoutes = procedures(contract).filter((procedure) => procedure.path.includes("{householdId}"));
/**
 * Peticiones en vuelo a la vez en los recorridos de aislamiento, por debajo de las 10
 * conexiones del `Pool` del proceso. En fila, cada ida y vuelta a PostgreSQL espera a la
 * anterior; y en el recorrido de 401 cada petición confirma una escritura (el contador de
 * `Bearer` fallidos de `core_rate_limit`), así que espera el volcado del WAL a disco, que
 * con la máquina cargada pasa de 100 ms: una por ruta de hogar (88 hoy) en fila eran más
 * de 10 s. Las conexiones de las pruebas ya no esperan ese volcado (`PGOPTIONS` en `vitest.config.ts`), y
 * donde no se pueda quitar, con varias a la vez PostgreSQL agrupa los volcados.
 */
const ROUTE_CASE_CONCURRENCY = 6;

describe.skipIf(!integrationDatabaseAvailable())("hogares, miembros, permisos y módulos (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const lifecycleCalls: string[] = [];
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-households-"));

  const env = (extra: Record<string, string> = {}) =>
    loadEnv({
      DATABASE_URL: database.url,
      FOGARR_URL: ORIGIN,
      FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
      FOGARR_WORKER: "off",
      FOGARR_TRUST_PROXY: "true",
      FOGARR_DATA_DIR: dataDir,
      // OCR «configurado» contra un puerto local en el que no escucha nadie: así la lectura de
      // tickets sería una petición válida para un miembro y la batería de aislamiento prueba
      // la guarda, no un 409 por falta de proveedor. Nunca sale de la máquina.
      FOGARR_OCR_PROVIDER: "openai-compatible",
      FOGARR_OCR_BASE_URL: "http://127.0.0.1:9/v1",
      FOGARR_OCR_MODEL: "ninguno",
      ...extra,
    });

  // El registro real, con un `lifecycle` de prueba en «Mascotas» para ver que se ejecuta.
  const spiedRegistry = defineRegistry(
    registry.manifests.map((manifest): ServerModuleManifest =>
      manifest.descriptor.id === "pets"
        ? {
            ...manifest,
            lifecycle: {
              onEnable: async () => async (ctx) => void lifecycleCalls.push(`enable:${ctx.householdId}:${String(ctx.can("pets.pet.read"))}`),
              onDisable: async () => async (ctx) => void lifecycleCalls.push(`disable:${ctx.householdId}:${String(ctx.can("pets.pet.read"))}`),
            },
          }
        : manifest,
    ),
  );

  async function call(
    method: string,
    path: string,
    body?: unknown,
    options: { cookie?: string; bearer?: string; server?: ReturnType<typeof createApp> } = {},
  ): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}` };
    // La aplicación (Bearer) no es un navegador: no envía `Origin`.
    if (options.bearer) headers["authorization"] = `Bearer ${options.bearer}`;
    else headers["origin"] = ORIGIN;
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const response = await (options.server ?? app).request(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  /** Cliente de un usuario con sesión: las mismas llamadas, con su cookie. */
  interface User {
    id: string;
    name: string;
    cookie: string;
    get(path: string): Promise<Reply>;
    send(method: string, path: string, body?: unknown): Promise<Reply>;
  }

  async function openSession(email: string, server = app): Promise<string> {
    const response = await server.request("/api/auth/sign-in/email", {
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
    cookie,
    get: (path) => call("GET", path, undefined, { cookie }),
    send: (method, path, body = {}) => call(method, path, body, { cookie }),
  });

  let passwordHash = "";
  /** Usuario con cuenta de acceso y sesión abierta, creado a mano: todavía no hay registro ni invitaciones. */
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb()
      .insertInto("core_account")
      .values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash })
      .execute();
    return userOf(id, name, await openSession(email));
  }

  let joinTick = 0;
  /**
   * Mete a un usuario en un hogar directamente en la base de datos (lo que hará una invitación),
   * con un `joinedAt` creciente: con el reloj de PostgreSQL, dos altas seguidas pueden caer en el
   * mismo milisegundo y entonces las ordena su `id`, que es aleatorio.
   */
  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    joinTick += 1;
    await integrationDb()
      .insertInto("core_member")
      .values({ id, householdId, userId: user.id, displayName: user.name, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, joinTick)) })
      .execute();
    return id;
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  /** Sube un fichero como `multipart/form-data`, con la cookie que se le dé. */
  async function uploadFile(householdId: string, cookie: string): Promise<Reply> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(PNG)], "foto.png", { type: "image/png" }));
    const response = await app.request(H(householdId, "/attachments"), {
      method: "POST",
      headers: { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN, cookie },
      body: form,
    });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }
  const memberRow = (id: string) =>
    integrationDb().selectFrom("core_member").select(["id", "householdId", "displayName", "role", "status", "leftAt", "userId"]).where("id", "=", id).executeTakeFirstOrThrow();
  const householdRow = (id: string) =>
    integrationDb().selectFrom("core_household").select(["id", "name", "type", "status", "timezone", "locale", "icon", "currency", "archivedAt"]).where("id", "=", id).executeTakeFirstOrThrow();
  const moduleRows = async (householdId: string) =>
    (await integrationDb().selectFrom("core_household_module").select(["moduleId", "enabled"]).where("householdId", "=", householdId).orderBy("moduleId").execute()).map(
      (row) => `${row.moduleId}:${String(row.enabled)}`,
    );
  /** Todo lo que este cambio puede tocar de un hogar, para comprobar que NO ha cambiado. */
  async function snapshot(householdId: string): Promise<string> {
    const members = await integrationDb()
      .selectFrom("core_member")
      .select(["id", "displayName", "role", "status", "leftAt", "updatedAt"])
      .where("householdId", "=", householdId)
      .orderBy("id")
      .execute();
    const invites = await integrationDb()
      .selectFrom("core_household_invite")
      .select(["id", "role", "usedCount", "revokedAt", "updatedAt"])
      .where("householdId", "=", householdId)
      .orderBy("id")
      .execute();
    const attachments = await integrationDb()
      .selectFrom("core_attachment")
      .select(["id", "deletedAt", "storageKey"])
      .where("householdId", "=", householdId)
      .orderBy("id")
      .execute();
    const links = await integrationDb().selectFrom("core_attachment_link").select(["id", "attachmentId"]).where("householdId", "=", householdId).orderBy("id").execute();
    const exports = await integrationDb().selectFrom("core_household_export").select(["id", "status", "attempts"]).where("householdId", "=", householdId).orderBy("id").execute();
    // Gastos: gasto, partes, etiquetas, categorías propias, perfiles, libro mayor y ajustes del módulo.
    const db = integrationDb();
    const expenses = {
      expenses: await db.selectFrom("expenses_expense").select(["id", "description", "amountCents", "date", "categoryId", "paidByMemberId", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      splits: await db.selectFrom("expenses_split").select(["id", "memberId", "amountCents"]).where("householdId", "=", householdId).orderBy("id").execute(),
      tags: await db.selectFrom("expenses_tag").select(["id", "name", "color"]).where("householdId", "=", householdId).orderBy("id").execute(),
      expenseTags: await db.selectFrom("expenses_expense_tag").select(["id", "tagId"]).where("householdId", "=", householdId).orderBy("id").execute(),
      categories: await db.selectFrom("expenses_category").select(["id", "key", "name", "sortOrder"]).where("householdId", "=", householdId).orderBy("id").execute(),
      profiles: await db.selectFrom("expenses_member_profile").select(["id", "memberId", "includeInDefaultSplit", "defaultShares"]).where("householdId", "=", householdId).orderBy("id").execute(),
      ledger: await db.selectFrom("expenses_ledger_entry").select(["id", "accountId", "amountCents"]).where("householdId", "=", householdId).orderBy("id").execute(),
      receiptLines: await db.selectFrom("expenses_receipt_line_item").select(["id", "expenseId", "position", "description", "totalCents", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      receiptAssignees: await db.selectFrom("expenses_receipt_line_assignee").select(["id", "lineItemId", "memberId"]).where("householdId", "=", householdId).orderBy("id").execute(),
      receiptScans: await db.selectFrom("expenses_receipt_scan").select(["id", "attachmentId", "expenseId", "status", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      receiptImages: await db.selectFrom("expenses_expense").select(["id", "receiptAttachmentId"]).where("householdId", "=", householdId).orderBy("id").execute(),
      receiptScanRequests: await db.selectFrom("expenses_receipt_scan_request").select(["id", "status", "scanId", "reviewedAt", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      rateLimits: await db.selectFrom("core_rate_limit").select(["key", "count"]).where("key", "like", "expenses-ocr:%").orderBy("key").execute(),
      budgets: await db.selectFrom("expenses_budget").select(["id", "categoryId", "amountCents", "validFrom", "validTo", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      series: await db.selectFrom("expenses_recurring_series").select(["id", "description", "amountCents", "categoryId", "status", "nextRunDate", "failureCode", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      seriesSplits: await db.selectFrom("expenses_recurring_split").select(["id", "seriesId", "memberId", "amountCents"]).where("householdId", "=", householdId).orderBy("id").execute(),
      settlements: await db.selectFrom("expenses_settlement").select(["id", "fromMemberId", "toMemberId", "amountCents", "date", "method", "status", "note", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      settings: await db.selectFrom("core_household_module").select(["moduleId", "settings"]).where("householdId", "=", householdId).orderBy("moduleId").execute(),
    };
    // Listas: listas y elementos, con su orden, su revisión y su estado.
    const lists = {
      listSections: await db.selectFrom("lists_section").selectAll().where("householdId", "=", householdId).orderBy("id").execute(),
      listAisles: await db.selectFrom("lists_aisle").selectAll().where("householdId", "=", householdId).orderBy("id").execute(),
      listTemplates: await db.selectFrom("lists_template").selectAll().where("householdId", "=", householdId).orderBy("id").execute(),
      listTemplateItems: await db.selectFrom("lists_template_item").selectAll().where("householdId", "=", householdId).orderBy("id").execute(),
      listRecurrences: await db.selectFrom("lists_recurrence").selectAll().where("householdId", "=", householdId).orderBy("id").execute(),
      listHistory: await db.selectFrom("lists_item_history").selectAll().where("householdId", "=", householdId).orderBy("id").execute(),
      lists: await db.selectFrom("lists_list").select(["id", "name", "type", "visibility", "ownerMemberId", "sharedWithMemberIds", "sortOrder", "revision", "archivedAt", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      items: await db
        .selectFrom("lists_item")
        .select(["id", "listId", "name", "quantity", "unit", "note", "aisleKey", "isChecked", "assignedToMemberId", "sortOrder", "updatedAt"])
        .where("householdId", "=", householdId)
        .orderBy("id")
        .execute(),
    };
    const costs = await db.selectFrom("core_cost").select(["id", "amountCents", "date", "status", "providerRefId", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute();
    const reminders = {
      reminders: await db
        .selectFrom("core_reminder")
        .select(["id", "title", "notes", "dueDate", "dueAt", "status", "snoozedUntil", "completedAt", "completedOn", "updatedAt"])
        .where("householdId", "=", householdId)
        .orderBy("id")
        .execute(),
      assignees: await db.selectFrom("core_reminder_assignee").select(["reminderId", "memberId"]).where("householdId", "=", householdId).orderBy("reminderId").orderBy("memberId").execute(),
    };
    const directory = {
      contacts: await db.selectFrom("core_contact").select(["id", "name", "phone", "archivedAt", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
      documents: await db.selectFrom("core_document").select(["id", "title", "issuerContactId", "expiresOn", "archivedAt", "updatedAt"]).where("householdId", "=", householdId).orderBy("id").execute(),
    };
    return JSON.stringify({ household: await householdRow(householdId), members, modules: await moduleRows(householdId), invites, attachments, links, exports, expenses, lists, costs, reminders, directory });
  }

  // Ana: administradora de la instancia y OWNER de «Casa A». Berta: OWNER de «Casa B».
  // En Casa A, además: Dani (ADMIN), Carlos (MEMBER) y Eva (LIMITED). Fede no está en ningún hogar compartido.
  let ana: User;
  let berta: User;
  let carlos: User;
  let dani: User;
  let eva: User;
  let fede: User;
  let casaA = "";
  let casaB = "";
  let personalA = "";
  const members: Record<"ana" | "dani" | "carlos" | "eva" | "berta", string> = { ana: "", dani: "", carlos: "", eva: "", berta: "" };
  /** Una invitación REAL y válida de Casa A: las rutas de invitación se recorren con su identificador. */
  let inviteA = "";
  /** Un adjunto REAL de Casa A (subido por Ana y enlazado a ella): las rutas de adjuntos se recorren con él. */
  let attachmentA = "";
  /** Se inserta en `beforeAll`; el identificador se fija ya para poder nombrarlo en los cuerpos de prueba. */
  const notificationA = createId();
  /** Un gasto, una categoría personalizada (con otra de destino), una etiqueta y un pago pendiente REALES de Casa A: las rutas de Gastos se recorren con ellos. */
  const expensesA = { expense: "", category: "", otherCategory: "", tag: "", settlement: "", scan: createId(), series: "" };
  /** Datos reales de Listas en Casa A: una lista con dos elementos (uno marcado) que se repite, y una plantilla. */
  const listsA = { list: "", item: "", other: "", section: "", template: "", history: "" };
  /** Una exportación REAL y lista de Casa A, pedida por Ana (RF-NUC-134). */
  let exportA = "";
  /** Un vehículo de Casa A con un coste sin enlazar (ningún módulo los registra aún por la API). */
  const costsA = { vehicle: createId(), cost: createId() };
  /** Un recordatorio manual REAL y pendiente de Casa A, creado por la API y que se repite. */
  let reminderA = "";
  const proposalA = createId();
  let contactA = "";
  let documentA = "";

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_households");
    deps = await bootstrap(spiedRegistry, env());
    app = createApp(deps);

    const setup = await call("POST", "/api/v1/setup", {
      name: "Ana",
      email: "ana@fogarr.test",
      password: PASSWORD,
      household: { name: "Casa A", timezone: "Europe/Madrid", currency: "EUR", locale: "es" },
    });
    expect(setup.status).toBe(201);
    casaA = String(setup.json?.["householdId"]);
    personalA = String(setup.json?.["personalHouseholdId"]);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";

    [berta, carlos, dani, eva, fede] = await Promise.all(["Berta", "Carlos", "Dani", "Eva", "Fede"].map(createUser)) as [User, User, User, User, User];
    members.ana = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).executeTakeFirstOrThrow()).id;
    members.dani = await join(casaA, dani, "ADMIN");
    members.carlos = await join(casaA, carlos, "MEMBER");
    members.eva = await join(casaA, eva, "LIMITED");

    const created = await berta.send("POST", "/api/v1/households", { name: "Casa B", type: "HOME" });
    expect(created.status).toBe(201);
    casaB = String(created.json?.["id"]);
    members.berta = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaB).executeTakeFirstOrThrow()).id;

    const invited = await ana.send("POST", H(casaA, "/invites"), { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() });
    expect(invited.status).toBe(201);
    inviteA = String(invited.json?.["id"]);

    const uploaded = await uploadFile(casaA, ana.cookie);
    expect(uploaded.status, uploaded.text).toBe(201);
    attachmentA = String(uploaded.json?.["id"]);
    await integrationDb()
      .insertInto("core_attachment_link")
      .values({ id: createId(), householdId: casaA, attachmentId: attachmentA, refModule: "core", refType: "member", refId: members.ana, role: "photo" })
      .execute();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: costsA.vehicle, householdId: casaA, type: "CAR", name: "Coche de Casa A" }).execute();
    await integrationDb()
      .insertInto("core_cost")
      .values({
        id: costsA.cost,
        householdId: casaA,
        sourceModule: "vehicles",
        sourceType: "refuel",
        sourceId: createId(),
        subjectModule: "vehicles",
        subjectType: "vehicle",
        subjectId: costsA.vehicle,
        amountCents: 5000,
        currency: "EUR",
        date: "2026-01-10",
        description: "Repostaje de Casa A",
      })
      .execute();
    // Datos reales de Gastos en Casa A, creados por la API.
    const tag = await ana.send("POST", H(casaA, "/expenses/tags"), { name: "Vacaciones" });
    expect(tag.status, tag.text).toBe(201);
    expensesA.tag = String(tag.json?.["id"]);
    for (const [slot, name] of [["category", "Regalos"], ["otherCategory", "Caprichos"]] as const) {
      const category = await ana.send("POST", H(casaA, "/expenses/categories"), { name, emoji: "🎁", icon: "Gift", hex: "#f87171" });
      expect(category.status, category.text).toBe(201);
      expensesA[slot] = String(category.json?.["id"]);
    }
    // Con ticket: imagen, desglose con una línea asignada y reparto por líneas.
    const expense = await ana.send("POST", H(casaA, "/expenses/expenses"), {
      description: "Cena de Casa A",
      amountCents: 4000,
      categoryId: expensesA.category,
      tagIds: [expensesA.tag],
      split: { strategy: "ITEMIZED", participants: [{ memberId: members.ana }, { memberId: members.carlos }] },
      receipt: {
        attachmentId: attachmentA,
        lines: [
          { description: "Menú secreto de Casa A", unitPriceCents: 3000, totalCents: 3000 },
          { description: "Vino de Casa A", unitPriceCents: 1000, totalCents: 1000, assigneeMemberIds: [members.carlos] },
        ],
      },
    });
    expect(expense.status, expense.text).toBe(201);
    expensesA.expense = String(expense.json?.["id"]);
    // Una lectura de ticket REAL de Casa A (insertada: aquí no hay proveedor que la produzca).
    await integrationDb()
      .insertInto("expenses_receipt_scan")
      .values({
        id: expensesA.scan,
        householdId: casaA,
        attachmentId: attachmentA,
        expenseId: expensesA.expense,
        status: "SUCCEEDED",
        provider: "gemini",
        model: "modelo-de-casa-a",
        attempts: "[]",
        durationMs: 10,
        result: JSON.stringify({ store: "Tienda de Casa A", date: null, categoryKey: null, lines: [], totalCents: 0, linesTotalCents: 0, mismatchCents: 0 }),
        rawResponse: "respuesta original de Casa A",
        createdByMemberId: members.ana,
      })
      .execute();
    // Y su lectura en segundo plano, pendiente de que Ana la revise (RF-GAS-75 CA2).
    await integrationDb()
      .insertInto("expenses_receipt_scan_request")
      .values({ id: createId(), householdId: casaA, expenseId: expensesA.expense, attachmentId: attachmentA, requestedByMemberId: members.ana, status: "DONE", scanId: expensesA.scan })
      .execute();
    // Un presupuesto y un gasto recurrente (con su serie) en Casa A.
    const budget = await ana.send("PUT", H(casaA, `/expenses/budgets/${expensesA.category}`), { amountCents: 12_300 });
    expect(budget.status, budget.text).toBe(200);
    const recurring = await ana.send("POST", H(casaA, "/expenses/expenses"), {
      description: "Cuota de Casa A",
      amountCents: 2500,
      categoryId: expensesA.category,
      split: { strategy: "EQUAL", participants: [{ memberId: members.ana }, { memberId: members.carlos }] },
      recurrence: { unit: "MONTH" },
    });
    expect(recurring.status, recurring.text).toBe(201);
    expensesA.series = String(recurring.json?.["seriesId"]);
    // Un pago pendiente de Carlos a Ana: las rutas de liquidaciones se recorren con él.
    const settlement = await carlos.send("POST", H(casaA, "/expenses/settlements"), { toMemberId: members.ana, amountCents: 1500 });
    expect(settlement.status, settlement.text).toBe(201);
    expensesA.settlement = String(settlement.json?.["id"]);

    // Listas en Casa A, creadas por la API: una lista del hogar con un elemento marcado y otro pendiente.
    const list = await ana.send("POST", H(casaA, "/lists/lists"), { name: "Compra de Casa A" });
    expect(list.status, list.text).toBe(201);
    listsA.list = String(list.json?.["id"]);
    for (const [slot, name] of [["item", "Leche de Casa A"], ["other", "Pan de Casa A"]] as const) {
      const item = await ana.send("POST", H(casaA, `/lists/lists/${listsA.list}/items`), { name, assignedToMemberId: members.carlos });
      expect(item.status, item.text).toBe(201);
      listsA[slot] = String((item.json?.["item"] as { id?: string } | undefined)?.id);
    }
    expect((await ana.send("POST", H(casaA, `/lists/lists/${listsA.list}/items/${listsA.other}/check`))).status).toBe(200);
    const packing = await ana.send("POST", H(casaA, "/lists/lists"), { name: "Maleta de Casa A", type: "PACKING" });
    const section = await ana.send("POST", H(casaA, `/lists/lists/${String(packing.json?.["id"])}/sections`), { name: "Ropa de Casa A" });
    expect(section.status, section.text).toBe(201);
    listsA.section = String((section.json?.["section"] as { id?: string } | undefined)?.id);
    const template = await ana.send("POST", H(casaA, "/lists/templates"), { name: "Básicos de Casa A", items: [{ name: "Arroz de Casa A" }] });
    expect(template.status, template.text).toBe(201);
    listsA.template = String(template.json?.["id"]);
    const repeats = await ana.send("PUT", H(casaA, `/lists/lists/${listsA.list}/recurrence`), { mode: "APPEND_TEMPLATE", templateId: listsA.template, unit: "WEEK", every: 1, anchorDate: "2099-01-01" });
    expect(repeats.status, repeats.text).toBe(200);
    listsA.history = (await integrationDb().selectFrom("lists_item_history").select("id").where("householdId", "=", casaA).orderBy("id").executeTakeFirstOrThrow()).id;

    // Un recordatorio de Casa A: las rutas de recordatorios se recorren con él.
    const reminder = await ana.send("POST", H(casaA, "/reminders"), {
      title: "Cerradura de Casa A",
      notes: "Código secreto de Casa A",
      dueDate: "2099-05-01",
      recurrence: { unit: "YEAR", every: 1, anchor: "DUE" },
      assigneeMemberIds: [members.carlos],
    });
    expect(reminder.status, reminder.text).toBe(201);
    reminderA = String(reminder.json?.["id"]);

    // Un contacto y un documento de Casa A (con caducidad: su recordatorio también está en la foto).
    const contact = await ana.send("POST", H(casaA, "/contacts"), { name: "Fontanería de Casa A", kinds: ["plumber"], phone: "600000000" });
    expect(contact.status, contact.text).toBe(201);
    contactA = String(contact.json?.["id"]);
    const document = await ana.send("POST", H(casaA, "/documents"), { title: "Contrato de Casa A", kind: "contract", issuerContactId: contactA, expiresOn: "2099-01-01" });
    expect(document.status, document.text).toBe(201);
    documentA = String(document.json?.["id"]);

    // Una notificación de Ana en Casa A, para que las rutas de la bandeja apunten a algo real.
    await integrationDb()
      .insertInto("core_notification")
      .values({
        id: notificationA,
        householdId: casaA,
        recipientMemberId: members.ana,
        type: "core.member.joined",
        titleKey: "core.notifications.memberJoined.title",
        bodyKey: "core.notifications.memberJoined.body",
        params: JSON.stringify({ name: { member: members.carlos } }),
      })
      .execute();

    // Una propuesta pendiente de Casa A (RF-NUC-171): las rutas de propuestas se recorren con ella.
    await seedReplicated([casaA], (trx) =>
      trx
        .insertInto("core_list_proposal")
        .values({ id: proposalA, householdId: casaA, sourceModule: "pets", sourceType: "supply", sourceId: "supply-a", text: "Pienso de Casa A", dedupeKey: "pets.supply.a" })
        .execute(),
    );

    // Una exportación de Ana ya generada: la descarga se recorre con un ZIP de verdad.
    const exported = await ana.send("POST", H(casaA, "/exports"), {});
    expect(exported.status, exported.text).toBe(202);
    exportA = String(exported.json?.["id"]);
    await runExports({ now: new Date(), signal: new AbortController().signal });
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Aislamiento

  describe("aislamiento entre hogares", () => {
    /** URL de una ruta de hogar con identificadores REALES de Casa A en cada parámetro. */
    const urlFor = (procedure: Procedure, householdId: string) =>
      `/api/v1${procedure.path}`
        .replace("{householdId}", householdId)
        .replace("{memberId}", members.carlos)
        .replace("{moduleId}", "lists")
        .replace("{inviteId}", inviteA)
        .replace("{attachmentId}", attachmentA)
        .replace("{notificationId}", notificationA)
        .replace("{reminderId}", reminderA)
        .replace("{proposalId}", proposalA)
        .replace("{expenseId}", expensesA.expense)
        .replace("{categoryId}", expensesA.category)
        .replace("{tagId}", expensesA.tag)
        .replace("{settlementId}", expensesA.settlement)
        .replace("{scanId}", expensesA.scan)
        .replace("{seriesId}", expensesA.series)
        .replace("{listId}", listsA.list)
        .replace("{itemId}", listsA.item)
        .replace("{sectionId}", listsA.section)
        .replace("{templateId}", listsA.template)
        .replace("{historyId}", listsA.history)
        .replace("{key}", "bakery")
        .replace("{exportId}", exportA)
        .replace("{contactId}", contactA)
        .replace("{documentId}", documentA)
        .replace(/\{[A-Za-z]+\}/g, "x") + (queries[procedure.name]?.() ?? "");

    /** Parámetros de consulta VÁLIDOS de las lecturas que los exigen (apuntan a datos reales de Casa A). */
    const queries: Record<string, () => string> = {
      "core.search.query": () => "?q=casa",
      "core.sync.pull": () => "?scope=lists",
      "core.attachments.list": () => `?refModule=core&refType=member&refId=${members.ana}`,
      "core.costs.list": () => `?subjectModule=vehicles&subjectType=vehicle&subjectId=${costsA.vehicle}`,
      "core.costs.similar": () => `?subjectModule=vehicles&subjectType=vehicle&subjectId=${costsA.vehicle}&amountCents=100&date=2026-12-01`,
      "pets.weights.list": () => "?petId=x",
      "pets.medicationDoses.list": () => "?medicationId=x",
      "pets.carePlanTemplates.list": () => "?speciesKey=dog",
      "vehicles.serviceTemplates.list": () => "?type=CAR",
      "vehicles.exports.download": () => "?kind=costs",
      "core.calendar.list": () => "?from=2026-01-01&to=2026-12-31&includeOverdue=true",
    };

    /** Cuerpos VÁLIDOS de las escrituras del núcleo: que la validación no tape la comprobación. */
    const validBodies: Record<string, unknown> = {
      "core.households.update": { name: "Tomada" },
      "core.households.setStatus": { status: "ARCHIVED" },
      "core.households.setType": { type: "HOME" },
      "core.households.transferOwnership": { memberId: "cualquiera" },
      "core.households.remove": { confirmName: "Casa A", password: PASSWORD },
      "core.members.create": { displayName: "Intruso" },
      "core.members.update": { displayName: "Intruso", role: "LIMITED" },
      "core.members.remove": { anonymize: true },
      "core.members.setPreferences": { dashboard: { order: [], hidden: ["core.activity"] }, bar: ["expenses"] },
      "core.modules.set": { enabled: false },
      "core.invites.create": { expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), role: "ADMIN", maxUses: 50 },
      "core.invites.revoke": {},
      // La subida de verdad es `multipart`: la prueba de abajo la repite con un fichero real.
      "core.attachments.upload": { title: "Intruso" },
      "core.attachments.remove": {},
      "core.firstSteps.close": {},
      "core.exports.create": {},
      "core.notifications.markRead": { ids: [notificationA] },
      // «Pasar a Gastos» un coste REAL de Casa A.
      "core.costs.link": { costIds: [costsA.cost] },
      // «Imputar a» con un gasto REAL de Casa A (lo que un miembro sí consigue: `cost-allocations.int.test.ts`).
      get "core.costs.allocate"() {
        return { expenseId: expensesA.expense, subject: { moduleId: "vehicles", entityType: "vehicle", entityId: costsA.vehicle } };
      },
      get "core.costs.deallocate"() {
        return { expenseId: expensesA.expense };
      },
      // Recordatorios: lo que un miembro de Casa A vería aceptado.
      get "core.reminders.create"() {
        return { title: "Intruso", dueDate: "2099-06-01", assigneeMemberIds: [members.carlos] };
      },
      "core.reminders.update": { title: "Intruso", dueDate: "2099-06-01" },
      "core.reminders.remove": {},
      "core.reminders.complete": {},
      "core.listProposals.accept": { text: "Intruso" },
      "core.listProposals.dismiss": {},
      "core.reminders.skip": {},
      "core.reminders.snooze": { until: "2099-04-01" },
      // Agenda y archivador: lo que un miembro de Casa A vería aceptado.
      "core.contacts.create": { name: "Intruso", kinds: ["other"] },
      "core.contacts.update": { name: "Intruso", archived: true },
      "core.contacts.remove": {},
      get "core.documents.create"() {
        return { title: "Intruso", kind: "other", issuerContactId: contactA };
      },
      "core.documents.update": { title: "Intruso", expiresOn: null },
      "core.documents.remove": {},
      // Perezoso: los identificadores de los miembros no existen hasta `beforeAll`.
      get "core.entities.resolve"() {
        return { refs: [{ moduleId: "core", entityType: "member", entityId: members.carlos }] };
      },
      // Gastos: cuerpos que un miembro de Casa A vería aceptados.
      "expenses.expenses.create": { description: "Intruso", amountCents: 999 },
      "expenses.expenses.update": { description: "Intruso", amountCents: 1 },
      "expenses.expenses.remove": {},
      "expenses.expenses.share": { targetHouseholdId: "destino" },
      // Poner el ticket con un adjunto REAL de Casa A (RF-GAS-75 CA2, `setReceipt`).
      get "expenses.expenses.setReceipt"() {
        return { attachmentId: attachmentA, replacesAttachmentId: null };
      },
      // Leer un ticket con un adjunto REAL de Casa A: para un miembro sería una lectura válida.
      get "expenses.receipts.scan"() {
        return { attachmentId: attachmentA };
      },
      // Descartar la revisión pendiente de Casa A (RF-GAS-75 CA2).
      "expenses.receipts.dismissReview": {},
      "expenses.categories.create": { name: "Intrusa", emoji: "👻", icon: "Tag", hex: "#f87171" },
      "expenses.categories.update": { name: "Intrusa" },
      get "expenses.categories.reorder"() {
        return { ids: [expensesA.otherCategory, expensesA.category] };
      },
      "expenses.categories.duplicate": {},
      // Borrar una categoría exige el destino: con él, la petición sería válida para un miembro.
      get "expenses.categories.remove"() {
        return { reassignTo: expensesA.otherCategory };
      },
      "expenses.tags.create": { name: "Intrusa" },
      "expenses.tags.update": { name: "Intrusa" },
      "expenses.tags.remove": {},
      "expenses.memberProfiles.set": { includeInDefaultSplit: false, defaultShares: 9 },
      "expenses.memberProfiles.setGuardians": { guardianMemberIds: [] },
      "expenses.settings.set": { defaultSplitStrategy: "SHARES", settlementMethods: ["CASH"] },
      // Liquidaciones: cuerpos que el receptor (Ana) o el deudor (Carlos) verían aceptados.
      get "expenses.settlements.create"() {
        return { fromMemberId: members.carlos, toMemberId: members.ana, amountCents: 777 };
      },
      "expenses.settlements.update": { amountCents: 1 },
      "expenses.settlements.confirm": {},
      "expenses.settlements.reject": { reason: "Intruso" },
      "expenses.settlements.cancel": {},
      "expenses.settlements.void": {},
      // Presupuestos y series: lo que un miembro de Casa A vería aceptado.
      "expenses.budgets.set": { amountCents: 1 },
      "expenses.budgets.remove": {},
      "expenses.recurring.end": {},
      "expenses.recurring.recreate": { description: "Intrusa", amountCents: 100, unit: "MONTH" },
      "expenses.recurring.update": { description: "Intrusa", amountCents: 100, unit: "MONTH", expectedUpdatedAt: "2026-01-01T00:00:00.000Z" },
      "expenses.recurring.pause": {},
      "expenses.recurring.resume": {},
      // Importación: un lote que un miembro de Casa A vería aceptado.
      "expenses.imports.create": { rows: [{ date: "2024-01-05", amountCents: 999, description: "Intruso" }] },
      "expenses.imports.preview": { rows: [{ date: "2024-01-05", amountCents: 999, description: "Intruso" }] },
      // Listas: lo que un miembro de Casa A vería aceptado.
      "lists.lists.create": { name: "Intrusa" },
      get "lists.lists.reorder"() {
        return { order: [listsA.list] };
      },
      "lists.lists.update": { name: "Intrusa", visibility: "PRIVATE" },
      "lists.lists.delete": {},
      "lists.lists.archive": {},
      "lists.lists.restore": {},
      "lists.lists.clearChecked": {},
      "lists.lists.reset": {},
      "lists.items.create": { name: "Intruso", quantity: "2" },
      "lists.items.update": { name: "Intruso", note: "de fuera" },
      "lists.items.delete": {},
      "lists.items.check": {},
      "lists.items.uncheck": {},
      get "lists.items.reorder"() {
        return { order: [listsA.other, listsA.item] };
      },
      "lists.sections.create": { name: "Intrusa" },
      "lists.sections.update": { name: "Intrusa" },
      "lists.sections.delete": {},
      get "lists.sections.reorder"() {
        return { order: [listsA.section] };
      },
      get "lists.lists.setMembers"() {
        return { memberIds: [members.carlos] };
      },
      get "lists.lists.applyTemplate"() {
        return { templateId: listsA.template };
      },
      "lists.recurrence.set": { mode: "RESET", unit: "DAY", every: 1, anchorDate: "2026-01-01" },
      "lists.recurrence.remove": {},
      "lists.templates.create": { name: "Intrusa", items: [{ name: "Intruso" }] },
      "lists.templates.update": { name: "Intrusa", items: [] },
      "lists.templates.delete": {},
      "lists.suggestions.hide": {},
      "lists.suggestions.restore": {},
      "lists.aisles.upsert": { emoji: "🍞", isHidden: true },
      "lists.aisles.reorder": { order: ["bakery"] },
      "lists.aisles.delete": {},
    };

    /**
     * Recorre cada ruta de hogar con cada cuerpo que se prueba (las lecturas sin cuerpo; las
     * escrituras con `{}` y con su cuerpo válido), con varios casos en vuelo a la vez.
     *
     * Cada recorrido son más de cien casos y, según las credenciales, de 500 a 1100
     * peticiones; cada una, de dos a cuatro consultas a PostgreSQL. Los casos no dependen
     * unos de otros —todos deben acabar en 404 sin cambiar nada, y la instantánea del final
     * lo comprueba igual—, así que el orden no importa y no hace falta esperarlos en fila.
     */
    const forEachRouteCase = (visit: (procedure: Procedure, body: unknown) => Promise<void>) =>
      forEachConcurrently(
        householdRoutes.flatMap((procedure) =>
          (procedure.method === "GET" ? [undefined] : [{}, validBodies[procedure.name]].filter((body) => body !== undefined)).map((body) => ({ procedure, body })),
        ),
        ROUTE_CASE_CONCURRENCY,
        ({ procedure, body }) => visit(procedure, body),
      );
    /** Casos de `forEachRouteCase` (sin leer los cuerpos: algunos son perezosos). */
    const routeCaseCount = householdRoutes.reduce((count, procedure) => count + (procedure.method !== "GET" && procedure.name in validBodies ? 2 : 1), 0);
    /**
     * Plazo de una prueba que recorre las rutas con `requestsPerCase` peticiones por caso:
     * 5 s para lo demás (claves, dispositivos, instantáneas, el recorrido de 401) y 5 ms por
     * petición del recorrido. Es trabajo de CPU legítimo y acotado: perfilado, cada petición
     * cuesta unos 0,3 ms del proceso de la prueba repartidos por Hono, oRPC, Better Auth,
     * Kysely y `pg`, sin un punto caliente, y no escribe nada; con la máquina saturada no
     * pasa de 2 ms. Así el plazo crece solo con cada ruta nueva y una petición que se cuelgue
     * sigue haciendo fallar la prueba.
     */
    const routeWalkTimeout = (requestsPerCase: number) => 5_000 + routeCaseCount * requestsPerCase * 5;

    it("el contrato tiene rutas de hogar del núcleo y de todos los módulos", () => {
      expect(householdRoutes.length).toBeGreaterThanOrEqual(13);
      expect(new Set(householdRoutes.map((procedure) => procedure.name.split(".")[0]))).toEqual(
        new Set(["core", ...registry.descriptors.map((descriptor) => descriptor.id)]),
      );
      // Toda escritura de hogar del núcleo, de Gastos y de Listas tiene su cuerpo válido en esta prueba.
      for (const procedure of householdRoutes) {
        if (/^(core|expenses|lists)\./.test(procedure.name) && procedure.method !== "GET") expect(validBodies, procedure.name).toHaveProperty(procedure.name);
      }
    });

    it("RNF-NUC-01 (rutas de hogar): TODAS las rutas de hogar del contrato responden 404 a un usuario ajeno, con el mismo cuerpo que un hogar inexistente, y no cambian nada", async () => {
      const before = await snapshot(casaA);
      const missing = createId();
      await forEachRouteCase(async (procedure, body) => {
        for (const outsider of [berta, fede]) {
          const label = `${procedure.name} (${procedure.method} ${procedure.path}) como ${outsider.name} con ${JSON.stringify(body)}`;
          const foreign = await call(procedure.method, urlFor(procedure, casaA), body, { cookie: outsider.cookie });
          const inexistent = await call(procedure.method, urlFor(procedure, missing), body, { cookie: outsider.cookie });
          expect(foreign.status, label).toBe(404);
          expect(foreign.json, label).toMatchObject({ code: "NOT_FOUND", status: 404 });
          // Ni el estado, ni el cuerpo, ni un solo campo distinguen «ajeno» de «no existe».
          expect(foreign.text, label).toBe(inexistent.text);
          expect(inexistent.status, label).toBe(404);
          // Nada del hogar asoma en la respuesta.
          expect(foreign.text, label).not.toContain("Casa A");
          expect(foreign.text, label).not.toContain(casaA);
          expect(foreign.text, label).not.toContain(inviteA);
          expect(foreign.text, label).not.toContain(attachmentA);
          expect(foreign.text, label).not.toContain("Cena de Casa A");
          expect(foreign.text, label).not.toContain("de Casa A");
          expect(foreign.text, label).not.toContain(expensesA.scan);
          expect(foreign.text, label).not.toContain(expensesA.series);
          expect(foreign.text, label).not.toContain("Cerradura");
          expect(foreign.text, label).not.toContain(reminderA);
          expect(foreign.text, label).not.toContain(proposalA);
          expect(foreign.text, label).not.toContain("Pienso de Casa A");
        }
      });
      // La subida, además, con un fichero real y válido: tampoco entra ni deja nada.
      for (const outsider of [berta, fede]) {
        const foreign = await uploadFile(casaA, outsider.cookie);
        expect(foreign.status, outsider.name).toBe(404);
        expect(foreign.text, outsider.name).toBe((await uploadFile(missing, outsider.cookie)).text);
      }
      expect(await snapshot(casaA)).toBe(before);
    }, routeWalkTimeout(4)); // Dos usuarios ajenos × (hogar ajeno + inexistente).

    /** Empareja un dispositivo de ese usuario (código QR) y devuelve su token de acceso: la prueba hace de aplicación. */
    async function pairDevice(user: User): Promise<string> {
      const pairing = await call("POST", "/api/v1/devices/pairings", {}, { cookie: user.cookie });
      expect(pairing.status, pairing.text).toBe(201);
      const credentials = await call("POST", "/api/v1/devices/token", { grant: "pairing_code", code: pairing.json?.["code"], device: { name: `Móvil de ${user.name}`, platform: "ANDROID" } });
      expect(credentials.status, credentials.text).toBe(200);
      return credentials.json?.["accessToken"] as string;
    }

    it("RNF-NUC-01 (rutas de hogar), RF-NUC-155 (actor de dispositivo): con la credencial de DISPOSITIVO de un usuario ajeno, todas las rutas de hogar responden el mismo 404 que con su sesión y no cambian nada; la de un miembro sí entra", async () => {
      const before = await snapshot(casaA);
      const missing = createId();
      const outsiders = [
        { name: berta.name, cookie: berta.cookie, bearer: await pairDevice(berta) },
        { name: fede.name, cookie: fede.cookie, bearer: await pairDevice(fede) },
      ];
      await forEachRouteCase(async (procedure, body) => {
        for (const outsider of outsiders) {
          const label = `${procedure.name} (${procedure.method} ${procedure.path}) con el dispositivo de ${outsider.name} y ${JSON.stringify(body)}`;
          const foreign = await call(procedure.method, urlFor(procedure, casaA), body, { bearer: outsider.bearer });
          const inexistent = await call(procedure.method, urlFor(procedure, missing), body, { bearer: outsider.bearer });
          const withSession = await call(procedure.method, urlFor(procedure, casaA), body, { cookie: outsider.cookie });
          expect(foreign.status, label).toBe(404);
          expect(foreign.json, label).toMatchObject({ code: "NOT_FOUND", status: 404 });
          expect(foreign.text, label).toBe(inexistent.text);
          // Ni un byte distingue el dispositivo de la sesión del mismo usuario.
          expect(foreign.text, label).toBe(withSession.text);
          expect(foreign.text, label).not.toContain("Casa A");
          expect(foreign.text, label).not.toContain(casaA);
        }
      });
      expect(await snapshot(casaA)).toBe(before);

      // La prueba no pasa por credenciales rotas: el dispositivo de una MIEMBRO entra en las lecturas…
      const member = await pairDevice(ana);
      for (const procedure of householdRoutes.filter((candidate) => candidate.method === "GET" && candidate.name.startsWith("core."))) {
        expect((await call("GET", urlFor(procedure, casaA), undefined, { bearer: member })).status, procedure.name).toBe(200);
      }
      // …y un Bearer que no vale se queda en 401 en todas, antes de mirar el hogar.
      await forEachConcurrently(householdRoutes, ROUTE_CASE_CONCURRENCY, async (procedure) => {
        const reply = await call(procedure.method, urlFor(procedure, casaA), procedure.method === "GET" ? undefined : {}, { bearer: "fgd_a_inventado" });
        expect(reply.status, procedure.name).toBe(401);
      });
    }, routeWalkTimeout(6)); // Dos dispositivos ajenos × (hogar ajeno + inexistente + sesión).

    /** Crea una clave de API de ese usuario (con su sesión web) y devuelve la clave en claro. */
    async function createApiKey(user: User, householdId?: string): Promise<string> {
      const created = await call("POST", "/api/v1/me/api-keys", { name: `Clave de ${user.name}`, ...(householdId ? { householdId } : {}) }, { cookie: user.cookie });
      expect(created.status, created.text).toBe(201);
      return created.json?.["key"] as string;
    }

    it("RNF-NUC-01 (rutas de hogar), RF-NUC-142 (clave de un usuario ajeno): con la CLAVE DE API de un usuario ajeno —valga para todos sus hogares o esté limitada a uno suyo—, todas las rutas de hogar responden el mismo 404 que con su sesión y no cambian nada; la de un miembro sí entra", async () => {
      const before = await snapshot(casaA);
      const missing = createId();
      const outsiders = [
        { name: `${berta.name} (todos sus hogares)`, cookie: berta.cookie, bearer: await createApiKey(berta) },
        { name: `${berta.name} (solo Casa B)`, cookie: berta.cookie, bearer: await createApiKey(berta, casaB) },
        { name: fede.name, cookie: fede.cookie, bearer: await createApiKey(fede) },
      ];
      await forEachRouteCase(async (procedure, body) => {
        // Las dos claves de Berta se comparan con la MISMA respuesta de su sesión: se pide una vez.
        const sessionReplies = new Map<string, Promise<Reply>>();
        // Son más de 120 peticiones por clave (RF-NUC-148): el límite no es lo que se prueba aquí.
        await integrationDb().deleteFrom("core_rate_limit").where("key", "like", "api-key:%").execute();
        for (const outsider of outsiders) {
          const label = `${procedure.name} (${procedure.method} ${procedure.path}) con la clave de ${outsider.name} y ${JSON.stringify(body)}`;
          const foreign = await call(procedure.method, urlFor(procedure, casaA), body, { bearer: outsider.bearer });
          const inexistent = await call(procedure.method, urlFor(procedure, missing), body, { bearer: outsider.bearer });
          const session = sessionReplies.get(outsider.cookie) ?? call(procedure.method, urlFor(procedure, casaA), body, { cookie: outsider.cookie });
          sessionReplies.set(outsider.cookie, session);
          const withSession = await session;
          expect(foreign.status, label).toBe(404);
          expect(foreign.json, label).toMatchObject({ code: "NOT_FOUND", status: 404 });
          expect(foreign.text, label).toBe(inexistent.text);
          // Ni un byte distingue la clave de la sesión del mismo usuario.
          expect(foreign.text, label).toBe(withSession.text);
          expect(foreign.text, label).not.toContain("Casa A");
          expect(foreign.text, label).not.toContain(casaA);
        }
      });
      expect(await snapshot(casaA)).toBe(before);

      // La prueba no pasa por claves rotas: la de una MIEMBRO entra en las lecturas…
      const member = await createApiKey(ana);
      const scoped = await createApiKey(ana, casaA);
      for (const procedure of householdRoutes.filter((candidate) => candidate.method === "GET" && candidate.name.startsWith("core."))) {
        expect((await call("GET", urlFor(procedure, casaA), undefined, { bearer: member })).status, procedure.name).toBe(200);
        expect((await call("GET", urlFor(procedure, casaA), undefined, { bearer: scoped })).status, procedure.name).toBe(200);
      }
      // …y una clave que no existe se queda en 401 en todas, antes de mirar el hogar.
      await forEachConcurrently(householdRoutes, ROUTE_CASE_CONCURRENCY, async (procedure) => {
        const reply = await call(procedure.method, urlFor(procedure, casaA), procedure.method === "GET" ? undefined : {}, { bearer: `fgr_${"x".repeat(43)}` });
        expect(reply.status, procedure.name).toBe(401);
      });
    }, routeWalkTimeout(8)); // Tres claves ajenas × (hogar ajeno + inexistente) + la sesión de cada usuario.

    it("RNF-NUC-01 (rutas de hogar): sin sesión, todas las rutas de hogar responden 401 antes de mirar el hogar", async () => {
      for (const procedure of householdRoutes) {
        for (const householdId of [casaA, createId()]) {
          const reply = await call(procedure.method, urlFor(procedure, householdId), procedure.method === "GET" ? undefined : {});
          expect(reply.status, procedure.name).toBe(401);
          expect(reply.json, procedure.name).toMatchObject({ code: "UNAUTHORIZED" });
        }
      }
    });

    it("RNF-NUC-01 (rutas de hogar): quien es miembro sí entra: la prueba anterior no pasa por rutas rotas", async () => {
      for (const procedure of householdRoutes.filter((candidate) => candidate.method === "GET")) {
        const reply = await ana.get(urlFor(procedure, casaA));
        // Los módulos que el asistente dejó activos responden 200; los inactivos, 404 (guarda de módulo).
        expect([200, 404], procedure.name).toContain(reply.status);
        if (procedure.name.startsWith("core.")) expect(reply.status, procedure.name).toBe(200);
      }
    });

    it("RF-NUC-23 (hogares del usuario y último hogar): cada usuario lista solo sus hogares, con su rol y su número de miembros", async () => {
      const mine = async (user: User) => ((await user.get("/api/v1/households")).json?.["items"] ?? []) as Array<Record<string, unknown>>;
      expect((await mine(ana)).map((item) => item["id"]).sort()).toEqual([casaA, personalA].sort());
      expect((await mine(ana)).find((item) => item["id"] === casaA)).toMatchObject({ name: "Casa A", type: "HOME", status: "ACTIVE", role: "OWNER", memberCount: 4 });
      expect((await mine(ana)).find((item) => item["id"] === personalA)).toMatchObject({ type: "PERSONAL", memberCount: 1 });
      expect(await mine(berta)).toEqual([{ id: casaB, name: "Casa B", type: "HOME", status: "ACTIVE", icon: null, role: "OWNER", memberCount: 1, hasUnreadNotifications: false }]);
      expect((await mine(carlos)).map((item) => [item["id"], item["role"]])).toEqual([[casaA, "MEMBER"]]);
      expect(await mine(fede)).toEqual([]);
      expect((await call("GET", "/api/v1/households")).status).toBe(401);
    });

    it("los identificadores de otro hogar en la ruta no cruzan la frontera: un miembro ajeno es 404 y no cambia", async () => {
      const before = await snapshot(casaB);
      // Ana es OWNER de Casa A; el miembro es de Casa B.
      const update = await ana.send("PATCH", H(casaA, `/members/${members.berta}`), { displayName: "Tomada", role: "LIMITED" });
      const remove = await ana.send("DELETE", H(casaA, `/members/${members.berta}`), { anonymize: true });
      const inexistent = await ana.send("PATCH", H(casaA, `/members/${createId()}`), { displayName: "Tomada", role: "LIMITED" });
      for (const reply of [update, remove]) {
        expect(reply.status).toBe(404);
        expect(reply.json).toMatchObject({ code: "NOT_FOUND" });
      }
      expect(update.text).toBe(inexistent.text);
      expect(await snapshot(casaB)).toBe(before);
    });

    it("los identificadores de otro hogar en el CUERPO no cruzan la frontera: mandan los de la ruta y el hogar ajeno no cambia", async () => {
      const beforeA = await snapshot(casaA);
      const beforeB = await snapshot(casaB);
      // Berta, OWNER de Casa B, llama a SU hogar metiendo en el cuerpo los identificadores de Casa A.
      const attempts = [
        await berta.send("PATCH", H(casaB), { householdId: casaA, id: casaA, name: "Casa tomada" }),
        await berta.send("POST", H(casaB, "/status"), { householdId: casaA, status: "ARCHIVED" }),
        await berta.send("POST", H(casaB, "/members"), { householdId: casaA, displayName: "Infiltrado" }),
        await berta.send("PATCH", H(casaB, `/members/${members.berta}`), { householdId: casaA, memberId: members.carlos, displayName: "Tomado" }),
        await berta.send("PUT", H(casaB, "/modules/pets"), { householdId: casaA, moduleId: "expenses", enabled: false }),
        await berta.send("DELETE", H(casaB, `/members/${members.berta}`), { householdId: casaA, memberId: members.carlos }),
      ];
      // Cada intento, o se rechaza, o se aplica al hogar de la RUTA (el de Berta); nunca a Casa A.
      for (const reply of attempts) expect([200, 201, 400, 404, 409, 422]).toContain(reply.status);
      expect(await snapshot(casaA)).toBe(beforeA);
      // Deshace lo que sí se aplicó en su propio hogar, para el resto de la batería.
      const after = await householdRow(casaB);
      if (after.status === "ARCHIVED") expect((await berta.send("POST", H(casaB, "/status"), { status: "ACTIVE" })).status).toBe(200);
      await integrationDb().deleteFrom("core_member").where("householdId", "=", casaB).where("userId", "is", null).execute();
      await integrationDb().updateTable("core_household").set({ name: "Casa B" }).where("id", "=", casaB).execute();
      await integrationDb().updateTable("core_member").set({ displayName: "Berta" }).where("id", "=", members.berta).execute();
      await berta.send("PUT", H(casaB, "/modules/pets"), { enabled: true });
      expect(beforeB).toContain("Casa B");
      expect((await memberRow(members.berta)).status).toBe("ACTIVE");
    });

    it("RF-NUC-30 (lista y orden; sin correo): la lista de miembros solo trae los del hogar, en orden estable, y nunca correo ni datos de la cuenta", async () => {
      const list = await carlos.get(H(casaA, "/members"));
      expect(list.status).toBe(200);
      const items = list.json?.["items"] as Array<Record<string, unknown>>;
      expect(items.map((item) => item["displayName"])).toEqual(["Ana", "Dani", "Carlos", "Eva"]);
      expect(items.map((item) => item["isSelf"])).toEqual([false, false, true, false]);
      for (const item of items) {
        expect(Object.keys(item).sort()).toEqual(["avatar", "color", "displayName", "hasAccount", "id", "isSelf", "joinedAt", "leftAt", "role", "status"]);
      }
      expect(list.text).not.toMatch(/@fogarr\.test|password|userId/);
      expect(list.text).not.toContain("Berta");
      // Orden: `joinedAt` y, a igualdad, `id`.
      const rows = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).orderBy("joinedAt").orderBy("id").execute();
      expect(items.map((item) => item["id"])).toEqual(rows.map((row) => row.id));
    });
  });

  // ------------------------------------------------------------------ Permisos por rol

  describe("permisos por rol", () => {
    it("RF-NUC-24 (sin moneda), RF-NUC-25, RF-NUC-32 (nombre y rol), RF-NUC-34 (reglas de rol; sin evento), RF-NUC-38, RF-NUC-56: un MEMBER y un LIMITED reciben 403 en cada escritura y nada cambia", async () => {
      const before = await snapshot(casaA);
      for (const user of [carlos, eva]) {
        const writes: Array<[string, Reply]> = [
          ["households.update", await user.send("PATCH", H(casaA), { name: "Mía" })],
          ["households.setStatus", await user.send("POST", H(casaA, "/status"), { status: "ARCHIVED" })],
          ["members.create", await user.send("POST", H(casaA, "/members"), { displayName: "Niño" })],
          ["members.update (otro)", await user.send("PATCH", H(casaA, `/members/${members.dani}`), { displayName: "Otro" })],
          ["members.update (rol de otro)", await user.send("PATCH", H(casaA, `/members/${members.dani}`), { role: "LIMITED" })],
          ["members.update (rol propio)", await user.send("PATCH", H(casaA, `/members/${user === carlos ? members.carlos : members.eva}`), { role: "OWNER" })],
          ["members.remove (otro)", await user.send("DELETE", H(casaA, `/members/${members.dani}`), {})],
          ["modules.set", await user.send("PUT", H(casaA, "/modules/pets"), { enabled: true })],
        ];
        for (const [name, reply] of writes) {
          expect(reply.status, `${user.name}: ${name}`).toBe(403);
          expect(reply.json, `${user.name}: ${name}`).toMatchObject({ code: "FORBIDDEN", status: 403 });
        }
      }
      expect(await snapshot(casaA)).toBe(before);
    });

    it("RF-NUC-25: archivar exige OWNER: un ADMIN recibe 403", async () => {
      const reply = await dani.send("POST", H(casaA, "/status"), { status: "ARCHIVED" });
      expect(reply.status).toBe(403);
      expect((await householdRow(casaA)).status).toBe("ACTIVE");
    });

    it("los permisos efectivos de `households.get` son los de cada rol", async () => {
      const permissions = async (user: User) => ((await user.get(H(casaA))).json?.["permissions"] ?? []) as string[];
      const owner = await permissions(ana);
      const admin = await permissions(dani);
      const member = await permissions(carlos);
      expect(owner).toEqual(expect.arrayContaining(["core.household.archive", "core.household.update", "core.member.manage", "core.household.manageModules"]));
      expect(admin).toEqual(expect.arrayContaining(["core.household.update", "core.member.manage", "core.member.createManaged", "core.household.manageModules"]));
      expect(admin).not.toContain("core.household.archive");
      expect(member).toContain("core.household.read");
      for (const key of ["core.household.update", "core.member.manage", "core.household.manageModules", "core.household.archive"]) expect(member).not.toContain(key);
    });

    it("RF-NUC-24 (sin moneda): un ADMIN cambia nombre, zona horaria, idioma e icono; la moneda no se toca y una zona inventada se rechaza", async () => {
      const updated = await dani.send("PATCH", H(casaA), { name: "  Casa de Ana  ", timezone: "Atlantic/Canary", locale: "gl", icon: "🏡", currency: "USD" });
      expect(updated.status).toBe(200);
      expect(updated.json).toMatchObject({ id: casaA, name: "Casa de Ana", timezone: "Atlantic/Canary", locale: "gl", icon: "🏡", currency: "EUR" });
      expect(await householdRow(casaA)).toMatchObject({ name: "Casa de Ana", timezone: "Atlantic/Canary", locale: "gl", icon: "🏡", currency: "EUR" });
      expect((await dani.send("PATCH", H(casaA), { timezone: "Marte/Olimpo" })).status).toBe(422);
      expect((await dani.send("PATCH", H(casaA), { name: "" })).status).toBe(400);
      expect((await dani.send("PATCH", H(casaA), { name: "x".repeat(61) })).status).toBe(400);
      expect((await householdRow(casaA)).timezone).toBe("Atlantic/Canary");
      const restored = await ana.send("PATCH", H(casaA), { name: "Casa A", timezone: "Europe/Madrid", locale: "es", icon: null });
      expect(restored.json).toMatchObject({ name: "Casa A", icon: null });
    });
  });

  // ------------------------------------------------------------------ Crear hogares

  describe("crear hogares", () => {
    it("RF-NUC-21 (alta; sin evento ni efímeros), RF-NUC-60: el creador queda como OWNER activo y el hogar nace con los módulos por defecto de su tipo", async () => {
      const group = await fede.send("POST", "/api/v1/households", { name: "  Piso  ", type: "GROUP" });
      expect(group.status).toBe(201);
      expect(group.json).toMatchObject({ name: "Piso", type: "GROUP", status: "ACTIVE", role: "OWNER", memberCount: 1 });
      const id = String(group.json?.["id"]);
      expect(await householdRow(id)).toMatchObject({ name: "Piso", type: "GROUP", status: "ACTIVE", timezone: "Europe/Madrid", currency: "EUR", locale: "es" });
      const owners = await integrationDb().selectFrom("core_member").select(["userId", "role", "status", "displayName"]).where("householdId", "=", id).execute();
      expect(owners).toEqual([{ userId: fede.id, role: "OWNER", status: "ACTIVE", displayName: "Fede" }]);
      expect(await moduleRows(id)).toEqual(["expenses:true", "lists:true"]);
      // Un hogar HOME nace con todos los módulos que su descriptor activa por defecto.
      expect(await moduleRows(casaB)).toEqual(
        registry.descriptors.filter((descriptor) => descriptor.defaultEnabled.HOME).map((descriptor) => `${descriptor.id}:true`).sort(),
      );
      // Quien lo crea entra; los demás, 404.
      expect((await fede.get(H(id))).json).toMatchObject({ id, type: "GROUP", member: { role: "OWNER", displayName: "Fede" } });
      expect((await ana.get(H(id))).status).toBe(404);
    });

    it("RF-NUC-21 (alta; sin evento ni efímeros): zona horaria, moneda e idioma se pueden indicar; sin ellos valen los de la instancia", async () => {
      const custom = await fede.send("POST", "/api/v1/households", { name: "Illa", type: "HOME", timezone: "Atlantic/Canary", currency: "GBP", locale: "gl" });
      expect(custom.status).toBe(201);
      expect(await householdRow(String(custom.json?.["id"]))).toMatchObject({ timezone: "Atlantic/Canary", currency: "GBP", locale: "gl" });
      const other = createApp(await bootstrap(registry, env({ FOGARR_DEFAULT_TIMEZONE: "America/Bogota", FOGARR_DEFAULT_CURRENCY: "COP", FOGARR_DEFAULT_LOCALE: "en" })));
      const defaults = await call("POST", "/api/v1/households", { name: "Lejos", type: "GROUP" }, { cookie: fede.cookie, server: other });
      expect(await householdRow(String(defaults.json?.["id"]))).toMatchObject({ timezone: "America/Bogota", currency: "COP", locale: "en" });
    });

    it("RF-NUC-21 (alta; sin evento ni efímeros): nombre obligatorio de 1 a 60 caracteres, tipo creable y zona horaria existente", async () => {
      const count = async () => (await integrationDb().selectFrom("core_household").select("id").execute()).length;
      const before = await count();
      for (const body of [{ type: "HOME" }, { name: "   ", type: "HOME" }, { name: "x".repeat(61), type: "HOME" }, { name: "Mío", type: "PERSONAL" }, { name: "Sin tipo" }, { name: "X", type: "HOME", currency: "euros" }]) {
        expect((await fede.send("POST", "/api/v1/households", body)).status, JSON.stringify(body)).toBe(400);
      }
      expect((await fede.send("POST", "/api/v1/households", { name: "X", type: "HOME", timezone: "Marte/Olimpo" })).status).toBe(422);
      expect(await count()).toBe(before);
    });

    it("RF-NUC-21 (alta; sin evento ni efímeros): EPHEMERAL responde 403 FEATURE_DISABLED, también con FOGARR_EPHEMERAL_ENABLED=true, y `meta` anuncia que no hay efímeros", async () => {
      const enabled = createApp(await bootstrap(registry, env({ FOGARR_EPHEMERAL_ENABLED: "true" })));
      for (const server of [app, enabled]) {
        const reply = await call("POST", "/api/v1/households", { name: "Viaje", type: "EPHEMERAL" }, { cookie: fede.cookie, server });
        expect(reply.status).toBe(403);
        expect(reply.json).toMatchObject({ code: "FEATURE_DISABLED" });
        const meta = await call("GET", "/api/v1/meta", undefined, { server });
        expect(meta.json).toMatchObject({ features: { ephemeral: false } });
      }
      expect(await integrationDb().selectFrom("core_household").select("id").where("type", "=", "EPHEMERAL").execute()).toEqual([]);
    });

    it("RF-NUC-21 (alta; sin evento ni efímeros): un usuario puede crear y pertenecer a varios hogares; sin sesión, 401", async () => {
      expect((((await fede.get("/api/v1/households")).json?.["items"] ?? []) as unknown[]).length).toBeGreaterThanOrEqual(3);
      expect((await call("POST", "/api/v1/households", { name: "Anónimo", type: "HOME" })).status).toBe(401);
    });
  });

  // ------------------------------------------------------------------ Miembros y roles

  describe("miembros y roles", () => {
    const role = async (memberId: string) => (await memberRow(memberId)).role;
    const setRole = (user: User, memberId: string, newRole: string) => user.send("PATCH", H(casaA, `/members/${memberId}`), { role: newRole, password: PASSWORD });

    it("RF-NUC-34 (reglas de rol; sin evento): un ADMIN cambia roles entre MEMBER y LIMITED y nada más", async () => {
      expect((await setRole(dani, members.carlos, "LIMITED")).json).toMatchObject({ id: members.carlos, role: "LIMITED" });
      expect((await setRole(dani, members.carlos, "MEMBER")).status).toBe(200);
      for (const [target, newRole] of [[members.carlos, "ADMIN"], [members.carlos, "OWNER"], [members.ana, "ADMIN"], [members.ana, "MEMBER"]] as const) {
        const reply = await setRole(dani, target, newRole);
        expect(reply.status, `${target} → ${newRole}`).toBe(403);
        expect(reply.json).toMatchObject({ code: "FORBIDDEN" });
      }
      expect(await role(members.carlos)).toBe("MEMBER");
      expect(await role(members.ana)).toBe("OWNER");
    });

    it("RF-NUC-34 (reglas de rol; sin evento): nadie se sube el rol a sí mismo, ni un ADMIN a OWNER ni un MEMBER a ADMIN", async () => {
      expect((await setRole(dani, members.dani, "OWNER")).status).toBe(403);
      expect((await setRole(carlos, members.carlos, "ADMIN")).status).toBe(403);
      expect((await setRole(eva, members.eva, "MEMBER")).status).toBe(403);
      // Tampoco se lo baja un ADMIN: retirar ADMIN es cosa de un OWNER.
      expect((await setRole(dani, members.dani, "MEMBER")).status).toBe(403);
      expect(await role(members.dani)).toBe("ADMIN");
      expect(await role(members.carlos)).toBe("MEMBER");
      expect(await role(members.eva)).toBe("LIMITED");
    });

    it("RF-NUC-34 (reglas de rol; sin evento): GUEST no se asigna a mano y un rol inventado no pasa la validación", async () => {
      expect((await setRole(ana, members.carlos, "GUEST")).status).toBe(400);
      expect((await setRole(ana, members.carlos, "SUPERADMIN")).status).toBe(400);
      expect(await role(members.carlos)).toBe("MEMBER");
    });

    it("RF-NUC-34 (reglas de rol; sin evento): solo un OWNER concede y retira ADMIN, y el cambio vale en la siguiente petición del afectado", async () => {
      // Carlos, MEMBER, no puede activar módulos…
      expect((await carlos.send("PUT", H(casaA, "/modules/lists"), { enabled: true })).status).toBe(403);
      expect((await setRole(ana, members.carlos, "ADMIN")).json).toMatchObject({ role: "ADMIN" });
      // …y con la MISMA sesión, recién ascendido, sí.
      expect((await carlos.send("PUT", H(casaA, "/modules/lists"), { enabled: true })).status).toBe(200);
      expect((await carlos.get(H(casaA))).json).toMatchObject({ member: { role: "ADMIN" } });
      expect((await setRole(ana, members.carlos, "MEMBER")).status).toBe(200);
      expect((await carlos.send("PUT", H(casaA, "/modules/lists"), { enabled: true })).status).toBe(403);
    });

    it("RF-NUC-35 (último OWNER; sin transferencia): degradar al último OWNER activo devuelve 409 LAST_OWNER", async () => {
      for (const newRole of ["ADMIN", "MEMBER", "LIMITED"]) {
        const reply = await setRole(ana, members.ana, newRole);
        expect(reply.status).toBe(409);
        expect(reply.json).toMatchObject({ code: "LAST_OWNER", status: 409 });
      }
      expect(await role(members.ana)).toBe("OWNER");
    });

    it("RF-NUC-35 (último OWNER; sin transferencia): el último OWNER no puede salir del hogar ni ser expulsado", async () => {
      const leave = await ana.send("DELETE", H(casaA, `/members/${members.ana}`), {});
      expect(leave.status).toBe(409);
      expect(leave.json).toMatchObject({ code: "LAST_OWNER" });
      // Un ADMIN no puede expulsar a un OWNER (403), y aunque pudiera, es el último.
      expect((await dani.send("DELETE", H(casaA, `/members/${members.ana}`), {})).status).toBe(403);
      expect(await memberRow(members.ana)).toMatchObject({ status: "ACTIVE", role: "OWNER", leftAt: null });
    });

    it("RF-NUC-35 (último OWNER; sin transferencia): puede haber varios OWNER; con dos, uno puede degradarse, y dos degradaciones simultáneas no dejan el hogar sin propietario", async () => {
      expect((await setRole(ana, members.dani, "OWNER")).json).toMatchObject({ role: "OWNER" });
      // Los dos propietarios se degradan a la vez (cada uno a sí mismo y al otro, en carrera).
      for (let round = 0; round < 5; round += 1) {
        const replies = await Promise.all([setRole(ana, members.ana, "ADMIN"), setRole(dani, members.dani, "ADMIN")]);
        const owners = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).where("role", "=", "OWNER").where("status", "=", "ACTIVE").execute();
        expect(owners.length, `ronda ${round}: ${replies.map((reply) => reply.status).join(",")}`).toBe(1);
        expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
        expect(replies.find((reply) => reply.status === 409)?.json).toMatchObject({ code: "LAST_OWNER" });
        // Se deja como estaba: los dos OWNER (lo hace quien haya quedado como propietario).
        const owner = owners[0]?.id === members.ana ? ana : dani;
        // Dar la propiedad pide la contraseña, con un tope de intentos que aquí se supera.
        await integrationDb().deleteFrom("core_rate_limit").execute();
        expect((await setRole(owner, owners[0]?.id === members.ana ? members.dani : members.ana, "OWNER")).status).toBe(200);
      }
      // Con dos propietarios, uno deja de serlo sin problema.
      expect((await setRole(dani, members.dani, "ADMIN")).status).toBe(200);
      expect(await role(members.ana)).toBe("OWNER");
      expect(await role(members.dani)).toBe("ADMIN");
    });

    it("RF-NUC-41 (nombre): cada miembro cambia su propio nombre; el de otro, solo con core.member.manage", async () => {
      expect((await eva.send("PATCH", H(casaA, `/members/${members.eva}`), { displayName: "  Eva M.  " })).json).toMatchObject({ displayName: "Eva M.", role: "LIMITED", isSelf: true });
      expect((await eva.send("PATCH", H(casaA, `/members/${members.carlos}`), { displayName: "Otro" })).status).toBe(403);
      expect((await dani.send("PATCH", H(casaA, `/members/${members.ana}`), { displayName: "Ana G." })).json).toMatchObject({ displayName: "Ana G.", role: "OWNER", isSelf: false });
      expect((await memberRow(members.carlos)).displayName).toBe("Carlos");
      // Cambiar el nombre en un hogar no toca el usuario ni sus otros hogares.
      expect((await integrationDb().selectFrom("core_user").select("name").where("id", "=", ana.id).executeTakeFirstOrThrow()).name).toBe("Ana");
      await dani.send("PATCH", H(casaA, `/members/${members.ana}`), { displayName: "Ana" });
      await eva.send("PATCH", H(casaA, `/members/${members.eva}`), { displayName: "Eva" });
    });

    let managed = "";

    it("RF-NUC-32 (nombre y rol): un ADMIN crea miembros sin cuenta, solo MEMBER o LIMITED, que aparecen con hasAccount: false", async () => {
      const created = await dani.send("POST", H(casaA, "/members"), { displayName: " Nico ", role: "LIMITED" });
      expect(created.status).toBe(201);
      expect(created.json).toMatchObject({ displayName: "Nico", role: "LIMITED", status: "ACTIVE", hasAccount: false, isSelf: false });
      managed = String(created.json?.["id"]);
      expect(await memberRow(managed)).toMatchObject({ householdId: casaA, userId: null, role: "LIMITED" });
      expect((await dani.send("POST", H(casaA, "/members"), { displayName: "Abuela" })).json).toMatchObject({ role: "MEMBER", hasAccount: false });
      for (const forbiddenRole of ["ADMIN", "OWNER", "GUEST"]) {
        expect((await ana.send("POST", H(casaA, "/members"), { displayName: "Jefe", role: forbiddenRole })).status).toBe(400);
      }
      const list = (await carlos.get(H(casaA, "/members"))).json?.["items"] as Array<Record<string, unknown>>;
      expect(list.filter((item) => item["hasAccount"] === false).map((item) => item["displayName"])).toEqual(["Nico", "Abuela"]);
    });

    it("RF-NUC-32 (nombre y rol): un miembro sin cuenta no puede ascender a ADMIN ni a OWNER (409 POLICY_NOT_ALLOWED)", async () => {
      for (const newRole of ["ADMIN", "OWNER"]) {
        const reply = await setRole(ana, managed, newRole);
        expect(reply.status).toBe(409);
        expect(reply.json).toMatchObject({ code: "POLICY_NOT_ALLOWED" });
      }
      expect((await setRole(dani, managed, "MEMBER")).json).toMatchObject({ role: "MEMBER", hasAccount: false });
    });

    it("RF-NUC-20 (reglas del hogar personal), RF-NUC-32 (nombre y rol): el hogar personal no admite miembros sin cuenta (409 POLICY_NOT_ALLOWED)", async () => {
      const reply = await ana.send("POST", H(personalA, "/members"), { displayName: "Niño" });
      expect(reply.status).toBe(409);
      expect(reply.json).toMatchObject({ code: "POLICY_NOT_ALLOWED" });
      expect(await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", personalA).execute()).toHaveLength(1);
    });

    it("RF-NUC-31: el tope de miembros activos se comprueba con el hogar bloqueado: dos altas simultáneas en el último hueco dejan entrar a una (409 HOUSEHOLD_FULL)", async () => {
      const active = async () => (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casaA).where("status", "=", "ACTIVE").execute()).length;
      const current = await active();
      const tight = createApp(await bootstrap(registry, env({ FOGARR_MAX_MEMBERS: String(current + 1) })));
      const add = (name: string) => call("POST", H(casaA, "/members"), { displayName: name }, { cookie: ana.cookie, server: tight });
      const replies = await Promise.all([add("Uno"), add("Dos"), add("Tres")]);
      expect(replies.map((reply) => reply.status).sort()).toEqual([201, 409, 409]);
      expect(replies.find((reply) => reply.status === 409)?.json).toMatchObject({ code: "HOUSEHOLD_FULL", status: 409 });
      expect(await active()).toBe(current + 1);
      // Lleno: ni una más. Al salir alguien, vuelve a haber hueco.
      expect((await add("Cuatro")).status).toBe(409);
    });

    it("RF-NUC-38: un ADMIN expulsa a MEMBER y LIMITED pero no a otro ADMIN ni a un OWNER; la respuesta dice si se anonimizó de verdad", async () => {
      await setRole(ana, members.carlos, "ADMIN");
      expect((await dani.send("DELETE", H(casaA, `/members/${members.carlos}`), {})).status).toBe(403);
      expect((await dani.send("DELETE", H(casaA, `/members/${members.ana}`), {})).status).toBe(403);
      expect((await memberRow(members.carlos)).status).toBe("ACTIVE");
      await setRole(ana, members.carlos, "MEMBER");

      // Sin cuenta y con `anonymize`: se anonimiza.
      const anonymous = await dani.send("DELETE", H(casaA, `/members/${managed}`), { anonymize: true });
      expect(anonymous.status).toBe(200);
      expect(anonymous.json).toEqual({ id: managed, status: "REMOVED", anonymized: true });
      const removed = await memberRow(managed);
      expect(removed).toMatchObject({ status: "REMOVED", displayName: "Antiguo miembro" });
      expect(removed.leftAt).toBeInstanceOf(Date);

      // Con cuenta, `anonymize` no se aplica y la respuesta lo dice.
      const withAccount = await dani.send("DELETE", H(casaA, `/members/${members.eva}`), { anonymize: true });
      expect(withAccount.json).toEqual({ id: members.eva, status: "REMOVED", anonymized: false });
      expect(await memberRow(members.eva)).toMatchObject({ status: "REMOVED", displayName: "Eva" });
      // La fila nunca se borra; expulsar dos veces es 404.
      expect((await dani.send("DELETE", H(casaA, `/members/${members.eva}`), {})).status).toBe(404);
    });

    it("RF-NUC-39 (404 tras la baja): tras la baja, el hogar responde 404 a ese usuario en todas sus rutas y desaparece de su lista", async () => {
      expect((await eva.get(H(casaA))).status).toBe(404);
      expect((await eva.get(H(casaA, "/members"))).status).toBe(404);
      expect((await eva.send("PATCH", H(casaA, `/members/${members.eva}`), { displayName: "Sigo aquí" })).status).toBe(404);
      expect((await eva.get("/api/v1/households")).json).toMatchObject({ items: [] });
      expect((await eva.get("/api/v1/me")).json).toMatchObject({ households: [] });
      // Los inactivos solo salen si se piden, con su estado.
      const all = (await ana.get(H(casaA, "/members?includeInactive=true"))).json?.["items"] as Array<Record<string, unknown>>;
      expect(all.find((item) => item["id"] === members.eva)).toMatchObject({ status: "REMOVED", displayName: "Eva" });
      const active = (await ana.get(H(casaA, "/members?includeInactive=false"))).json?.["items"] as Array<Record<string, unknown>>;
      expect(active.some((item) => item["id"] === members.eva)).toBe(false);
    });

    it("RF-NUC-37 (salida; sin avisos ni evento): cualquier miembro con cuenta sale del hogar por la misma ruta: queda LEFT, con leftAt y sin borrar la fila", async () => {
      const gone = await carlos.send("DELETE", H(casaA, `/members/${members.carlos}`), { anonymize: true });
      expect(gone.status).toBe(200);
      expect(gone.json).toEqual({ id: members.carlos, status: "LEFT", anonymized: false });
      const row = await memberRow(members.carlos);
      expect(row).toMatchObject({ status: "LEFT", displayName: "Carlos", userId: carlos.id });
      expect(row.leftAt).toBeInstanceOf(Date);
      expect((await carlos.get(H(casaA))).status).toBe(404);
    });

    it("RF-NUC-20 (reglas del hogar personal), RF-NUC-37 (salida; sin avisos ni evento): del hogar personal no se puede salir (409 POLICY_NOT_ALLOWED)", async () => {
      const own = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", personalA).executeTakeFirstOrThrow()).id;
      const reply = await ana.send("DELETE", H(personalA, `/members/${own}`), {});
      expect(reply.status).toBe(409);
      expect(reply.json).toMatchObject({ code: "POLICY_NOT_ALLOWED" });
      expect((await memberRow(own)).status).toBe("ACTIVE");
    });
  });

  // ------------------------------------------------------------------ Módulos

  describe("módulos por hogar", () => {
    const setModule = (user: User, householdId: string, moduleId: string, enabled: boolean) => user.send("PUT", H(householdId, `/modules/${moduleId}`), { enabled });

    it("RF-NUC-58 (API, navegación y datos): al desactivar un módulo su API responde 404, desaparece de los permisos y sus datos se conservan; al reactivarlo vuelve todo", async () => {
      const listId = createId();
      await seedReplicated([casaB], (trx) => trx.insertInto("lists_list").values({ id: listId, householdId: casaB, name: "Compra" }).execute());
      const lists = () => berta.get(H(casaB, "/lists/lists"));
      expect((await lists()).status).toBe(200);
      expect((await lists()).text).toContain("Compra");

      const off = await setModule(berta, casaB, "lists", false);
      expect(off.status).toBe(200);
      expect(off.json).toMatchObject({ id: "lists", enabled: false, allowed: true });
      const gone = await lists();
      expect(gone.status).toBe(404);
      expect(gone.json).toMatchObject({ code: "NOT_FOUND" });
      // El mismo 404 que un hogar que no existe: no se distingue «módulo inactivo».
      expect(gone.text).toBe((await berta.get(H(createId(), "/lists/lists"))).text);
      const detail = (await berta.get(H(casaB))).json as { modules: Array<{ id: string; enabled: boolean }>; permissions: string[] };
      expect(detail.modules.find((module) => module.id === "lists")).toMatchObject({ enabled: false });
      expect(detail.permissions.some((key) => key.startsWith("lists."))).toBe(false);
      // Los datos siguen en la base de datos.
      expect(await integrationDb().selectFrom("lists_list").select("name").where("id", "=", listId).executeTakeFirst()).toEqual({ name: "Compra" });
      const row = await integrationDb().selectFrom("core_household_module").select(["enabled", "disabledAt"]).where("householdId", "=", casaB).where("moduleId", "=", "lists").executeTakeFirstOrThrow();
      expect(row.enabled).toBe(false);
      expect(row.disabledAt).toBeInstanceOf(Date);

      expect((await setModule(berta, casaB, "lists", true)).json).toMatchObject({ id: "lists", enabled: true });
      expect((await lists()).text).toContain("Compra");
    });

    it("RF-NUC-57 (estado, lifecycle y API; sin evento): activar deja enabled y enabledAt, ejecuta lifecycle.onEnable con el módulo ya activo y la API del módulo responde sin reiniciar nada", async () => {
      await setModule(berta, casaB, "pets", false);
      lifecycleCalls.length = 0;
      expect((await berta.get(H(casaB, "/pets/pets"))).status).toBe(404);
      const on = await setModule(berta, casaB, "pets", true);
      expect(on.json).toMatchObject({ id: "pets", enabled: true });
      expect((await berta.get(H(casaB, "/pets/pets"))).status).toBe(200);
      const row = await integrationDb().selectFrom("core_household_module").select(["enabled", "enabledAt"]).where("householdId", "=", casaB).where("moduleId", "=", "pets").executeTakeFirstOrThrow();
      expect(row.enabled).toBe(true);
      expect(row.enabledAt).toBeInstanceOf(Date);
      expect(lifecycleCalls).toEqual([`enable:${casaB}:true`]);
      // Repetirlo no cambia nada ni vuelve a ejecutar el ciclo de vida.
      expect((await setModule(berta, casaB, "pets", true)).status).toBe(200);
      expect(lifecycleCalls).toHaveLength(1);
      await setModule(berta, casaB, "pets", false);
      expect(lifecycleCalls).toEqual([`enable:${casaB}:true`, `disable:${casaB}:false`]);
      await setModule(berta, casaB, "pets", true);
    });

    it("RF-NUC-56: activar un módulo que el tipo de hogar no admite devuelve 409 MODULE_NOT_ALLOWED; uno desconocido, 404", async () => {
      const before = await moduleRows(personalA);
      for (const moduleId of ["vehicles", "maintenance"]) {
        const reply = await setModule(ana, personalA, moduleId, true);
        expect(reply.status, moduleId).toBe(409);
        expect(reply.json).toMatchObject({ code: "MODULE_NOT_ALLOWED", status: 409 });
      }
      expect(await moduleRows(personalA)).toEqual(before);
      expect((await setModule(ana, casaA, "inventado", true)).status).toBe(404);
      expect((await setModule(ana, casaA, "core", true)).status).toBe(404);
      expect((await ana.send("PUT", H(casaA, "/modules/lists"), { enabled: "sí" })).status).toBe(400);
    });

    it("RF-NUC-20 (reglas del hogar personal), RF-NUC-56: la lista de módulos marca cuáles admite el tipo de hogar: el personal, Gastos, Listas y Mascotas, y este nace desactivado", async () => {
      const items = (await ana.get(H(personalA, "/modules"))).json?.["items"] as Array<{ id: string; allowed: boolean; enabled: boolean }>;
      expect(items.filter((item) => item.allowed).map((item) => item.id).sort()).toEqual(["expenses", "lists", "pets"]);
      expect(items.filter((item) => item.enabled).map((item) => item.id).sort()).toEqual(["expenses", "lists"]);
    });

    it("RF-NUC-60, RF-NUC-56: Mascotas nace desactivado en un hogar PERSONAL o GROUP, y lo activa quien gestiona los módulos", async () => {
      const group = String((await ana.send("POST", "/api/v1/households", { name: "Peña", type: "GROUP" })).json?.["id"]);
      for (const household of [personalA, group]) {
        expect((await moduleRows(household)).filter((row) => row.startsWith("pets"))).toEqual([]);
        expect((await ana.get(H(household, "/pets/pets"))).status).toBe(404);
        const on = await setModule(ana, household, "pets", true);
        expect(on.status, on.text).toBe(200);
        expect((await ana.get(H(household, "/pets/pets"))).status).toBe(200);
        await setModule(ana, household, "pets", false);
      }
    });

    it("RF-NUC-57 (transacción): si un módulo no se puede preparar, ni se activa ni se crea el hogar", async () => {
      const broken = defineRegistry(
        registry.manifests.map((manifest): ServerModuleManifest =>
          manifest.descriptor.id === "lists"
            ? { ...manifest, lifecycle: { onEnable: async () => async () => Promise.reject(new Error("no se puede preparar")) } }
            : manifest,
        ),
      );
      const server = createApp(await bootstrap(broken, env()));
      const households = async () => (await integrationDb().selectFrom("core_household").select("id").execute()).length;
      const before = await households();
      expect((await call("POST", "/api/v1/households", { name: "A medias", type: "HOME" }, { cookie: berta.cookie, server })).status).toBe(500);
      expect(await households()).toBe(before);

      await setModule(berta, casaB, "lists", false);
      expect((await call("PUT", H(casaB, "/modules/lists"), { enabled: true }, { cookie: berta.cookie, server })).status).toBe(500);
      expect(await moduleRows(casaB)).toContain("lists:false");
      await setModule(berta, casaB, "lists", true);
      expect(await moduleRows(casaB)).toContain("lists:true");
    });

    it("RF-NUC-55 (FOGARR_DISABLED_MODULES): un módulo en FOGARR_DISABLED_MODULES no aparece en ningún hogar, no se puede activar y sus rutas devuelven 404", async () => {
      const without = createApp(await bootstrap(registry, env({ FOGARR_DISABLED_MODULES: "lists" })));
      const as = (user: User) => ({
        get: (path: string) => call("GET", path, undefined, { cookie: user.cookie, server: without }),
        send: (method: string, path: string, body: unknown) => call(method, path, body, { cookie: user.cookie, server: without }),
      });
      // En Casa B «Listas» está activado en la base de datos, y aun así no existe.
      expect(await moduleRows(casaB)).toContain("lists:true");
      expect((await as(berta).get(H(casaB, "/lists/lists"))).status).toBe(404);
      const detail = (await as(berta).get(H(casaB))).json as { modules: Array<{ id: string }>; permissions: string[] };
      expect(detail.modules.map((module) => module.id)).not.toContain("lists");
      expect(detail.permissions.some((key) => key.startsWith("lists."))).toBe(false);
      const listed = (await as(berta).get(H(casaB, "/modules"))).json?.["items"] as Array<{ id: string }>;
      expect(listed.map((module) => module.id)).not.toContain("lists");
      expect((await as(berta).send("PUT", H(casaB, "/modules/lists"), { enabled: true })).status).toBe(404);
      // Un hogar nuevo tampoco nace con él.
      const created = await as(fede).send("POST", "/api/v1/households", { name: "Sin listas", type: "GROUP" });
      expect(await moduleRows(String(created.json?.["id"]))).toEqual(["expenses:true"]);
      // Los demás módulos siguen funcionando.
      expect((await as(berta).get(H(casaB, "/expenses/expenses"))).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Hogar archivado

  describe("hogar archivado", () => {
    let nico = "";

    it("RF-NUC-25: archivar sella archivedAt y deja el hogar visible, en solo lectura", async () => {
      nico = String((await ana.send("POST", H(casaA, "/members"), { displayName: "Nico" })).json?.["id"]);
      const archived = await ana.send("POST", H(casaA, "/status"), { status: "ARCHIVED" });
      expect(archived.status).toBe(200);
      expect(archived.json).toMatchObject({ id: casaA, status: "ARCHIVED" });
      const row = await householdRow(casaA);
      expect(row.status).toBe("ARCHIVED");
      expect(row.archivedAt).toBeInstanceOf(Date);
      // Las lecturas siguen funcionando, también las de los módulos.
      for (const path of ["", "/members", "/modules", "/expenses/expenses"]) expect((await dani.get(H(casaA, path))).status, path).toBe(200);
      expect((((await ana.get("/api/v1/households")).json?.["items"] ?? []) as Array<Record<string, unknown>>).find((item) => item["id"] === casaA)).toMatchObject({ status: "ARCHIVED" });
    });

    it("RF-NUC-25: en ARCHIVED toda escritura del núcleo devuelve 409 HOUSEHOLD_NOT_WRITABLE a quien tendría permiso, y 403 a quien no", async () => {
      const before = await snapshot(casaA);
      const writes: Array<[string, Reply]> = [
        ["households.update", await ana.send("PATCH", H(casaA), { name: "Otra" })],
        ["members.create", await ana.send("POST", H(casaA, "/members"), { displayName: "Niño" })],
        ["members.update (rol)", await ana.send("PATCH", H(casaA, `/members/${nico}`), { role: "LIMITED" })],
        ["members.update (nombre propio)", await ana.send("PATCH", H(casaA, `/members/${members.ana}`), { displayName: "Ana G." })],
        ["members.update (nombre propio, ADMIN)", await dani.send("PATCH", H(casaA, `/members/${members.dani}`), { displayName: "Dani G." })],
        ["members.remove (expulsar)", await ana.send("DELETE", H(casaA, `/members/${nico}`), {})],
        ["modules.set", await ana.send("PUT", H(casaA, "/modules/pets"), { enabled: false })],
        ["modules.set (ADMIN)", await dani.send("PUT", H(casaA, "/modules/pets"), { enabled: false })],
      ];
      for (const [name, reply] of writes) {
        expect(reply.status, name).toBe(409);
        expect(reply.json, name).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE", status: 409 });
      }
      // Un ADMIN sigue sin poder cambiar el estado: eso es 403, no 409.
      expect((await dani.send("POST", H(casaA, "/status"), { status: "ACTIVE" })).status).toBe(403);
      expect(await snapshot(casaA)).toBe(before);
      const permissions = (await ana.get(H(casaA))).json?.["permissions"] as string[];
      expect(permissions).toContain("core.household.archive");
      expect(permissions).not.toContain("core.household.update");
      expect(permissions).not.toContain("core.member.manage");
    });

    it("RF-NUC-25: la identidad, ARCHIVED → SETTLING y los destinos que no existen se rechazan (409 INVALID_TRANSITION, o validación)", async () => {
      const again = await ana.send("POST", H(casaA, "/status"), { status: "ARCHIVED" });
      expect(again.status).toBe(409);
      expect(again.json).toMatchObject({ code: "INVALID_TRANSITION", status: 409 });
      const settling = await ana.send("POST", H(casaA, "/status"), { status: "SETTLING" });
      expect(settling.status).toBe(409);
      expect(settling.json).toMatchObject({ code: "INVALID_TRANSITION", data: { from: "ARCHIVED", to: "SETTLING" } });
      expect((await householdRow(casaA)).status).toBe("ARCHIVED");
      expect((await ana.send("POST", H(casaA, "/status"), { status: "DELETED" })).status).toBe(400);
      const active = await berta.send("POST", H(casaB, "/status"), { status: "ACTIVE" });
      expect(active.status).toBe(409);
      expect(active.json).toMatchObject({ code: "INVALID_TRANSITION" });
    });

    it("RF-NUC-37 (salida; sin avisos ni evento): de un hogar archivado se puede salir", async () => {
      const gone = await dani.send("DELETE", H(casaA, `/members/${members.dani}`), {});
      expect(gone.status).toBe(200);
      expect(gone.json).toMatchObject({ status: "LEFT" });
      expect((await dani.get(H(casaA))).status).toBe(404);
      // El último OWNER, tampoco archivado.
      expect((await ana.send("DELETE", H(casaA, `/members/${members.ana}`), {})).status).toBe(409);
    });

    it("RF-NUC-25: reabrir (ARCHIVED → ACTIVE) anula archivedAt y devuelve las escrituras", async () => {
      const reopened = await ana.send("POST", H(casaA, "/status"), { status: "ACTIVE" });
      expect(reopened.status).toBe(200);
      expect(reopened.json).toMatchObject({ status: "ACTIVE" });
      expect(await householdRow(casaA)).toMatchObject({ status: "ACTIVE", archivedAt: null });
      expect((await ana.send("PATCH", H(casaA, `/members/${nico}`), { role: "LIMITED" })).status).toBe(200);
    });

    it("RF-NUC-20 (reglas del hogar personal): el hogar personal no se puede archivar ni pasar a SETTLING (409 POLICY_NOT_ALLOWED) y sigue ACTIVE", async () => {
      for (const status of ["ARCHIVED", "SETTLING"] as const) {
        const reply = await ana.send("POST", H(personalA, "/status"), { status });
        expect(reply.status, status).toBe(409);
        expect(reply.json, status).toMatchObject({ code: "POLICY_NOT_ALLOWED" });
      }
      expect((await householdRow(personalA)).status).toBe("ACTIVE");
    });

    it("RF-NUC-25 (SETTLING): ACTIVE → SETTLING → ARCHIVED → ACTIVE y SETTLING → ACTIVE; en SETTLING el núcleo sigue escribible, archivedAt solo se sella al archivar", async () => {
      const settling = await ana.send("POST", H(casaA, "/status"), { status: "SETTLING" });
      expect(settling.status, settling.text).toBe(200);
      expect(settling.json).toMatchObject({ status: "SETTLING" });
      expect(await householdRow(casaA)).toMatchObject({ status: "SETTLING", archivedAt: null });
      // El núcleo no cambia en SETTLING: ajustes y miembros se siguen escribiendo, y los permisos son los de ACTIVE.
      expect((await ana.send("PATCH", H(casaA), { icon: "🧾" })).status).toBe(200);
      expect((await ana.send("PATCH", H(casaA, `/members/${nico}`), { displayName: "Nico S." })).status).toBe(200);
      expect((await ana.get(H(casaA))).json?.["permissions"]).toEqual(expect.arrayContaining(["core.household.update", "core.member.manage", "expenses.expense.create"]));
      expect((((await ana.get("/api/v1/households")).json?.["items"] ?? []) as Array<Record<string, unknown>>).find((item) => item["id"] === casaA)).toMatchObject({ status: "SETTLING" });

      const archived = await ana.send("POST", H(casaA, "/status"), { status: "ARCHIVED" });
      expect(archived.status, archived.text).toBe(200);
      expect((await householdRow(casaA)).archivedAt).toBeInstanceOf(Date);
      expect((await ana.send("POST", H(casaA, "/status"), { status: "ACTIVE" })).status).toBe(200);
      expect(await householdRow(casaA)).toMatchObject({ status: "ACTIVE", archivedAt: null });

      expect((await ana.send("POST", H(casaA, "/status"), { status: "SETTLING" })).status).toBe(200);
      const back = await ana.send("POST", H(casaA, "/status"), { status: "ACTIVE" });
      expect(back.status, back.text).toBe(200);
      expect(await householdRow(casaA)).toMatchObject({ status: "ACTIVE", archivedAt: null });
    });

    it("RF-NUC-25: en ARCHIVED los permisos efectivos del propietario se quedan en las lecturas más cambiar el estado, borrar y exportar, también los de los módulos", async () => {
      await berta.send("POST", H(casaB, "/status"), { status: "ARCHIVED" });
      const permissions = (await berta.get(H(casaB))).json?.["permissions"] as string[];
      expect(permissions.length).toBeGreaterThan(0);
      expect(permissions.filter((key) => !key.endsWith(".read")).sort()).toEqual(["core.household.archive", "core.household.delete", "core.household.export", "core.search.use"]);
      await berta.send("POST", H(casaB, "/status"), { status: "ACTIVE" });
    });
  });
});
