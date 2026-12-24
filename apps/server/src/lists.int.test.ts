import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { integrationDatabaseAvailable, integrationDb, seedReplicated, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";
import { onMemberLeft } from "@/modules/lists/server/on-member-left";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Listas de extremo a extremo contra PostgreSQL REAL (docs/spec/03-listas.md, apartados
// 3.1–3.5, MVP): el arranque de verdad (`bootstrap` + `createApp`) en memoria, sobre una base
// de datos recién migrada. El aislamiento entre hogares de TODAS las rutas de Listas lo
// recorre la batería genérica de `households.int.test.ts`; aquí están la privacidad (una
// lista privada no existe para nadie más, tampoco para el OWNER), los permisos por rol, la
// concurrencia, la actividad y el ciclo de vida del módulo.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface User {
  id: string;
  name: string;
  cookie: string;
  get(path: string): Promise<Reply>;
  send(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply>;
}

interface ItemView {
  id: string;
  name: string;
  quantity: string | null;
  unit: string | null;
  note: string | null;
  aisleKey: string | null;
  isChecked: boolean;
  checkedByMemberId: string | null;
  checkedAt: string | null;
  assignedToMemberId: string | null;
  sortOrder: number;
}

interface ListView {
  id: string;
  name: string;
  type: string;
  visibility: string;
  description: string | null;
  ownerMemberId: string | null;
  sortOrder: number;
  itemCount: number;
  checkedCount: number;
  myPendingCount: number;
  revision: number;
  archivedAt: string | null;
}

describe.skipIf(!integrationDatabaseAvailable())("listas: listas, elementos, privacidad y colaboración (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-lists-"));

  async function call(method: string, url: string, body?: unknown, options: { cookie?: string; headers?: Record<string, string> } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN, ...options.headers };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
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
    cookie,
    get: (url) => call("GET", url, undefined, { cookie }),
    send: (method, url, body = {}, headers = {}) => call(method, url, body, { cookie, headers }),
  });

  let passwordHash = "";
  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  async function join(householdId: string, displayName: string, role: MemberRole, user?: User): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user?.id ?? null, displayName, role }).execute();
    return id;
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;
  const L = (rest = "") => H(casa, `/lists${rest}`);

  // Casa: Ana (OWNER), Dani (ADMIN), Carlos (MEMBER), Eva (LIMITED) y Nico, un niño sin cuenta.
  // Otra: un segundo hogar de Ana, para cruzar identificadores.
  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;
  let casa = "";
  let otra = "";
  const m = { ana: "", dani: "", carlos: "", eva: "", nico: "", otraAna: "" };

  async function newList(user: User, body: Record<string, unknown>, householdId = casa): Promise<ListView> {
    const reply = await user.send("POST", H(householdId, "/lists/lists"), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as ListView;
  }
  async function addItem(user: User, listId: string, body: Record<string, unknown>): Promise<ItemView> {
    const reply = await user.send("POST", L(`/lists/${listId}/items`), body);
    expect(reply.status, reply.text).toBe(201);
    return (reply.json?.["item"] ?? null) as unknown as ItemView;
  }
  async function snapshotOf(user: User, listId: string): Promise<{ list: ListView; items: ItemView[]; revision: number }> {
    const reply = await user.get(L(`/lists/${listId}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as unknown as { list: ListView; items: ItemView[]; revision: number };
  }
  async function indexOf(user: User, query = "", householdId = casa): Promise<ListView[]> {
    const reply = await user.get(H(householdId, `/lists/lists${query}`));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json?.["items"] ?? []) as ListView[];
  }
  async function activityOf(user: User, householdId = casa): Promise<Array<Record<string, unknown>>> {
    const reply = await user.get(H(householdId, "/activity?limit=100"));
    expect(reply.status, reply.text).toBe(200);
    return (reply.json?.["items"] ?? []) as Array<Record<string, unknown>>;
  }

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_lists");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: ORIGIN,
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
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
    casa = String(setup.json?.["householdId"]);
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    m.ana = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", casa).executeTakeFirstOrThrow()).id;

    [dani, carlos, eva] = (await Promise.all(["Dani", "Carlos", "Eva"].map(createUser))) as [User, User, User];
    m.dani = await join(casa, "Dani", "ADMIN", dani);
    m.carlos = await join(casa, "Carlos", "MEMBER", carlos);
    m.eva = await join(casa, "Eva", "LIMITED", eva);
    m.nico = await join(casa, "Nico", "LIMITED");

    const other = await ana.send("POST", "/api/v1/households", { name: "Otra", type: "HOME" });
    expect(other.status, other.text).toBe(201);
    otra = String(other.json?.["id"]);
    m.otraAna = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", otra).executeTakeFirstOrThrow()).id;
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ 3.1 Listas

  describe("listas", () => {
    it("RF-LIS-01 CA1, CA2: con solo el nombre nace una lista de la compra del hogar, al final del orden; los nombres pueden repetirse", async () => {
      const first = await newList(carlos, { name: "  Súper  " });
      expect(first).toMatchObject({ name: "Súper", type: "SHOPPING", visibility: "HOUSEHOLD", ownerMemberId: null, description: null, itemCount: 0, checkedCount: 0, revision: 0, archivedAt: null });
      const second = await newList(carlos, { name: "Súper" });
      expect(second.sortOrder).toBe(first.sortOrder + 1);
      expect(second.id).not.toBe(first.id);
    });

    it("RF-LIS-01 CA3: nombre vacío o de más de 60 caracteres → 422 VALIDATION_ERROR con el campo", async () => {
      for (const name of ["   ", "x".repeat(61)]) {
        const reply = await carlos.send("POST", L("/lists"), { name });
        expect(reply.status, name).toBe(422);
        expect(reply.json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "name" } });
      }
      const description = await carlos.send("POST", L("/lists"), { name: "Con descripción", description: "x".repeat(201) });
      expect(description.json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "description" } });
      const blank = await newList(carlos, { name: "Descripción vacía", description: "   " });
      expect(blank.description).toBeNull();
    });

    it("RF-LIS-01 CA4: el tipo no se puede cambiar (422 LIST_TYPE_IMMUTABLE); un parche sin campos reconocidos → 422 NOTHING_TO_UPDATE (RF-LIS-03 CA1)", async () => {
      const list = await newList(carlos, { name: "Maleta", type: "PACKING" });
      const change = await carlos.send("PATCH", L(`/lists/${list.id}`), { type: "TODO" });
      expect(change.status).toBe(422);
      expect(change.json).toMatchObject({ code: "LIST_TYPE_IMMUTABLE" });
      const nothing = await carlos.send("PATCH", L(`/lists/${list.id}`), {});
      expect(nothing.json).toMatchObject({ code: "NOTHING_TO_UPDATE" });
      // El mismo tipo no es un cambio.
      expect((await carlos.send("PATCH", L(`/lists/${list.id}`), { type: "PACKING", name: "Maleta grande" })).status).toBe(200);
    });

    it("RF-LIS-03 CA1, RF-LIS-16 CA1: renombrar cambia la lista y sube su revisión; repetir el mismo cambio no la sube", async () => {
      const list = await newList(carlos, { name: "Antes" });
      const renamed = await carlos.send("PATCH", L(`/lists/${list.id}`), { name: "Después", color: "#AABBCC", icon: "ShoppingCart" });
      expect(renamed.status, renamed.text).toBe(200);
      expect(renamed.json).toMatchObject({ name: "Después", color: "#aabbcc", icon: "ShoppingCart", revision: list.revision + 1 });
      const same = await carlos.send("PATCH", L(`/lists/${list.id}`), { name: "Después" });
      expect(same.json?.["revision"]).toBe(list.revision + 1);
      const badColor = await carlos.send("PATCH", L(`/lists/${list.id}`), { color: "rojo" });
      expect(badColor.json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "color" } });
    });

    it("RF-LIS-03 CA2, RF-LIS-32 CA1: archivar la saca del índice, la deja de solo lectura (409 LIST_ARCHIVED) y se puede restaurar", async () => {
      const list = await newList(carlos, { name: "Para archivar" });
      const item = await addItem(carlos, list.id, { name: "Algo" });
      const archived = await carlos.send("POST", L(`/lists/${list.id}/archive`));
      expect(archived.status, archived.text).toBe(200);
      expect(archived.json?.["archivedAt"]).toEqual(expect.any(String));
      expect((await carlos.send("POST", L(`/lists/${list.id}/archive`))).status).toBe(200);

      expect((await indexOf(carlos)).map((entry) => entry.id)).not.toContain(list.id);
      expect((await indexOf(carlos, "?archived=true")).map((entry) => entry.id)).toContain(list.id);
      // Se sigue leyendo.
      expect((await snapshotOf(carlos, list.id)).items).toHaveLength(1);

      const writes = [
        ["PATCH", `/lists/${list.id}`, { name: "No" }],
        ["POST", `/lists/${list.id}/items`, { name: "No" }],
        ["PATCH", `/lists/${list.id}/items/${item.id}`, { name: "No" }],
        ["DELETE", `/lists/${list.id}/items/${item.id}`, {}],
        ["POST", `/lists/${list.id}/items/${item.id}/check`, {}],
        ["POST", `/lists/${list.id}/items/${item.id}/uncheck`, {}],
        ["PUT", `/lists/${list.id}/items/order`, { order: [item.id] }],
        ["POST", `/lists/${list.id}/clear-checked`, {}],
        ["POST", `/lists/${list.id}/reset`, {}],
      ] as const;
      for (const [method, rest, body] of writes) {
        const reply = await carlos.send(method, L(rest), body);
        expect(reply.status, `${method} ${rest}`).toBe(409);
        expect(reply.json?.["code"], `${method} ${rest}`).toBe("LIST_ARCHIVED");
      }

      const restored = await carlos.send("POST", L(`/lists/${list.id}/restore`));
      expect(restored.json?.["archivedAt"]).toBeNull();
      expect((await carlos.send("PATCH", L(`/lists/${list.id}`), { name: "Restaurada" })).status).toBe(200);
    });

    it("RF-LIS-03 CA3, CA4: un MEMBER solo borra las listas que creó; ADMIN y OWNER, cualquiera; el borrado arrastra los elementos", async () => {
      const ofCarlos = await newList(carlos, { name: "De Carlos" });
      await addItem(carlos, ofCarlos.id, { name: "Uno" });
      const ofDani = await newList(dani, { name: "De Dani" });
      const forbidden = await carlos.send("DELETE", L(`/lists/${ofDani.id}`));
      expect(forbidden.status).toBe(403);
      expect((await carlos.send("DELETE", L(`/lists/${ofCarlos.id}`))).json).toEqual({ deleted: true });
      expect(await integrationDb().selectFrom("lists_item").select("id").where("listId", "=", ofCarlos.id).execute()).toEqual([]);
      expect((await carlos.get(L(`/lists/${ofCarlos.id}`))).status).toBe(404);
      const ofCarlos2 = await newList(carlos, { name: "Otra de Carlos" });
      expect((await dani.send("DELETE", L(`/lists/${ofCarlos2.id}`))).status).toBe(200);
      expect((await ana.send("DELETE", L(`/lists/${ofDani.id}`))).status).toBe(200);
      // Borrar otra vez: ya no existe.
      expect((await ana.send("DELETE", L(`/lists/${ofDani.id}`))).json).toMatchObject({ code: "LIST_NOT_FOUND" });
    });

    it("RF-LIS-04 CA1, CA2: reordenar reescribe 1..n; los visibles no incluidos van al final en su orden y los desconocidos se ignoran", async () => {
      const before = await indexOf(ana);
      const ids = before.map((entry) => entry.id);
      expect(ids.length).toBeGreaterThanOrEqual(3);
      const [a, b, c] = ids as [string, string, string];
      const reply = await ana.send("PUT", L("/lists/order"), { order: [c, createId(), a, c] });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.json).toEqual({ reordered: ids.length });
      const after = await indexOf(ana);
      expect(after.map((entry) => entry.id)).toEqual([c, a, ...ids.filter((id) => id !== a && id !== c)]);
      expect(after.map((entry) => entry.sortOrder)).toEqual(after.map((_, index) => index + 1));
      expect(after.map((entry) => entry.id)).toContain(b);
    });

    it("RF-LIS-05 CA1, CA2, CA3: el índice trae los recuentos calculados en el servidor, en orden, y filtra por tipo", async () => {
      const list = await newList(carlos, { name: "Con recuentos" });
      await addItem(carlos, list.id, { name: "Para Carlos", assignedToMemberId: m.carlos });
      await addItem(carlos, list.id, { name: "Para Dani", assignedToMemberId: m.dani });
      const done = await addItem(carlos, list.id, { name: "Hecho", assignedToMemberId: m.carlos });
      await carlos.send("POST", L(`/lists/${list.id}/items/${done.id}/check`));
      const entry = (await indexOf(carlos)).find((candidate) => candidate.id === list.id);
      expect(entry).toMatchObject({ itemCount: 3, checkedCount: 1, myPendingCount: 1, pendingAssigneeIds: [m.carlos, m.dani].sort() });
      const forDani = (await indexOf(dani)).find((candidate) => candidate.id === list.id);
      expect(forDani?.myPendingCount).toBe(1);

      const index = await indexOf(carlos);
      const sorted = [...index].sort((x, y) => x.sortOrder - y.sortOrder);
      expect(index.map((x) => x.id)).toEqual(sorted.map((x) => x.id));

      await newList(carlos, { name: "Tareas", type: "TODO" });
      const todos = await indexOf(carlos, "?type=TODO");
      expect(todos.length).toBeGreaterThan(0);
      expect(todos.every((x) => x.type === "TODO")).toBe(true);
      expect((await carlos.get(L("/lists?type=RECETA"))).status).toBe(400);
    });

    it("RF-LIS-06 CA1, RF-NUC-56 (listas): con el módulo desactivado todo responde 404; al activarlo en un hogar sin listas crea «Compra», y reactivarlo no crea otra", async () => {
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Módulos", type: "HOME" })).json?.["id"]);
      const X = (rest: string) => H(household, `/lists${rest}`);
      // El hogar ya nace con la suya (CA3): se quita para partir de uno sin listas.
      await seedReplicated([household], async (trx) => expect(await trx.deleteFrom("lists_list").where("householdId", "=", household).returning("id").execute()).toHaveLength(1));
      const toggle = (enabled: boolean) => ana.send("PUT", H(household, "/modules/lists"), { enabled });

      expect((await toggle(false)).status).toBe(200);
      for (const [method, rest] of [
        ["GET", "/lists"],
        ["POST", "/lists"],
        ["GET", `/lists/${createId()}`],
        ["GET", "/aisles"],
        ["PUT", "/lists/order"],
      ] as const) {
        const reply = method === "GET" ? await ana.get(X(rest)) : await ana.send(method, X(rest), { name: "No", order: [] });
        expect(reply.status, `${method} ${rest}`).toBe(404);
      }

      expect((await toggle(true)).status).toBe(200);
      const lists = await indexOf(ana, "", household);
      expect(lists).toHaveLength(1);
      expect(lists[0]).toMatchObject({ name: "Compra", type: "SHOPPING", visibility: "HOUSEHOLD" });

      await toggle(false);
      await toggle(true);
      expect(await indexOf(ana, "", household)).toHaveLength(1);
      // Tampoco si la única lista está archivada.
      await ana.send("POST", X(`/lists/${lists[0]?.id}/archive`));
      await toggle(false);
      await toggle(true);
      expect(await indexOf(ana, "?archived=true", household)).toHaveLength(1);
      expect(await indexOf(ana, "", household)).toHaveLength(0);
    });

    it("RF-LIS-06: el nombre de la lista predeterminada sale del idioma del hogar", async () => {
      const english = String((await ana.send("POST", "/api/v1/households", { name: "English", type: "HOME", locale: "en" })).json?.["id"]);
      expect((await indexOf(ana, "", english)).map((list) => list.name)).toEqual(["Shopping"]);
    });

    it("RF-LIS-06 CA3, RF-NUC-57: un hogar recién creado con el módulo activo tiene exactamente una lista, del hogar, vacía y a nombre de quien lo creó, y desactivar y reactivar no añade otra", async () => {
      for (const type of ["HOME", "GROUP"] as const) {
        const household = String((await ana.send("POST", "/api/v1/households", { name: `Nuevo ${type}`, type })).json?.["id"]);
        const lists = await indexOf(ana, "", household);
        expect(lists, type).toHaveLength(1);
        expect(lists[0]).toMatchObject({ name: "Compra", type: "SHOPPING", visibility: "HOUSEHOLD", ownerMemberId: null });
        expect(await integrationDb().selectFrom("lists_item").select("id").where("householdId", "=", household).execute()).toEqual([]);
        const row = await integrationDb().selectFrom("lists_list").innerJoin("core_member", "core_member.id", "lists_list.createdByMemberId").select("core_member.userId").where("lists_list.householdId", "=", household).executeTakeFirstOrThrow();
        expect(row.userId).toBe(ana.id);
        expect((await activityOf(ana, household)).filter((entry) => entry["event"] === "lists.list.created")).toHaveLength(1);
        await ana.send("PUT", H(household, "/modules/lists"), { enabled: false });
        await ana.send("PUT", H(household, "/modules/lists"), { enabled: true });
        expect(await indexOf(ana, "", household)).toHaveLength(1);
      }
    });

    it("RF-LIS-06, RF-NUC-57: varias activaciones simultáneas en un hogar sin listas crean una sola, exista o no ya la fila del módulo", async () => {
      for (const existing of [true, false]) {
        const household = String((await ana.send("POST", "/api/v1/households", { name: "Carrera", type: "HOME" })).json?.["id"]);
        await seedReplicated([household], (trx) => trx.deleteFrom("lists_list").where("householdId", "=", household).execute());
        if (existing) await ana.send("PUT", H(household, "/modules/lists"), { enabled: false });
        else await integrationDb().deleteFrom("core_household_module").where("householdId", "=", household).where("moduleId", "=", "lists").execute();
        const replies = await Promise.all([1, 2, 3, 4].map(() => ana.send("PUT", H(household, "/modules/lists"), { enabled: true })));
        expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
        expect(await indexOf(ana, "", household), String(existing)).toHaveLength(1);
      }
    });

    it("pasillos: `aisles.list` devuelve el vocabulario de sistema en su orden", async () => {
      const reply = await eva.get(L("/aisles"));
      expect(reply.status).toBe(200);
      const items = (reply.json?.["items"] ?? []) as Array<{ key: string; sortOrder: number }>;
      expect(items.map((aisle) => aisle.key)).toEqual(["produce", "dairy_eggs", "meat_fish", "bakery", "frozen", "pantry", "beverages", "household_hygiene", "other"]);
    });
  });

  // ------------------------------------------------------------------ Privacidad

  describe("privacidad (RF-LIS-02)", () => {
    let secret: ListView;
    let secretItem: ItemView;

    beforeAll(async () => {
      secret = await newList(carlos, { name: "Regalo sorpresa para Ana", visibility: "PRIVATE" });
      secretItem = await addItem(carlos, secret.id, { name: "Perfume caro" });
    });

    it("RF-LIS-02 CA1: una lista privada es de quien la crea, que la ve y la usa con normalidad", async () => {
      expect(secret).toMatchObject({ visibility: "PRIVATE", ownerMemberId: m.carlos });
      expect((await indexOf(carlos)).map((list) => list.id)).toContain(secret.id);
      expect((await snapshotOf(carlos, secret.id)).items.map((item) => item.name)).toEqual(["Perfume caro"]);
      const row = await integrationDb().selectFrom("lists_list").select(["ownerMemberId", "visibility"]).where("id", "=", secret.id).executeTakeFirstOrThrow();
      expect(row).toEqual({ ownerMemberId: m.carlos, visibility: "PRIVATE" });
    });

    it("RF-LIS-02 CA1 (pregunta 5): para todos los demás, también el OWNER y el ADMIN, no existe: ni en el índice ni por identificador, con el mismo 404 que una lista inexistente, en TODAS las rutas", async () => {
      const missing = createId();
      const routes = (listId: string, itemId: string) =>
        [
          ["GET", `/lists/${listId}`, undefined],
          ["PATCH", `/lists/${listId}`, { name: "Tomada", visibility: "HOUSEHOLD" }],
          ["DELETE", `/lists/${listId}`, {}],
          ["POST", `/lists/${listId}/archive`, {}],
          ["POST", `/lists/${listId}/restore`, {}],
          ["POST", `/lists/${listId}/clear-checked`, {}],
          ["POST", `/lists/${listId}/reset`, {}],
          ["POST", `/lists/${listId}/items`, { name: "Colado" }],
          ["PATCH", `/lists/${listId}/items/${itemId}`, { name: "Colado" }],
          ["DELETE", `/lists/${listId}/items/${itemId}`, {}],
          ["POST", `/lists/${listId}/items/${itemId}/check`, {}],
          ["POST", `/lists/${listId}/items/${itemId}/uncheck`, {}],
          ["PUT", `/lists/${listId}/items/order`, { order: [itemId] }],
          ["POST", `/lists/${listId}/sections`, { name: "Colada" }],
          ["PUT", `/lists/${listId}/sections/order`, { order: [itemId] }],
          ["PATCH", `/lists/${listId}/sections/${itemId}`, { name: "Colada" }],
          ["DELETE", `/lists/${listId}/sections/${itemId}`, {}],
          ["GET", `/suggestions?excludeListId=${listId}`, undefined],
        ] as const;
      const before = JSON.stringify(await snapshotOf(carlos, secret.id));
      for (const user of [ana, dani, eva]) {
        expect((await indexOf(user)).map((list) => list.id), user.name).not.toContain(secret.id);
        expect((await indexOf(user, "?archived=true")).map((list) => list.id), user.name).not.toContain(secret.id);
        const ghostRoutes = routes(missing, createId());
        for (const [index, [method, rest, body]] of routes(secret.id, secretItem.id).entries()) {
          const [, ghostRest, ghostBody] = ghostRoutes[index] as (typeof ghostRoutes)[number];
          const reply = method === "GET" ? await user.get(L(rest)) : await user.send(method, L(rest), body);
          const ghost = method === "GET" ? await user.get(L(ghostRest)) : await user.send(method, L(ghostRest), ghostBody);
          // Eva (LIMITED) no tiene permiso de editar: el 403 del permiso llega antes y es el mismo para las dos.
          expect([404, 403], `${user.name} ${method} ${rest}`).toContain(reply.status);
          expect(reply.status, `${user.name} ${method} ${rest}`).toBe(ghost.status);
          expect(reply.json, `${user.name} ${method} ${rest}`).toEqual(ghost.json);
          expect(reply.text).not.toContain("Regalo");
          expect(reply.text).not.toContain("Perfume");
        }
      }
      // Nada cambió.
      expect(JSON.stringify(await snapshotOf(carlos, secret.id))).toBe(before);
      // Reordenar las listas no la mueve aunque se pida por su identificador.
      await ana.send("PUT", L("/lists/order"), { order: [secret.id] });
      expect(JSON.stringify(await snapshotOf(carlos, secret.id))).toBe(before);
    });

    it("RF-LIS-02 CA1: `core.entities.resolve` no la resuelve (ni sus elementos) para nadie más, tampoco para el OWNER", async () => {
      const refs = [
        { moduleId: "lists", entityType: "list", entityId: secret.id },
        { moduleId: "lists", entityType: "listItem", entityId: secretItem.id },
      ];
      const owner = await carlos.send("POST", H(casa, "/entities/resolve"), { refs });
      expect(owner.status, owner.text).toBe(200);
      expect(owner.text).toContain("Regalo sorpresa para Ana");
      expect(owner.text).toContain("Perfume caro");
      const ghost = await ana.send("POST", H(casa, "/entities/resolve"), { refs: [{ moduleId: "lists", entityType: "list", entityId: createId() }, { moduleId: "lists", entityType: "listItem", entityId: createId() }] });
      for (const user of [ana, dani, eva]) {
        const reply = await user.send("POST", H(casa, "/entities/resolve"), { refs });
        expect(reply.status).toBe(200);
        expect(reply.text, user.name).not.toContain("Regalo");
        expect(reply.text, user.name).not.toContain("Perfume");
        expect((reply.json?.["items"] as unknown[] | undefined)?.length).toBe((ghost.json?.["items"] as unknown[] | undefined)?.length);
      }
    });

    it("RF-LIS-02 CA1, apartado 9.1: la actividad del hogar no deja rastro de una lista privada (ni título ni referencia), ni para el OWNER", async () => {
      await carlos.send("PATCH", L(`/lists/${secret.id}`), { name: "Regalo sorpresa para Ana (2)" });
      await carlos.send("POST", L(`/lists/${secret.id}/items/${secretItem.id}/check`));
      await carlos.send("POST", L(`/lists/${secret.id}/clear-checked`));
      await carlos.send("POST", L(`/lists/${secret.id}/archive`));
      await carlos.send("POST", L(`/lists/${secret.id}/restore`));
      for (const user of [ana, carlos]) {
        const activity = await activityOf(user);
        expect(JSON.stringify(activity), user.name).not.toContain("Regalo");
        expect(JSON.stringify(activity), user.name).not.toContain(secret.id);
      }
      expect(await integrationDb().selectFrom("core_activity").select("id").where("refId", "=", secret.id).execute()).toEqual([]);
      expect(await integrationDb().selectFrom("core_activity").select("id").where("summaryParams", "is not", null).where((eb) => eb(eb.cast("summaryParams", "text"), "like", "%Regalo%")).execute()).toEqual([]);
    });

    describe("una lista del hogar que pasa a ser privada (RF-LIS-02, RF-NUC-110)", () => {
      let shared: ListView;
      let household: string;
      const PL = (rest: string) => H(household, `/lists${rest}`);
      const entriesOf = async (user: User, query = "") => (await user.get(H(household, `/activity?limit=100${query}`))).json?.["items"] as Array<{ id: string; event: string; ref: { entityId: string } | null }>;
      const mentions = async (user: User) => JSON.stringify(await entriesOf(user)).includes("Despedida");

      beforeAll(async () => {
        household = String((await ana.send("POST", "/api/v1/households", { name: "Actividad", type: "HOME" })).json?.["id"]);
        await join(household, "Carlos", "MEMBER", carlos);
        await join(household, "Dani", "ADMIN", dani);
        shared = await newList(carlos, { name: "Despedida de Ana" }, household);
        await carlos.send("PATCH", PL(`/lists/${shared.id}`), { name: "Despedida de Ana en mayo" });
        await newList(dani, { name: "Ferretería" }, household);
      });

      it("RF-LIS-02 CA1: mientras es del hogar, todos ven lo que se anotó de ella", async () => {
        for (const user of [ana, carlos, dani]) expect(await mentions(user), user.name).toBe(true);
      });

      it("RF-LIS-02 CA1: al pasar a privada deja de verse para todos menos su propietario, también para el OWNER y pidiéndola por su referencia; lo demás sigue", async () => {
        expect((await carlos.send("PATCH", PL(`/lists/${shared.id}`), { visibility: "PRIVATE" })).status).toBe(200);
        for (const user of [ana, dani]) {
          const entries = await entriesOf(user);
          expect(JSON.stringify(entries), user.name).not.toContain("Despedida");
          expect(JSON.stringify(entries), user.name).not.toContain(shared.id);
          expect(await entriesOf(user, `&refModule=lists&refType=list&refId=${shared.id}`), user.name).toEqual([]);
          expect(JSON.stringify(entries), user.name).toContain("Ferretería");
        }
        expect(await mentions(carlos)).toBe(true);
      });

      it("RF-LIS-02, RF-NUC-110: ocultarla no rompe la paginación: todas las páginas van llenas, no se repite ni falta ninguna y no se nota el hueco", async () => {
        const all = (await entriesOf(ana)).map((entry) => entry.id);
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const reply = await ana.get(H(household, `/activity?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`));
          expect(reply.status).toBe(200);
          const items = reply.json?.["items"] as Array<{ id: string }>;
          expect(items).toHaveLength(1);
          seen.push(...items.map((item) => item.id));
          cursor = reply.json?.["nextCursor"] as string | null;
        } while (cursor);
        expect(seen).toEqual(all);
      });

      it("RF-LIS-02 CA1: con Listas desactivado tampoco se enseña", async () => {
        await ana.send("PUT", H(household, "/modules/lists"), { enabled: false });
        expect(await mentions(ana)).toBe(false);
        expect(JSON.stringify(await entriesOf(ana))).toContain("Ferretería");
        await ana.send("PUT", H(household, "/modules/lists"), { enabled: true });
      });

      it("RF-LIS-02 CA1: si vuelve a ser del hogar, su historia vuelve a verse; borrarla siendo privada no la descubre", async () => {
        await carlos.send("PATCH", PL(`/lists/${shared.id}`), { visibility: "HOUSEHOLD" });
        expect(await mentions(ana)).toBe(true);
        await carlos.send("PATCH", PL(`/lists/${shared.id}`), { visibility: "PRIVATE" });
        expect((await carlos.send("DELETE", PL(`/lists/${shared.id}`))).status).toBeLessThan(300);
        for (const user of [ana, dani, carlos]) expect(await mentions(user), user.name).toBe(false);
      });

      it("RF-LIS-02 CA1, RF-NUC-110: renombrar una lista privada y pasarla al hogar en la misma edición no descubre cómo se llamaba", async () => {
        const secret = await newList(carlos, { name: "Regalo secreto", description: "Un reloj", visibility: "PRIVATE" }, household);
        expect((await carlos.send("PATCH", PL(`/lists/${secret.id}`), { name: "Cosas", description: null, visibility: "HOUSEHOLD" })).status).toBe(200);
        const entries = await entriesOf(ana, `&refModule=lists&refType=list&refId=${secret.id}`);
        expect(entries).toMatchObject([{ event: "lists.list.updated", changes: { visibility: { from: "PRIVATE", to: "HOUSEHOLD" } } }]);
        expect(JSON.stringify(entries)).not.toMatch(/Regalo|reloj/);
        // Ya a la vista de todos, los cambios se anotan enteros.
        await carlos.send("PATCH", PL(`/lists/${secret.id}`), { name: "Recados" });
        expect(JSON.stringify(await entriesOf(ana))).toContain("Recados");
      });

      it("RF-LIS-02, RF-NUC-110: la historia de una lista borrada cuando era de todos se conserva", async () => {
        const gone = await newList(ana, { name: "Barbacoa" }, household);
        expect((await ana.send("DELETE", PL(`/lists/${gone.id}`))).status).toBeLessThan(300);
        expect((await entriesOf(dani, `&refModule=lists&refType=list&refId=${gone.id}`)).map((entry) => entry.event).sort()).toEqual(["lists.list.created", "lists.list.deleted"]);
      });
    });

    it("RF-LIS-02 CA2: pasarla al hogar solo puede su propietario; a privada, solo quien la creó o un ADMIN/OWNER, y pasa a ser suyo", async () => {
      const shared = await newList(carlos, { name: "Compartida de Carlos" });
      // Dani (ADMIN) la hace privada: pasa a ser de Dani y Carlos, que la creó, deja de verla.
      const byAdmin = await dani.send("PATCH", L(`/lists/${shared.id}`), { visibility: "PRIVATE" });
      expect(byAdmin.status, byAdmin.text).toBe(200);
      expect(byAdmin.json).toMatchObject({ visibility: "PRIVATE", ownerMemberId: m.dani });
      expect((await carlos.get(L(`/lists/${shared.id}`))).status).toBe(404);
      // Solo Dani la devuelve al hogar.
      expect((await dani.send("PATCH", L(`/lists/${shared.id}`), { visibility: "HOUSEHOLD" })).json).toMatchObject({ visibility: "HOUSEHOLD", ownerMemberId: null });
      // Un MEMBER que no la creó no puede hacerla privada.
      const ofDani = await newList(dani, { name: "De Dani, del hogar" });
      expect((await carlos.send("PATCH", L(`/lists/${ofDani.id}`), { visibility: "PRIVATE" })).status).toBe(403);
      // Ni siquiera con `RESTRICTED` (v1): la entrada lo rechaza.
      expect((await carlos.send("PATCH", L(`/lists/${shared.id}`), { visibility: "RESTRICTED" })).status).toBe(400);
      expect((await carlos.send("POST", L("/lists"), { name: "Restringida", visibility: "RESTRICTED" })).status).toBe(400);
    });

    it("RF-LIS-02 CA3: la base de datos rechaza una privada sin propietario", async () => {
      await expect(integrationDb().insertInto("lists_list").values({ id: createId(), householdId: casa, name: "Rota", visibility: "PRIVATE" }).execute()).rejects.toThrow();
    });

    it("RF-LIS-15 CA2: en una lista privada solo se asigna al propietario", async () => {
      const toOther = await carlos.send("POST", L(`/lists/${secret.id}/items`), { name: "Asignado", assignedToMemberId: m.dani });
      expect(toOther.status).toBe(422);
      expect(toOther.json).toMatchObject({ code: "ASSIGNEE_NOT_ALLOWED" });
      expect((await carlos.send("POST", L(`/lists/${secret.id}/items`), { name: "Para mí", assignedToMemberId: m.carlos })).status).toBe(201);
    });
  });

  // ------------------------------------------------------------------ 3.2 Elementos

  describe("elementos", () => {
    let list: ListView;
    beforeAll(async () => {
      list = await newList(ana, { name: "Compra de la semana" });
    });

    it("RF-LIS-07 CA3, CA4, RF-LIS-16 CA1: añadir pone el elemento al final, admite nombres repetidos y sube la revisión", async () => {
      const before = (await snapshotOf(ana, list.id)).revision;
      const first = await ana.send("POST", L(`/lists/${list.id}/items`), { name: "  Leche  " });
      expect(first.status).toBe(201);
      expect(first.json?.["revision"]).toBe(before + 1);
      const leche = first.json?.["item"] as ItemView;
      expect(leche).toMatchObject({ name: "Leche", quantity: null, unit: null, note: null, aisleKey: "dairy_eggs", isChecked: false, assignedToMemberId: null });
      const again = await addItem(ana, list.id, { name: "leche" });
      expect(again.sortOrder).toBe(leche.sortOrder + 1);
      const snapshot = await snapshotOf(ana, list.id);
      expect(snapshot.revision).toBe(before + 2);
      expect(snapshot.list.revision).toBe(snapshot.revision);
    });

    it("RF-LIS-07 CA5: con un id de cliente, reenviar la misma alta devuelve el mismo elemento; con otro contenido o en otra lista, 409 ID_CONFLICT", async () => {
      const id = createId();
      const first = await ana.send("POST", L(`/lists/${list.id}/items`), { id, name: "Huevos", quantity: 12 });
      expect(first.status, first.text).toBe(201);
      const again = await ana.send("POST", L(`/lists/${list.id}/items`), { id, name: "Huevos", quantity: "12" });
      expect(again.status).toBe(201);
      expect((again.json?.["item"] as ItemView | undefined)?.id).toBe(id);
      expect(await integrationDb().selectFrom("lists_item").select("id").where("id", "=", id).execute()).toHaveLength(1);
      expect((await ana.send("POST", L(`/lists/${list.id}/items`), { id, name: "Otra cosa" })).json).toMatchObject({ code: "ID_CONFLICT" });
      const other = await newList(ana, { name: "Otra lista" });
      expect((await ana.send("POST", L(`/lists/${other.id}/items`), { id, name: "Huevos", quantity: "12" })).json).toMatchObject({ code: "ID_CONFLICT" });
      // Un id que existe en otro hogar: el mismo 409, sin revelar nada.
      const foreignList = await newList(ana, { name: "De la otra casa" }, otra);
      const foreignId = createId();
      expect((await ana.send("POST", H(otra, `/lists/lists/${foreignList.id}/items`), { id: foreignId, name: "Ajeno" })).status).toBe(201);
      const clash = await ana.send("POST", L(`/lists/${list.id}/items`), { id: foreignId, name: "Ajeno" });
      expect(clash.status).toBe(409);
      expect(clash.json).toMatchObject({ code: "ID_CONFLICT" });
      expect((await ana.send("POST", L(`/lists/${list.id}/items`), { id: "no-es-un-cuid", name: "x" })).json).toMatchObject({ code: "INVALID_ID" });
    });

    it("RF-LIS-07 CA5, RF-NUC-70 (listas): la misma Idempotency-Key repite la respuesta sin un segundo efecto", async () => {
      const headers = { "idempotency-key": `lists-${createId()}` };
      const first = await ana.send("POST", L(`/lists/${list.id}/items`), { name: "Una sola vez" }, headers);
      const second = await ana.send("POST", L(`/lists/${list.id}/items`), { name: "Una sola vez" }, headers);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.json).toEqual(first.json);
      expect(await integrationDb().selectFrom("lists_item").select("id").where("listId", "=", list.id).where("name", "=", "Una sola vez").execute()).toHaveLength(1);
    });

    it("RF-LIS-08: cantidad decimal positiva con hasta 3 decimales; la unidad es texto libre", async () => {
      const item = await addItem(ana, list.id, { name: "Tomates", quantity: "1.5", unit: "kg" });
      expect(item).toMatchObject({ quantity: "1.5", unit: "kg", aisleKey: "produce" });
      expect((await addItem(ana, list.id, { name: "Agua", quantity: 6 })).quantity).toBe("6");
      for (const quantity of ["0", "-1", "1.2345", "100001", "abc"]) {
        const reply = await ana.send("POST", L(`/lists/${list.id}/items`), { name: "Mal", quantity });
        expect(reply.status, quantity).toBe(422);
        expect(reply.json, quantity).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "quantity" } });
      }
      expect((await ana.send("POST", L(`/lists/${list.id}/items`), { name: "Mal", unit: "x".repeat(21) })).json).toMatchObject({ data: { field: "unit" } });
    });

    it("RF-LIS-08 CA3, RF-LIS-14: en tipos sin cantidad o sin pasillos, la API rechaza el campo con 422 FIELD_NOT_ALLOWED_FOR_TYPE", async () => {
      const todo = await newList(ana, { name: "Recados", type: "TODO" });
      for (const [field, value] of [
        ["quantity", "2"],
        ["unit", "kg"],
        ["aisleKey", "pantry"],
      ] as const) {
        const reply = await ana.send("POST", L(`/lists/${todo.id}/items`), { name: "Llamar", [field]: value });
        expect(reply.status, field).toBe(422);
        expect(reply.json, field).toMatchObject({ code: "FIELD_NOT_ALLOWED_FOR_TYPE", data: { field } });
      }
      // Sin pasillos no hay autoasignación.
      expect((await addItem(ana, todo.id, { name: "Comprar leche" })).aisleKey).toBeNull();
      const packing = await newList(ana, { name: "Maleta", type: "PACKING" });
      expect((await addItem(ana, packing.id, { name: "Camisetas", quantity: "3" })).quantity).toBe("3");
      expect((await ana.send("POST", L(`/lists/${packing.id}/items`), { name: "Ropa", unit: "kg" })).json).toMatchObject({ code: "FIELD_NOT_ALLOWED_FOR_TYPE" });
    });

    it("RF-LIS-14 CA1, CA4: sin aisleKey se autoasigna; null lo deja sin pasillo; una clave desconocida es 422; renombrar no recalcula salvo que no tuviera", async () => {
      expect((await addItem(ana, list.id, { name: "Pantalones" })).aisleKey).toBeNull();
      expect((await addItem(ana, list.id, { name: "Empanada" })).aisleKey).toBe("bakery");
      expect((await addItem(ana, list.id, { name: "Pan", aisleKey: null })).aisleKey).toBeNull();
      expect((await addItem(ana, list.id, { name: "Pan", aisleKey: "" })).aisleKey).toBeNull();
      expect((await ana.send("POST", L(`/lists/${list.id}/items`), { name: "Pan", aisleKey: "panaderia" })).json).toMatchObject({ code: "INVALID_AISLE" });

      const leche = await addItem(ana, list.id, { name: "Leche" });
      const renamed = await ana.send("PATCH", L(`/lists/${list.id}/items/${leche.id}`), { name: "Cerveza" });
      expect((renamed.json?.["item"] as ItemView | undefined)?.aisleKey).toBe("dairy_eggs");
      const orphan = await addItem(ana, list.id, { name: "Cosa rara" });
      expect(orphan.aisleKey).toBeNull();
      const named = await ana.send("PATCH", L(`/lists/${list.id}/items/${orphan.id}`), { name: "Cerveza" });
      expect((named.json?.["item"] as ItemView | undefined)?.aisleKey).toBe("beverages");
    });

    it("RF-LIS-09 CA1, CA3: editar campo a campo, null borra; un elemento borrado por otro → 404 ITEM_NOT_FOUND", async () => {
      const item = await addItem(ana, list.id, { name: "Queso", quantity: "2", unit: "uds", note: "curado" });
      const edited = await carlos.send("PATCH", L(`/lists/${list.id}/items/${item.id}`), { note: null, quantity: "3" });
      expect(edited.status, edited.text).toBe(200);
      expect(edited.json?.["item"]).toMatchObject({ name: "Queso", quantity: "3", unit: "uds", note: null });
      expect((await carlos.send("PATCH", L(`/lists/${list.id}/items/${item.id}`), {})).json).toMatchObject({ code: "NOTHING_TO_UPDATE" });

      expect((await dani.send("DELETE", L(`/lists/${list.id}/items/${item.id}`))).json).toMatchObject({ deleted: true });
      for (const [method, rest, body] of [
        ["PATCH", `/items/${item.id}`, { name: "Tarde" }],
        ["DELETE", `/items/${item.id}`, {}],
        ["POST", `/items/${item.id}/check`, {}],
      ] as const) {
        const reply = await carlos.send(method, L(`/lists/${list.id}${rest}`), body);
        expect(reply.status, `${method} ${rest}`).toBe(404);
        expect(reply.json).toMatchObject({ code: "ITEM_NOT_FOUND" });
      }
      // Un elemento de otra lista no se alcanza por esta.
      const other = await newList(ana, { name: "Ajena" });
      const foreign = await addItem(ana, other.id, { name: "De la otra" });
      expect((await ana.send("PATCH", L(`/lists/${list.id}/items/${foreign.id}`), { name: "x" })).json).toMatchObject({ code: "ITEM_NOT_FOUND" });
    });

    it("RF-LIS-10 CA1, CA2, CA5: marcar es una intención: repetirlo devuelve changed: false y no toca autor ni fecha; desmarcar los borra", async () => {
      const item = await addItem(ana, list.id, { name: "Yogures" });
      const first = await carlos.send("POST", L(`/lists/${list.id}/items/${item.id}/check`));
      expect(first.json).toMatchObject({ changed: true, isChecked: true });
      const stored = (await snapshotOf(ana, list.id)).items.find((entry) => entry.id === item.id);
      expect(stored).toMatchObject({ isChecked: true, checkedByMemberId: m.carlos });
      const again = await dani.send("POST", L(`/lists/${list.id}/items/${item.id}/check`));
      expect(again.json).toMatchObject({ changed: false, isChecked: true, revision: first.json?.["revision"] });
      const after = (await snapshotOf(ana, list.id)).items.find((entry) => entry.id === item.id);
      expect(after?.checkedByMemberId).toBe(m.carlos);
      expect(after?.checkedAt).toBe(stored?.checkedAt);

      expect((await carlos.send("POST", L(`/lists/${list.id}/items/${item.id}/uncheck`))).json).toMatchObject({ changed: true, isChecked: false });
      expect((await carlos.send("POST", L(`/lists/${list.id}/items/${item.id}/uncheck`))).json).toMatchObject({ changed: false, isChecked: false });
      expect((await snapshotOf(ana, list.id)).items.find((entry) => entry.id === item.id)).toMatchObject({ checkedByMemberId: null, checkedAt: null });
    });

    it("RF-LIS-10 CA3, CA4 (concurrencia): de varios marcados simultáneos solo uno cambia algo y es el autor; la revisión sube una vez", async () => {
      const item = await addItem(ana, list.id, { name: "Simultáneo" });
      const before = (await snapshotOf(ana, list.id)).revision;
      const users = [ana, dani, carlos, eva];
      const replies = await Promise.all(users.map((user) => user.send("POST", L(`/lists/${list.id}/items/${item.id}/check`))));
      expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200, 200]);
      const winners = replies.flatMap((reply, index) => (reply.json?.["changed"] === true ? [index] : []));
      expect(winners).toHaveLength(1);
      const memberIds = [m.ana, m.dani, m.carlos, m.eva];
      const after = await snapshotOf(ana, list.id);
      expect(after.items.find((entry) => entry.id === item.id)?.checkedByMemberId).toBe(memberIds[winners[0] as number]);
      expect(after.revision).toBe(before + 1);
    });

    it("RF-LIS-07 CA3, RF-LIS-16 CA1 (concurrencia): altas simultáneas no pierden ni repiten nada y cada una sube la revisión", async () => {
      const target = await newList(ana, { name: "Altas simultáneas" });
      const names = Array.from({ length: 12 }, (_, index) => `Simultáneo ${index}`);
      const replies = await Promise.all(names.map((name, index) => [ana, dani, carlos, eva][index % 4]?.send("POST", L(`/lists/${target.id}/items`), { name })));
      expect(replies.map((reply) => reply?.status)).toEqual(names.map(() => 201));
      const snapshot = await snapshotOf(ana, target.id);
      expect(snapshot.items.map((item) => item.name).sort()).toEqual([...names].sort());
      expect(new Set(snapshot.items.map((item) => item.sortOrder)).size).toBe(names.length);
      expect(snapshot.revision).toBe(names.length);
      expect(new Set(replies.map((reply) => reply?.json?.["revision"])).size).toBe(names.length);
    });

    it("RF-LIS-11: «vaciar marcados» BORRA los marcados y conserva la lista; sin marcados devuelve cleared: 0", async () => {
      const target = await newList(ana, { name: "Para vaciar" });
      const a = await addItem(ana, target.id, { name: "A" });
      const b = await addItem(ana, target.id, { name: "B" });
      await addItem(ana, target.id, { name: "C" });
      await ana.send("POST", L(`/lists/${target.id}/items/${a.id}/check`));
      await ana.send("POST", L(`/lists/${target.id}/items/${b.id}/check`));
      const cleared = await carlos.send("POST", L(`/lists/${target.id}/clear-checked`));
      expect(cleared.json).toMatchObject({ cleared: 2 });
      expect((await snapshotOf(ana, target.id)).items.map((item) => item.name)).toEqual(["C"]);
      expect((await carlos.send("POST", L(`/lists/${target.id}/clear-checked`))).json).toMatchObject({ cleared: 0, revision: cleared.json?.["revision"] });
    });

    it("RF-LIS-12: «desmarcar todo» desmarca todos y conserva las asignaciones", async () => {
      const target = await newList(ana, { name: "Equipaje", type: "PACKING" });
      const a = await addItem(ana, target.id, { name: "Cepillo", assignedToMemberId: m.carlos });
      const b = await addItem(ana, target.id, { name: "Pijama" });
      await ana.send("POST", L(`/lists/${target.id}/items/${a.id}/check`));
      await ana.send("POST", L(`/lists/${target.id}/items/${b.id}/check`));
      expect((await eva.send("POST", L(`/lists/${target.id}/reset`))).json).toMatchObject({ reset: 2 });
      const items = (await snapshotOf(ana, target.id)).items;
      expect(items.every((item) => !item.isChecked && item.checkedByMemberId === null)).toBe(true);
      expect(items.find((item) => item.id === a.id)?.assignedToMemberId).toBe(m.carlos);
      expect((await eva.send("POST", L(`/lists/${target.id}/reset`))).json).toMatchObject({ reset: 0 });
    });

    it("RF-LIS-13 CA1: reordenar elementos con la misma tolerancia que las listas", async () => {
      const target = await newList(ana, { name: "Orden" });
      const [a, b, c] = [await addItem(ana, target.id, { name: "A" }), await addItem(ana, target.id, { name: "B" }), await addItem(ana, target.id, { name: "C" })];
      const reply = await carlos.send("PUT", L(`/lists/${target.id}/items/order`), { order: [c.id, createId(), a.id] });
      expect(reply.json).toMatchObject({ reordered: 3 });
      expect((await snapshotOf(ana, target.id)).items.map((item) => item.name)).toEqual(["C", "A", "B"]);
      expect(b.id).toBeTruthy();
    });

    it("RF-LIS-15 CA1: se asigna a un miembro activo de este hogar, con o sin cuenta; uno de otro hogar o inexistente → 422", async () => {
      expect((await addItem(ana, list.id, { name: "Para Nico", assignedToMemberId: m.nico })).assignedToMemberId).toBe(m.nico);
      for (const memberId of [m.otraAna, createId()]) {
        const reply = await ana.send("POST", L(`/lists/${list.id}/items`), { name: "x", assignedToMemberId: memberId });
        expect(reply.status).toBe(422);
        expect(reply.json).toMatchObject({ code: "ASSIGNEE_NOT_ALLOWED" });
      }
      const item = await addItem(ana, list.id, { name: "Reasignar" });
      expect((await ana.send("PATCH", L(`/lists/${list.id}/items/${item.id}`), { assignedToMemberId: m.dani })).json?.["item"]).toMatchObject({ assignedToMemberId: m.dani });
      expect((await ana.send("PATCH", L(`/lists/${list.id}/items/${item.id}`), { assignedToMemberId: null })).json?.["item"]).toMatchObject({ assignedToMemberId: null });
    });

    it("RF-LIS-15 CA5, apartado 9.2: cuando un miembro sale, sus elementos pendientes quedan sin asignar, los marcados conservan la asignación y sus listas privadas se archivan", async () => {
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Salida", type: "HOME" })).json?.["id"]);
      const pablo = await createUser("Pablo");
      const leaving = await join(household, "Pablo", "MEMBER", pablo);
      const hisPrivate = await newList(pablo, { name: "De Pablo", visibility: "PRIVATE" }, household);
      const target = await newList(ana, { name: "Con Pablo" }, household);
      const X = (rest: string) => H(household, `/lists/lists/${target.id}${rest}`);
      const pending = (await ana.send("POST", X("/items"), { name: "Pendiente", assignedToMemberId: leaving })).json?.["item"] as ItemView;
      const done = (await ana.send("POST", X("/items"), { name: "Hecho", assignedToMemberId: leaving })).json?.["item"] as ItemView;
      await ana.send("POST", X(`/items/${done.id}/check`));
      const before = ((await ana.get(X(""))).json as { revision: number }).revision;

      const removed = await ana.send("DELETE", H(household, `/members/${leaving}`), {});
      expect(removed.status, removed.text).toBe(200);
      // La entrega del evento va por la cola, que aquí no está en marcha: se ejecuta el manejador
      // con la entrega que haría el bus. Dos veces: es idempotente.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await onMemberLeft({
          id: `entrega-${attempt}`,
          event: "core.member.left",
          householdId: household,
          payload: { memberId: leaving, reason: "REMOVED" },
          actor: { kind: "user", memberId: null },
          occurredAt: new Date(),
          db: tenantDb(integrationDb(), household),
          now: new Date(),
        });
      }
      const after = (await ana.get(X(""))).json as { revision: number; items: ItemView[] };
      expect(after.items.find((item) => item.id === pending.id)?.assignedToMemberId).toBeNull();
      expect(after.items.find((item) => item.id === done.id)?.assignedToMemberId).toBe(leaving);
      expect(after.revision).toBe(before + 1);
      const archived = await integrationDb().selectFrom("lists_list").select(["archivedAt", "visibility", "ownerMemberId"]).where("id", "=", hisPrivate.id).executeTakeFirstOrThrow();
      expect(archived).toMatchObject({ visibility: "PRIVATE", ownerMemberId: leaving, archivedAt: expect.any(Date) });
      // Sigue sin verla nadie más.
      expect((await ana.get(H(household, `/lists/lists/${hisPrivate.id}`))).status).toBe(404);
      // Y ya no se le puede asignar nada.
      expect((await ana.send("POST", X("/items"), { name: "x", assignedToMemberId: leaving })).json).toMatchObject({ code: "ASSIGNEE_NOT_ALLOWED" });
    });
  });

  // ------------------------------------------------------------------ Permisos

  describe("permisos por rol (apartado 7)", () => {
    it("RF-LIS-02, pregunta 4: LIMITED solo lee, añade y marca: no edita ni borra nada, tampoco lo que añadió", async () => {
      const list = await newList(ana, { name: "De todos" });
      const own = await addItem(eva, list.id, { name: "Lo añadió Eva" });
      expect((await eva.send("POST", L(`/lists/${list.id}/items/${own.id}/check`))).status).toBe(200);
      expect((await eva.send("POST", L(`/lists/${list.id}/items/${own.id}/uncheck`))).status).toBe(200);
      expect((await eva.get(L(`/lists/${list.id}`))).status).toBe(200);
      const forbidden = [
        ["POST", "/lists", { name: "De Eva" }],
        ["PATCH", `/lists/${list.id}`, { name: "Cambiada" }],
        ["DELETE", `/lists/${list.id}`, {}],
        ["POST", `/lists/${list.id}/archive`, {}],
        ["PUT", "/lists/order", { order: [list.id] }],
        ["PATCH", `/lists/${list.id}/items/${own.id}`, { name: "Cambiado" }],
        ["DELETE", `/lists/${list.id}/items/${own.id}`, {}],
        ["PUT", `/lists/${list.id}/items/order`, { order: [own.id] }],
        ["POST", `/lists/${list.id}/clear-checked`, {}],
        // Asignar al crear es editar.
        ["POST", `/lists/${list.id}/items`, { name: "Asignado", assignedToMemberId: m.eva }],
      ] as const;
      for (const [method, rest, body] of forbidden) {
        const reply = await eva.send(method, L(rest), body);
        expect(reply.status, `${method} ${rest}`).toBe(403);
      }
      expect((await snapshotOf(ana, list.id)).items.map((item) => item.name)).toEqual(["Lo añadió Eva"]);
    });

    it("MEMBER edita y borra elementos de cualquiera y crea, edita y archiva listas del hogar", async () => {
      const list = await newList(ana, { name: "De Ana" });
      const item = await addItem(ana, list.id, { name: "De Ana" });
      expect((await carlos.send("PATCH", L(`/lists/${list.id}/items/${item.id}`), { name: "Editado por Carlos" })).status).toBe(200);
      expect((await carlos.send("PATCH", L(`/lists/${list.id}`), { name: "Renombrada por Carlos" })).status).toBe(200);
      expect((await carlos.send("POST", L(`/lists/${list.id}/archive`))).status).toBe(200);
      expect((await carlos.send("POST", L(`/lists/${list.id}/restore`))).status).toBe(200);
      expect((await carlos.send("DELETE", L(`/lists/${list.id}/items/${item.id}`))).status).toBe(200);
    });
  });

  // ------------------------------------------------------------------ Contextos y actividad

  describe("contextos de solo lectura y actividad", () => {
    it("RF-LIS-32 CA1, CA2: en un hogar archivado solo valen las lecturas (409 HOUSEHOLD_NOT_WRITABLE); en uno «cerrado para liquidar» las listas siguen siendo editables", async () => {
      const household = String((await ana.send("POST", "/api/v1/households", { name: "Estados", type: "HOME" })).json?.["id"]);
      const X = (rest: string) => H(household, `/lists${rest}`);
      const list = await newList(ana, { name: "Antes" }, household);
      const item = (await ana.send("POST", X(`/lists/${list.id}/items`), { name: "Algo" })).json?.["item"] as ItemView;
      const writes = [
        ["POST", "/lists", { name: "No" }],
        ["PATCH", `/lists/${list.id}`, { name: "No" }],
        ["DELETE", `/lists/${list.id}`, {}],
        ["POST", `/lists/${list.id}/archive`, {}],
        ["PUT", "/lists/order", { order: [list.id] }],
        ["POST", `/lists/${list.id}/items`, { name: "No" }],
        ["PATCH", `/lists/${list.id}/items/${item.id}`, { name: "No" }],
        ["DELETE", `/lists/${list.id}/items/${item.id}`, {}],
        ["POST", `/lists/${list.id}/items/${item.id}/check`, {}],
        ["POST", `/lists/${list.id}/clear-checked`, {}],
        ["POST", `/lists/${list.id}/reset`, {}],
      ] as const;
      const state = async () => JSON.stringify([(await ana.get(X("/lists"))).json, (await ana.get(X(`/lists/${list.id}`))).json]);
      const before = await state();
      await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", household).execute();
      for (const [method, rest, body] of writes) {
        const reply = await ana.send(method, X(rest), body);
        expect(reply.status, `${method} ${rest}`).toBe(409);
        expect(reply.json?.["code"]).toBe("HOUSEHOLD_NOT_WRITABLE");
      }
      expect(await state()).toBe(before);

      await integrationDb().updateTable("core_household").set({ status: "SETTLING" }).where("id", "=", household).execute();
      expect((await ana.send("POST", X(`/lists/${list.id}/items/${item.id}/check`))).status).toBe(200);
      expect((await ana.send("POST", X(`/lists/${list.id}/items`), { name: "Sí" })).status).toBe(201);
      await integrationDb().updateTable("core_household").set({ status: "ACTIVE" }).where("id", "=", household).execute();
    });

    it("apartado 9.1: crear, editar (con `changes`), archivar, restaurar, vaciar y borrar una lista del hogar quedan en la actividad; marcar elementos no", async () => {
      const list = await newList(dani, { name: "Con rastro" });
      await carlos.send("PATCH", L(`/lists/${list.id}`), { name: "Con rastro editado", description: "Detalle" });
      const item = await addItem(ana, list.id, { name: "Marcado" });
      await ana.send("POST", L(`/lists/${list.id}/items/${item.id}/check`));
      await ana.send("POST", L(`/lists/${list.id}/clear-checked`));
      await ana.send("POST", L(`/lists/${list.id}/archive`));
      await ana.send("POST", L(`/lists/${list.id}/restore`));
      await ana.send("DELETE", L(`/lists/${list.id}`));

      const mine = (await activityOf(eva)).filter((entry) => (entry["ref"] as { entityId?: string } | null)?.entityId === list.id);
      expect(mine.map((entry) => [entry["event"], entry["summary"], (entry["actor"] as { memberId: string }).memberId])).toEqual([
        ["lists.list.deleted", "Se borró la lista «Con rastro editado»", m.ana],
        ["lists.list.restored", "Se restauró la lista «Con rastro editado»", m.ana],
        ["lists.list.archived", "Se archivó la lista «Con rastro editado»", m.ana],
        ["lists.list.checkedCleared", "Se vació 1 elemento marcado de «Con rastro editado»", m.ana],
        ["lists.list.updated", "Se editó la lista «Con rastro editado»", m.carlos],
        ["lists.list.created", "Se creó la lista «Con rastro»", m.dani],
      ]);
      expect(mine[4]?.["changes"]).toEqual({ name: { from: "Con rastro", to: "Con rastro editado" }, description: { from: null, to: "Detalle" } });
      // Una lista del hogar que pasa a privada: el cambio de visibilidad ya no se anota.
      const goingPrivate = await newList(carlos, { name: "Se vuelve privada" });
      await carlos.send("PATCH", L(`/lists/${goingPrivate.id}`), { visibility: "PRIVATE" });
      const events = await integrationDb().selectFrom("core_activity").select("event").where("refId", "=", goingPrivate.id).execute();
      expect(events.map((row) => row.event)).toEqual(["lists.list.created"]);
    });
  });
});
