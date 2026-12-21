import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from "vitest";
import type { SyncPage } from "@fogarr/core/contract";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { LISTS_SYNC_SCHEMAS, syncListSchema, type ListItem, type ListSummary, type SyncList } from "@fogarr/module-lists/domain/types";
import { loadEnv } from "@/core/config";
import { tenantDb } from "@/core/db";
import { loadHouseholdContext } from "@/core/households";
import { pruneSyncLog, recordChanges } from "@/core/sync";
import { holdInTransaction, integrationDatabaseAvailable, integrationDb, seedReplicated, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { itemChanges, listChange } from "@/modules/lists/server/changes";
import { createItems, updateItem } from "@/modules/lists/server/items.service";
import { onMemberLeft } from "@/modules/lists/server/on-member-left";
import { createList, restoreList, updateList } from "@/modules/lists/server/lists.service";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";

// Listas en la réplica (RF-NUC-161, RF-LIS-16 CA1, RF-LIS-17; docs/spec/03-listas.md, apartado
// 6.6), por HTTP contra PostgreSQL REAL. Cada `Replica` hace lo que hará la aplicación con
// `GET …/sync`, y se compara con lo que ese mismo miembro lee por la API normal. La base de datos
// lleva el guardián (`@/core/testing/sync-guard`): una escritura sin anotar no se confirma.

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
  get(path: string): Promise<Reply>;
  send(method: string, path: string, body?: unknown): Promise<Reply>;
}

/** Semilla del recorrido pseudoaleatorio. Para repetir uno que ha fallado: `FOGARR_TEST_SEED=<semilla>`. */
const WALK_SEED = Number(process.env["FOGARR_TEST_SEED"] ?? 20_261_220);

/** Generador pseudoaleatorio (mulberry32): la misma secuencia para la misma semilla. */
function generator(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return {
    int: (max: number) => Math.floor(next() * max),
    chance: (probability: number) => next() < probability,
    pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] as T,
    /** Un generador propio: lo que gaste no mueve la secuencia de este. */
    fork: () => generator(Math.floor(next() * 4_294_967_296)),
  };
}

const householdPath = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

async function pull(user: User, householdId: string, query: Record<string, string | number> = {}): Promise<{ page: SyncPage; text: string }> {
  const params = new URLSearchParams({ scope: "lists", ...Object.fromEntries(Object.entries(query).map(([key, value]) => [key, String(value)])) });
  const reply = await user.get(householdPath(householdId, `/sync?${params.toString()}`));
  expect(reply.status, reply.text).toBe(200);
  return { page: reply.json as unknown as SyncPage, text: reply.text };
}

/** La réplica de un dispositivo: aplica las páginas como dice el contrato (`syncPageSchema`). */
class Replica {
  since: number | undefined;
  lists = new Map<string, SyncList>();
  items = new Map<string, ListItem>();

  constructor(
    readonly user: User,
    readonly householdId: string,
  ) {}

  private apply(page: SyncPage, lists: Map<string, SyncList>, items: Map<string, ListItem>): void {
    for (const change of page.changes) {
      expect(["list", "listItem"]).toContain(change.entityType);
      const target: Map<string, unknown> = change.entityType === "list" ? lists : items;
      if (change.op === "DELETE") {
        expect(change).toEqual({ entityType: change.entityType, id: change.id, op: "DELETE" });
        target.delete(change.id);
        continue;
      }
      // Estricto: ni un campo de más (los recuentos no viajan).
      const data = LISTS_SYNC_SCHEMAS[change.entityType as keyof typeof LISTS_SYNC_SCHEMAS].strict().parse(change.data);
      expect(data.id).toBe(change.id);
      target.set(change.id, data);
    }
  }

  /** Se pone al día y devuelve todo lo recibido, con el texto crudo de las respuestas. */
  async sync(limit = 1_000): Promise<{ changes: SyncPage["changes"]; text: string; pages: number; reset: boolean }> {
    const changes: SyncPage["changes"] = [];
    let text = "";
    let cursor: string | undefined;
    let staged: { lists: Map<string, SyncList>; items: Map<string, ListItem> } | null = null;
    for (let pages = 1; pages < 2_000; pages += 1) {
      const query: Record<string, string | number> = { limit };
      if (cursor !== undefined) query["cursor"] = cursor;
      else if (this.since !== undefined) query["since"] = this.since;
      const { page, text: body } = await pull(this.user, this.householdId, query);
      text += body;
      changes.push(...page.changes);
      expect(page.changes.length).toBeLessThanOrEqual(limit);
      expect(page.hasMore && page.changes.length === 0, "una página vacía no puede anunciar más").toBe(false);
      if (page.reset) {
        staged ??= { lists: new Map(), items: new Map() };
        this.apply(page, staged.lists, staged.items);
        expect(page.hasMore).toBe(page.nextCursor !== null);
        if (page.nextCursor !== null) {
          cursor = page.nextCursor;
          continue;
        }
        this.lists = staged.lists;
        this.items = staged.items;
        this.since = page.revision;
        return { changes, text, pages, reset: true };
      }
      this.apply(page, this.lists, this.items);
      expect(page.revision).toBeGreaterThanOrEqual(this.since ?? 0);
      this.since = page.revision;
      if (!page.hasMore) return { changes, text, pages, reset: false };
    }
    throw new Error("la sincronización no termina");
  }
}

describe.skipIf(!integrationDatabaseAvailable())("listas: sincronización para la réplica (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let ipCounter = 0;
  let passwordHash = "";
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-lists-sync-"));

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

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return userOf(id, name, await openSession(email));
  }

  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;

  interface Home {
    id: string;
    ana: string;
    dani: string;
    carlos: string;
    eva: string;
  }

  async function join(householdId: string, user: User, role: MemberRole): Promise<string> {
    const id = createId();
    await integrationDb().insertInto("core_member").values({ id, householdId, userId: user.id, displayName: user.name, role }).execute();
    return id;
  }

  /** Un hogar por prueba, para que sus revisiones no se mezclen: Ana (OWNER), Dani (ADMIN), Carlos (MEMBER) y Eva (LIMITED). */
  async function newHome(name: string, options: { keepDefaultList?: boolean } = {}): Promise<Home> {
    const reply = await ana.send("POST", "/api/v1/households", { name, type: "HOME" });
    expect(reply.status, reply.text).toBe(201);
    const id = String(reply.json?.["id"]);
    // Nace con «Compra» (RF-LIS-06): se quita para que cada prueba cuente solo lo suyo.
    if (!options.keepDefaultList) {
      const born = await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
      await ok(ana.send("DELETE", householdPath(id, `/lists/lists/${born.id}`)));
    }
    const owner = await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", id).executeTakeFirstOrThrow();
    return { id, ana: owner.id, dani: await join(id, dani, "ADMIN"), carlos: await join(id, carlos, "MEMBER"), eva: await join(id, eva, "LIMITED") };
  }

  const L = (home: Home, rest = "") => householdPath(home.id, `/lists/lists${rest}`);

  async function newList(home: Home, user: User, body: Record<string, unknown>): Promise<ListSummary> {
    const reply = await user.send("POST", L(home), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json as unknown as ListSummary;
  }
  async function addItem(home: Home, user: User, listId: string, body: Record<string, unknown>): Promise<ListItem> {
    const reply = await user.send("POST", L(home, `/${listId}/items`), body);
    expect(reply.status, reply.text).toBe(201);
    return reply.json?.["item"] as ListItem;
  }
  async function ok(reply: Promise<Reply>): Promise<Reply> {
    const result = await reply;
    expect(result.status, result.text).toBeLessThan(300);
    return result;
  }

  const byId = <T extends { id: string }>(values: Iterable<T>) => [...values].sort((a, b) => (a.id < b.id ? -1 : 1));

  /** La réplica es EXACTAMENTE lo que ese miembro lee por la API, y sus recuentos salen de ella. */
  async function expectFaithful(replica: Replica, memberId: string): Promise<void> {
    const { user, householdId } = replica;
    const lists: ListSummary[] = [];
    for (const archived of ["false", "true"]) {
      const reply = await ok(user.get(householdPath(householdId, `/lists/lists?archived=${archived}`)));
      lists.push(...((reply.json?.["items"] ?? []) as ListSummary[]));
    }
    const items: ListItem[] = [];
    for (const list of lists) {
      const snapshot = (await ok(user.get(householdPath(householdId, `/lists/lists/${list.id}`)))).json as unknown as { list: ListSummary; items: ListItem[] };
      expect(snapshot.list).toEqual(list);
      items.push(...snapshot.items);
    }
    expect(byId(replica.lists.values()), `listas de ${user.name}`).toEqual(byId(lists.map((list) => syncListSchema.parse(list))));
    expect(byId(replica.items.values()), `elementos de ${user.name}`).toEqual(byId(items));
    for (const list of lists) {
      const own = [...replica.items.values()].filter((item) => item.listId === list.id);
      const pending = own.filter((item) => !item.isChecked);
      expect([own.length, own.length - pending.length, pending.filter((item) => item.assignedToMemberId === memberId).length]).toEqual([list.itemCount, list.checkedCount, list.myPendingCount]);
    }
  }

  async function upToDate(home: Home, ...users: User[]): Promise<Replica[]> {
    const replicas = users.map((user) => new Replica(user, home.id));
    for (const replica of replicas) await replica.sync();
    return replicas;
  }

  const idsOf = (changes: SyncPage["changes"], op: "UPSERT" | "DELETE") => changes.filter((change) => change.op === op).map((change) => change.id).sort();

  const deliverMemberLeft = (householdId: string, memberId: string) =>
    onMemberLeft({
      id: `entrega-${createId()}`,
      event: "core.member.left",
      householdId,
      payload: { memberId, reason: "REMOVED" },
      actor: { kind: "user", memberId: null },
      occurredAt: new Date(),
      db: tenantDb(integrationDb(), householdId),
      now: new Date(),
    });

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_lists_sync");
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
    ana = userOf(String(setup.json?.["userId"]), "Ana", await openSession("ana@fogarr.test"));
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    [dani, carlos, eva] = (await Promise.all(["Dani", "Carlos", "Eva"].map(createUser))) as [User, User, User];
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ Réplica fiel

  describe("la réplica coincide con la lectura directa", () => {
    it("RF-NUC-161: la instantánea pasa de las listas a los elementos con cualquier `limit`, sin páginas vacías ni repetidos, con las archivadas y sin recuentos", async () => {
      const home = await newHome("Instantánea");
      const archived = await newList(home, carlos, { name: "Archivada" });
      await addItem(home, carlos, archived.id, { name: "Viejo" });
      await ok(carlos.send("POST", L(home, `/${archived.id}/archive`)));
      const open = await newList(home, carlos, { name: "Abierta" });
      for (const name of ["Leche", "Pan", "Huevos"]) await addItem(home, carlos, open.id, { name, quantity: "1,5", unit: "kg" });
      const hidden = await newList(home, dani, { name: "Oculta", visibility: "PRIVATE" });
      await addItem(home, dani, hidden.id, { name: "Secreto" });

      // 2 listas y 4 elementos: con 2 la primera página acaba justo con las listas; con 6 cabe todo.
      for (const [limit, pages] of [[1, 6], [2, 3], [3, 2], [4, 2], [5, 2], [6, 1], [1_000, 1]] as const) {
        const replica = new Replica(carlos, home.id);
        const result = await replica.sync(limit);
        expect([result.reset, result.pages], `limit ${limit}`).toEqual([true, pages]);
        expect(result.changes.map((change) => change.entityType)).toEqual(["list", "list", "listItem", "listItem", "listItem", "listItem"]);
        expect(new Set(result.changes.map((change) => change.id)).size).toBe(6);
        expect(result.text).not.toContain("Oculta");
        expect(result.text).not.toContain("Secreto");
        expect(result.text).not.toContain("itemCount");
        await expectFaithful(replica, home.carlos);
      }
    });

    it("RF-NUC-161: listas sin elementos y hogar sin listas terminan en una sola página", async () => {
      const home = await newHome("Vacío");
      expect(await new Replica(eva, home.id).sync(1)).toMatchObject({ changes: [], pages: 1, reset: true });
      await newList(home, ana, { name: "Sin nada" });
      expect(await new Replica(eva, home.id).sync(1)).toMatchObject({ pages: 1, reset: true });
    });

    it("RF-NUC-161: lo que cambia a mitad de una instantánea lo corrige la primera incremental", async () => {
      const home = await newHome("A medias");
      const first = await newList(home, ana, { name: "Primera" });
      const items: ListItem[] = [];
      for (let index = 0; index < 5; index += 1) items.push(await addItem(home, ana, first.id, { name: `Elemento ${index}` }));
      const second = await newList(home, ana, { name: "Se vuelve privada" });
      const its = await addItem(home, ana, second.id, { name: "Cosa de Ana" });

      const replica = new Replica(eva, home.id);
      let { page } = await pull(eva, home.id, { limit: 2 });
      const seen = [...page.changes];
      await ok(ana.send("PATCH", L(home, `/${second.id}`), { visibility: "PRIVATE" }));
      await ok(ana.send("DELETE", L(home, `/${first.id}/items/${items[0]?.id}`)));
      const late = await addItem(home, ana, first.id, { name: "Nuevo a medias" });
      while (page.nextCursor !== null) {
        ({ page } = await pull(eva, home.id, { limit: 2, cursor: page.nextCursor }));
        seen.push(...page.changes);
      }
      expect(seen.map((change) => change.id)).not.toContain(its.id);
      for (const change of seen) ((change.entityType === "list" ? replica.lists : replica.items) as Map<string, unknown>).set(change.id, change.data);
      replica.since = page.revision;
      expect(replica.lists.has(second.id)).toBe(true);
      expect((await replica.sync()).reset).toBe(false);
      expect(replica.lists.has(second.id)).toBe(false);
      expect(replica.items.has(late.id)).toBe(true);
      await expectFaithful(replica, home.eva);
    });

    /** Sobre qué actúa una operación. */
    interface Target {
      user: User;
      assignee: string;
      listId: string;
      item: { id: string; listId: string };
      /** Un elemento marcado, si lo hay. */
      marked: { id: string; listId: string };
      itemOrder: string[];
      listOrder: string[];
      /** Distingue los nombres y alterna la visibilidad de las listas nuevas. */
      counter: number;
    }

    /** Todas las operaciones de Listas, con su peso en el sorteo del recorrido. */
    const OPERATIONS: ReadonlyArray<{ kind: string; weight: number; run: (home: Home, target: Target) => Promise<Reply> }> = [
      { kind: "lista: alta", weight: 5, run: (home, { user, counter }) => user.send("POST", L(home), { name: `Lista ${counter}`, visibility: counter % 2 === 0 ? "PRIVATE" : "HOUSEHOLD" }) },
      { kind: "lista: edición", weight: 3, run: (home, { user, listId, counter }) => user.send("PATCH", L(home, `/${listId}`), { name: `Renombrada ${counter}` }) },
      { kind: "lista: a privada", weight: 2, run: (home, { user, listId }) => user.send("PATCH", L(home, `/${listId}`), { visibility: "PRIVATE" }) },
      { kind: "lista: al hogar", weight: 9, run: (home, { user, listId }) => user.send("PATCH", L(home, `/${listId}`), { visibility: "HOUSEHOLD" }) },
      { kind: "lista: archivar", weight: 2, run: (home, { user, listId }) => user.send("POST", L(home, `/${listId}/archive`)) },
      { kind: "lista: restaurar", weight: 5, run: (home, { user, listId }) => user.send("POST", L(home, `/${listId}/restore`)) },
      { kind: "lista: borrar", weight: 2, run: (home, { user, listId }) => user.send("DELETE", L(home, `/${listId}`)) },
      { kind: "listas: reordenar", weight: 3, run: (home, { user, listOrder }) => user.send("PUT", L(home, "/order"), { order: listOrder }) },
      { kind: "elemento: alta", weight: 12, run: (home, { user, listId, counter }) => user.send("POST", L(home, `/${listId}/items`), { name: `Elemento ${counter}` }) },
      { kind: "elemento: edición", weight: 5, run: (home, { user, item, counter }) => user.send("PATCH", L(home, `/${item.listId}/items/${item.id}`), { name: `Editado ${counter}`, note: `Nota ${counter}` }) },
      { kind: "elemento: asignar", weight: 8, run: (home, { user, item, assignee }) => user.send("PATCH", L(home, `/${item.listId}/items/${item.id}`), { assignedToMemberId: assignee }) },
      { kind: "elemento: marcar", weight: 18, run: (home, { user, item }) => user.send("POST", L(home, `/${item.listId}/items/${item.id}/check`)) },
      { kind: "elemento: desmarcar", weight: 5, run: (home, { user, marked }) => user.send("POST", L(home, `/${marked.listId}/items/${marked.id}/uncheck`)) },
      { kind: "elemento: borrar", weight: 3, run: (home, { user, item }) => user.send("DELETE", L(home, `/${item.listId}/items/${item.id}`)) },
      { kind: "elementos: reordenar", weight: 4, run: (home, { user, listId, itemOrder }) => user.send("PUT", L(home, `/${listId}/items/order`), { order: itemOrder }) },
      { kind: "elementos: vaciar marcados", weight: 5, run: (home, { user, marked }) => user.send("POST", L(home, `/${marked.listId}/clear-checked`)) },
      { kind: "elementos: desmarcar todo", weight: 7, run: (home, { user, marked }) => user.send("POST", L(home, `/${marked.listId}/reset`)) },
    ];

    // Que cada operación del recorrido hace algo se comprueba AQUÍ, una a una: en el recorrido
    // depende de quién gane cada carrera, y una que sale pocas veces podía no surtir efecto nunca.
    it("RF-NUC-161, RF-LIS-17: cada operación del recorrido, por sí sola, cambia algo y llega a la réplica", { timeout: 60_000 }, async () => {
      const home = await newHome("Una a una");
      const [replica] = (await upToDate(home, ana)) as [Replica];
      const previous = await newList(home, ana, { name: "Anterior" });
      for (const [counter, { kind, run }] of OPERATIONS.entries()) {
        const list = await newList(home, ana, { name: kind });
        const items: ListItem[] = [];
        for (const name of ["Uno", "Dos", "Tres"]) items.push(await addItem(home, ana, list.id, { name }));
        const [item, marked] = items as [ListItem, ListItem];
        await ok(ana.send("POST", L(home, `/${list.id}/items/${marked.id}/check`)));
        if (kind === "lista: al hogar") await ok(ana.send("PATCH", L(home, `/${list.id}`), { visibility: "PRIVATE" }));
        if (kind === "lista: restaurar") await ok(ana.send("POST", L(home, `/${list.id}/archive`)));
        await replica.sync();
        await ok(run(home, { user: ana, assignee: home.ana, listId: list.id, item, marked, itemOrder: items.map(({ id }) => id).reverse(), listOrder: [list.id, previous.id], counter }));
        expect((await replica.sync()).changes, kind).not.toEqual([]);
        await expectFaithful(replica, home.ana);
      }
    });

    // La semilla fija QUÉ se pide en cada ronda (operaciones, quién y qué réplicas se sincronizan);
    // el orden en que el servidor atiende lo simultáneo, no: es justo lo que se prueba.
    it("RF-NUC-161, RF-LIS-16 CA1, RF-LIS-17: tras un recorrido pseudoaleatorio con todas las operaciones, también simultáneas, cada réplica es lo que ve su miembro", { timeout: 180_000 }, async () => {
      let round = 0;
      let current: string[] = [];
      onTestFailed(() => void process.stderr.write(`Recorrido pseudoaleatorio fallido en la ronda ${round} (${current.join(", ")}). Para pedir lo mismo otra vez: FOGARR_TEST_SEED=${WALK_SEED} (si es una carrera, puede hacer falta repetirlo)\n`));
      const home = await newHome("Recorrido");
      const random = generator(WALK_SEED);
      const people = [
        { user: ana, memberId: home.ana },
        { user: dani, memberId: home.dani },
        { user: carlos, memberId: home.carlos },
        { user: eva, memberId: home.eva },
      ];
      // Dos dispositivos por persona, con tamaños de página distintos; se sincronizan cuando toca.
      const replicas = people.flatMap(({ user, memberId }) => [
        { replica: new Replica(user, home.id), memberId, limit: 3 },
        { replica: new Replica(user, home.id), memberId, limit: 50 },
      ]);
      let lists: string[] = [];
      let items: Array<{ id: string; listId: string }> = [];
      let checked = new Set<string>();
      const drawn = new Set<string>();
      let effective = 0;

      // Cada operación elige TODO lo aleatorio al crearse, antes de lanzar nada en paralelo, y con su
      // propio generador: lo que gasta depende de cuántos elementos haya, y eso, de las carreras.
      const operation = (own: ReturnType<typeof generator>, counter: number): { kind: string; run: () => Promise<Reply> } => {
        let point = own.int(OPERATIONS.reduce((total, { weight }) => total + weight, 0));
        const { kind, run } = OPERATIONS.find(({ weight }) => (point -= weight) < 0) as (typeof OPERATIONS)[number];
        drawn.add(kind);
        const { user } = own.pick(people);
        const assignee = own.pick(people).memberId;
        const listId = own.pick(lists);
        const item = own.pick(items.filter((candidate) => candidate.listId === listId).concat(own.pick(items)));
        // Casi todos los elementos están sin marcar: al azar, desmarcar o vaciar casi nunca cambiaría nada.
        const marked = own.pick(items.filter((candidate) => checked.has(candidate.id)).concat(item));
        const itemOrder = items.filter((candidate) => candidate.listId === listId && own.chance(0.6)).map((candidate) => candidate.id).reverse();
        const listOrder = lists.filter(() => own.chance(0.5)).reverse();
        return { kind, run: () => run(home, { user, assignee, listId, item, marked, itemOrder, listOrder, counter }) };
      };

      const supply = async (name: string) => {
        const { id: listId } = await newList(home, ana, { name });
        lists.push(listId);
        for (let index = 0; index < 4; index += 1) items.push({ id: (await addItem(home, ana, listId, { name: `${name}, ${index}` })).id, listId });
      };
      for (let index = 0; index < 3; index += 1) await supply(`Inicial ${index}`);

      const ROUNDS = 208;
      for (round = 1; round <= ROUNDS; round += 1) {
        const operations = Array.from({ length: 1 + random.int(5) }, (_, index) => operation(random.fork(), round * 10 + index));
        current = operations.map(({ kind }) => kind);
        const syncing = replicas.filter(() => random.chance(0.15));
        // Las lecturas van a la vez que las escrituras: ninguna puede dejarse atrás un cambio.
        const [replies] = await Promise.all([
          Promise.all(operations.map(async ({ kind, run }) => ({ kind, reply: await run() }))),
          ...syncing.map(({ replica, limit }) => replica.sync(limit)),
        ]);
        for (const { kind, reply } of replies) {
          // 403, 404, 409 y 422 son parte del juego (sin permiso, borrada, archivada…); un 500 no.
          expect([200, 201, 403, 404, 409, 422], `${kind}: ${reply.text}`).toContain(reply.status);
          // Marcar lo ya marcado o vaciar sin marcados responde 200, pero no cambia nada.
          const { changed, cleared, reset } = reply.json ?? {};
          if (reply.status < 300 && changed !== false && cleared !== 0 && reset !== 0) effective += 1;
          // Lo nuevo entra en el sorteo en el orden en que se pidió, no en el que ha llegado.
          if (reply.status !== 201) continue;
          if (kind === "lista: alta") lists.push(String(reply.json?.["id"]));
          else {
            const item = reply.json?.["item"] as ListItem;
            items.push({ id: item.id, listId: item.listId });
          }
        }
        // Lo borrado sale del sorteo (dentro de una ronda ya se cruzan borrados y escrituras).
        const alive = await integrationDb().selectFrom("lists_item").select(["id", "isChecked"]).where("householdId", "=", home.id).execute();
        const aliveIds = new Set(alive.map((row) => row.id));
        checked = new Set(alive.filter((row) => row.isChecked).map((row) => row.id));
        items = items.filter((item) => aliveIds.has(item.id));
        const aliveLists = new Set((await integrationDb().selectFrom("lists_list").select("id").where("householdId", "=", home.id).execute()).map((row) => row.id));
        lists = lists.filter((id) => aliveLists.has(id));
        // Que el azar no deje el sorteo sin nada que tocar.
        if (lists.length < 3 || items.length < 6) await supply(`Reposición ${round}`);
        // La compactación del registro no puede cambiar lo que recibe nadie.
        if (round % 25 === 0) await pruneSyncLog({ now: new Date() });
        if (round % 26 === 0) {
          for (const { replica, memberId, limit } of replicas.filter((_, index) => index % 2 === 0)) {
            await replica.sync(limit);
            await expectFaithful(replica, memberId);
          }
        }
      }

      // Solo depende de la semilla; que cada una surte efecto lo comprueba la prueba anterior.
      expect(OPERATIONS.map(({ kind }) => kind).filter((kind) => !drawn.has(kind)), "operaciones que no han salido en el sorteo").toEqual([]);
      // Un mínimo muy holgado (lo normal son de 200 a 400): que el recorrido no se quede en rechazos.
      expect(effective, "operaciones con efecto").toBeGreaterThan(50);
      for (const { replica, memberId, limit } of replicas) {
        await replica.sync(limit);
        await expectFaithful(replica, memberId);
        // Y una instantánea nueva da lo mismo que haber ido al día.
        const fresh = new Replica(replica.user, home.id);
        await fresh.sync(7);
        expect(byId(fresh.lists.values())).toEqual(byId(replica.lists.values()));
        expect(byId(fresh.items.values())).toEqual(byId(replica.items.values()));
        // Al día, no queda nada por recibir.
        expect((await replica.sync()).changes).toEqual([]);
      }
    });

    it("RF-LIS-04: una lista que aparece mientras se reordena no bloquea entre sí a dos reordenaciones", async () => {
      const home = await newHome("Reordenar a la vez");
      const created: ListSummary[] = [];
      for (const name of ["Una", "Dos", "Tres"]) created.push(await newList(home, ana, { name }));
      // Las filas se bloquean por `id`: la que aparece entretanto es la primera en ese orden.
      const [late, first, last] = byId(created).map((list) => list.id) as [string, string, string];
      // `late` queda la primera, para que moverla a la segunda posición obligue siempre a escribirla.
      await ok(ana.send("PUT", L(home, "/order"), { order: [late, first, last] }));
      await ok(ana.send("POST", L(home, `/${late}/archive`)));
      const replicas = await upToDate(home, ana, eva);

      // Ana ya tiene bloqueada `first` y espera `last`; aparece `late`, y Dani la bloquea y espera `first`.
      const held = await holdInTransaction((trx) => trx.selectFrom("lists_list").select("id").where("id", "=", last).forUpdate().execute());
      const replies: Array<Promise<Reply>> = [];
      try {
        replies.push(ana.send("PUT", L(home, "/order"), { order: [last, late, first] }));
        await waitForLockWaiters(1);
        await ok(carlos.send("POST", L(home, `/${late}/restore`)));
        replies.push(dani.send("PUT", L(home, "/order"), { order: [first, last, late] }));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      for (const reply of await Promise.all(replies)) expect(reply.status, reply.text).toBe(200);
      for (const [index, replica] of replicas.entries()) {
        await replica.sync();
        await expectFaithful(replica, index === 0 ? home.ana : home.eva);
      }
    });

    it("RF-LIS-04, RF-NUC-161: reordenar anota solo las listas que cambian de sitio; sin cambios, nada", async () => {
      const home = await newHome("Orden");
      const [a, b, c] = [await newList(home, ana, { name: "A" }), await newList(home, ana, { name: "B" }), await newList(home, ana, { name: "C" })];
      const [replica] = (await upToDate(home, carlos)) as [Replica];
      await ok(ana.send("PUT", L(home, "/order"), { order: [a.id, c.id, b.id] }));
      expect(idsOf((await replica.sync()).changes, "UPSERT")).toEqual([b.id, c.id].sort());
      await ok(ana.send("PUT", L(home, "/order"), { order: [a.id, c.id, b.id] }));
      expect((await replica.sync()).changes).toEqual([]);
      await expectFaithful(replica, home.carlos);
    });

    it("RF-LIS-16 CA1, RF-NUC-161: las operaciones en bloque anotan un cambio por elemento afectado, y la lista; repetirlas no anota nada", async () => {
      const home = await newHome("En bloque");
      const list = await newList(home, ana, { name: "Compra" });
      const [a, b, c] = [await addItem(home, ana, list.id, { name: "a" }), await addItem(home, ana, list.id, { name: "b" }), await addItem(home, ana, list.id, { name: "c" })];
      for (const item of [a, b]) await ok(carlos.send("POST", L(home, `/${list.id}/items/${item.id}/check`)));
      const [replica] = (await upToDate(home, eva)) as [Replica];

      await ok(carlos.send("POST", L(home, `/${list.id}/reset`)));
      let { changes } = await replica.sync();
      expect([idsOf(changes, "UPSERT"), idsOf(changes, "DELETE")]).toEqual([[list.id, a.id, b.id].sort(), []]);

      await ok(carlos.send("PUT", L(home, `/${list.id}/items/order`), { order: [a.id, c.id, b.id] }));
      ({ changes } = await replica.sync());
      expect(idsOf(changes, "UPSERT")).toEqual([list.id, b.id, c.id].sort());

      for (const item of [a, b]) await ok(carlos.send("POST", L(home, `/${list.id}/items/${item.id}/check`)));
      await replica.sync();
      await ok(carlos.send("POST", L(home, `/${list.id}/clear-checked`)));
      ({ changes } = await replica.sync());
      expect([idsOf(changes, "UPSERT"), idsOf(changes, "DELETE")]).toEqual([[list.id], [a.id, b.id].sort()]);

      const before = replica.since;
      for (const rest of ["reset", "clear-checked"]) await ok(carlos.send("POST", L(home, `/${list.id}/${rest}`)));
      await ok(carlos.send("PATCH", L(home, `/${list.id}/items/${c.id}`), { name: "c" }));
      await ok(carlos.send("PATCH", L(home, `/${list.id}`), { name: "Compra" }));
      await ok(carlos.send("POST", L(home, `/${list.id}/restore`)));
      expect((await replica.sync()).changes).toEqual([]);
      expect(replica.since).toBe(before);

      await ok(ana.send("DELETE", L(home, `/${list.id}`)));
      ({ changes } = await replica.sync());
      expect(idsOf(changes, "DELETE")).toEqual([list.id, c.id].sort());
      expect([replica.lists.size, replica.items.size]).toEqual([0, 0]);
    });
  });

  // ------------------------------------------------------------------ Visibilidad

  describe("privacidad (RF-LIS-17, RF-LIS-02)", () => {
    it("RF-LIS-17: del hogar a privada, los demás reciben la retirada de la lista y de cada elemento, sin ningún texto; lo que su dueño haga después no les llega", async () => {
      const home = await newHome("A privada");
      const list = await newList(home, carlos, { name: "Regalos de Reyes", description: "Que no lo vea nadie" });
      const items = [await addItem(home, carlos, list.id, { name: "Bicicleta roja", note: "Talla 20" }), await addItem(home, carlos, list.id, { name: "Patines" })];
      const replicas = await upToDate(home, ana, dani, eva);
      const [owner] = (await upToDate(home, carlos)) as [Replica];

      await ok(carlos.send("PATCH", L(home, `/${list.id}`), { visibility: "PRIVATE", name: "Regalos secretos" }));
      for (const replica of replicas) {
        const { changes, text } = await replica.sync();
        expect(idsOf(changes, "DELETE"), replica.user.name).toEqual([list.id, ...items.map((item) => item.id)].sort());
        expect(changes.every((change) => !("data" in change))).toBe(true);
        for (const secret of ["Regalos", "Bicicleta", "Patines", "Talla", "Que no lo vea"]) expect(text).not.toContain(secret);
        expect([replica.lists.size, replica.items.size]).toEqual([0, 0]);
      }

      await ok(carlos.send("PATCH", L(home, `/${list.id}`), { name: "Regalos, otra vez" }));
      const added = await addItem(home, carlos, list.id, { name: "Tambor" });
      await ok(carlos.send("POST", L(home, `/${list.id}/items/${items[0]?.id}/check`)));
      await ok(carlos.send("POST", L(home, `/${list.id}/clear-checked`)));
      await ok(carlos.send("POST", L(home, `/${list.id}/archive`)));
      for (const replica of replicas) {
        const { changes, text } = await replica.sync();
        expect(changes, replica.user.name).toEqual([]);
        for (const id of [list.id, added.id, ...items.map((item) => item.id)]) expect(text).not.toContain(id);
      }
      // La respuesta de una instantánea nueva tampoco la menciona.
      for (const user of [ana, dani, eva]) {
        const { text } = await new Replica(user, home.id).sync(1);
        expect(text).not.toContain(list.id);
        expect(text).not.toContain("Tambor");
      }
      await owner.sync();
      await expectFaithful(owner, home.carlos);
      expect(owner.lists.get(list.id)?.name).toBe("Regalos, otra vez");
    });

    it("RF-LIS-17: una privada creada, usada y borrada nunca aparece para otros, tampoco para el OWNER", async () => {
      const home = await newHome("Nunca vista");
      const replicas = await upToDate(home, ana, dani, eva);
      const [owner] = (await upToDate(home, carlos)) as [Replica];
      const list = await newList(home, carlos, { name: "Solo mía", visibility: "PRIVATE" });
      const item = await addItem(home, carlos, list.id, { name: "Cosa mía" });
      expect(idsOf((await owner.sync()).changes, "UPSERT")).toEqual([list.id, item.id].sort());
      const nothing = async () => {
        for (const replica of replicas) {
          const { changes, text } = await replica.sync();
          expect(changes, replica.user.name).toEqual([]);
          expect(text).not.toContain(list.id);
          expect(text).not.toContain(item.id);
        }
      };
      await nothing();
      await ok(carlos.send("DELETE", L(home, `/${list.id}`)));
      await nothing();
      expect(idsOf((await owner.sync()).changes, "DELETE")).toEqual([list.id, item.id].sort());
    });

    it("RF-LIS-17: de privada al hogar, los demás la reciben entera, también los elementos que no se han tocado", async () => {
      const home = await newHome("Al hogar");
      const list = await newList(home, carlos, { name: "Borrador", visibility: "PRIVATE" });
      const items = [await addItem(home, carlos, list.id, { name: "Uno" }), await addItem(home, carlos, list.id, { name: "Dos" })];
      const replicas = await upToDate(home, ana, eva);
      await ok(carlos.send("PATCH", L(home, `/${list.id}`), { visibility: "HOUSEHOLD" }));
      for (const [index, replica] of replicas.entries()) {
        expect(idsOf((await replica.sync(2)).changes, "UPSERT")).toEqual([list.id, ...items.map((item) => item.id)].sort());
        await expectFaithful(replica, index === 0 ? home.ana : home.eva);
      }
    });

    it("RF-LIS-02 CA2, RF-LIS-17: si un ADMIN hace privada una lista ajena, se le retira a quien la creó", async () => {
      const home = await newHome("Se la queda");
      const list = await newList(home, carlos, { name: "De Carlos" });
      const item = await addItem(home, carlos, list.id, { name: "Suyo" });
      const [creator, admin] = (await upToDate(home, carlos, dani)) as [Replica, Replica];
      await ok(dani.send("PATCH", L(home, `/${list.id}`), { visibility: "PRIVATE" }));
      const { changes, text } = await creator.sync();
      expect(idsOf(changes, "DELETE")).toEqual([list.id, item.id].sort());
      expect(text).not.toContain("De Carlos");
      await admin.sync();
      expect(admin.lists.get(list.id)?.ownerMemberId).toBe(home.dani);
      await ok(dani.send("PATCH", L(home, `/${list.id}/items/${item.id}`), { name: "Ahora de Dani" }));
      expect((await creator.sync()).changes).toEqual([]);
      await expectFaithful(creator, home.carlos);
    });

    it("RF-LIS-17: un elemento que pasa de una lista del hogar a una privada se les retira a los demás, y al volver lo reciben (simulado: no hay ruta)", async () => {
      const home = await newHome("Mudanza");
      const shared = await newList(home, carlos, { name: "De todos" });
      const own = await newList(home, carlos, { name: "Solo de Carlos", visibility: "PRIVATE" });
      const item = await addItem(home, carlos, shared.id, { name: "Viajero" });
      const [other, owner] = (await upToDate(home, ana, carlos)) as [Replica, Replica];
      const move = (from: ListSummary, to: ListSummary, name: string) =>
        tenantDb(integrationDb(), home.id).transaction(async (tx) => {
          const now = new Date();
          await tx.updateTable("lists_item").set({ listId: to.id, name, updatedAt: now }).where("id", "=", item.id).execute();
          await recordChanges(tx, { now }, itemChanges([item.id], "UPSERT", to, from));
        });

      await move(shared, own, "Viajero escondido");
      const { changes, text } = await other.sync();
      expect(changes).toEqual([{ entityType: "listItem", id: item.id, op: "DELETE" }]);
      expect(text).not.toContain(own.id);
      expect(text).not.toContain("Viajero");
      await owner.sync();
      await expectFaithful(owner, home.carlos);

      await move(own, shared, "Viajero de vuelta");
      expect(idsOf((await other.sync()).changes, "UPSERT")).toEqual([item.id]);
      await expectFaithful(other, home.ana);
    });
  });

  // ------------------------------------------------------------------ Hogar nuevo y altas en bloque

  describe("hogar nuevo y altas en bloque", () => {
    const changesOf = (householdId: string) =>
      integrationDb().selectFrom("core_sync_change").select(["revision", "entityType", "entityId", "op", "audience"]).where("householdId", "=", householdId).orderBy("revision").execute();

    it("RF-NUC-161, RF-LIS-06: la lista «Compra» que nace con el hogar, y la que se crea al activar el módulo, quedan anotadas y llegan por la incremental", async () => {
      const home = await newHome("Recién creado", { keepDefaultList: true });
      const [born] = await integrationDb().selectFrom("lists_list").select(["id", "name"]).where("householdId", "=", home.id).execute();
      expect(born?.name).toBe("Compra");
      expect(await changesOf(home.id)).toEqual([{ revision: 1, entityType: "list", entityId: born?.id, op: "UPSERT", audience: null }]);
      const { page } = await pull(ana, home.id, { since: 0 });
      expect(page).toMatchObject({ reset: false, revision: 1, changes: [{ entityType: "list", id: born?.id, op: "UPSERT" }] });

      // Sin listas, reactivar el módulo crea otra: la anota la activación.
      await ok(ana.send("DELETE", L(home, `/${born?.id}`)));
      const [replica] = (await upToDate(home, ana)) as [Replica];
      await ok(ana.send("PUT", householdPath(home.id, "/modules/lists"), { enabled: false }));
      await ok(ana.send("PUT", householdPath(home.id, "/modules/lists"), { enabled: true }));
      const { changes, reset } = await replica.sync();
      expect([reset, changes.length]).toEqual([false, 1]);
      await expectFaithful(replica, home.ana);
    });

    it("RF-NUC-161, RF-LIS-31 (alta en bloque): `createItems` anota la lista una vez y cada elemento creado, en una sola reserva; un reenvío no anota nada y un lote que falla, tampoco", async () => {
      const home = await newHome("En bloque");
      const list = await newList(home, ana, { name: "Grande" });
      const [replica] = (await upToDate(home, eva)) as [Replica];
      const bulk = async (items: Array<{ id: string; name: string }>) => {
        const { ctx } = await loadHouseholdContext({ kind: "user", userId: ana.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
        return createItems(ctx, { listId: list.id, items });
      };
      const items = ["Pan", "Leche", "Huevos"].map((name) => ({ id: createId(), name }));
      const since = (await changesOf(home.id)).length;
      await bulk(items);
      expect((await changesOf(home.id)).slice(since).map((change) => [change.entityType, change.entityId, change.op])).toEqual([["list", list.id, "UPSERT"], ...items.map((item) => ["listItem", item.id, "UPSERT"])]);

      const total = since + 4;
      await bulk(items);
      expect((await changesOf(home.id)).length).toBe(total);
      await expect(bulk([{ id: createId(), name: "Queso" }, { id: createId(), name: " " }])).rejects.toThrow();
      expect((await changesOf(home.id)).length).toBe(total);

      // Mezcla de reenvío y alta nueva: solo se anota la nueva, con su lista.
      const extra = { id: createId(), name: "Queso" };
      await bulk([items[0] as (typeof items)[number], extra]);
      expect((await changesOf(home.id)).slice(total).map((change) => change.entityId)).toEqual([list.id, extra.id]);
      await replica.sync();
      await expectFaithful(replica, home.eva);
    });
  });

  // ------------------------------------------------------------------ Miembros

  describe("miembros que salen y vuelven", () => {
    it("RF-LIS-17, RF-LIS-15 CA5: quien sale recibe 404; los demás, sus elementos sin asignar; sus privadas no aparecen para nadie; si vuelve, se pone al día", async () => {
      const home = await newHome("Salida");
      const shared = await newList(home, ana, { name: "Con Carlos" });
      const pending = await addItem(home, ana, shared.id, { name: "Pendiente", assignedToMemberId: home.carlos });
      const done = await addItem(home, ana, shared.id, { name: "Hecho", assignedToMemberId: home.carlos });
      await ok(ana.send("POST", L(home, `/${shared.id}/items/${done.id}/check`)));
      // Las dos ramas del manejador caen en esta lista: es privada suya y tiene un pendiente suyo.
      const own = await newList(home, carlos, { name: "Diario de Carlos", visibility: "PRIVATE" });
      const ownItem = await addItem(home, carlos, own.id, { name: "Intimidad", assignedToMemberId: home.carlos });
      const others = await upToDate(home, ana, dani, eva);
      const [his] = (await upToDate(home, carlos)) as [Replica];

      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      const revision = async () => (await integrationDb().selectFrom("core_household").select("syncRevision").where("id", "=", home.id).executeTakeFirstOrThrow()).syncRevision;
      const before = await revision();
      await deliverMemberLeft(home.id, home.carlos);
      // Dos listas y dos elementos, cada uno una vez. Repetir la entrega no anota nada.
      expect(await revision()).toBe(before + 4);
      await deliverMemberLeft(home.id, home.carlos);
      expect(await revision()).toBe(before + 4);

      expect((await carlos.get(householdPath(home.id, `/sync?scope=lists&since=${his.since}`))).status).toBe(404);
      expect((await carlos.get(householdPath(home.id, "/sync?scope=lists"))).status).toBe(404);
      for (const [index, replica] of others.entries()) {
        const { changes, text } = await replica.sync();
        expect(idsOf(changes, "UPSERT")).toEqual([shared.id, pending.id].sort());
        expect(idsOf(changes, "DELETE")).toEqual([]);
        expect(replica.items.get(pending.id)?.assignedToMemberId).toBeNull();
        for (const secret of [own.id, ownItem.id, "Diario", "Intimidad"]) expect(text).not.toContain(secret);
        await expectFaithful(replica, [home.ana, home.dani, home.eva][index] as string);
      }

      await ok(ana.send("PATCH", L(home, `/${shared.id}`), { name: "Sin Carlos" }));
      await integrationDb().updateTable("core_member").set({ status: "ACTIVE", leftAt: null }).where("id", "=", home.carlos).execute();
      expect((await his.sync()).reset).toBe(false);
      await expectFaithful(his, home.carlos);
      expect(his.lists.get(shared.id)?.name).toBe("Sin Carlos");
      expect(his.lists.get(own.id)?.archivedAt).toEqual(expect.any(String));
    });

    it("RF-LIS-15 CA5: una asignación en vuelo mientras el miembro sale no le deja el elemento asignado", async () => {
      const home = await newHome("Asignación en vuelo");
      const list = await newList(home, ana, { name: "Compra" });
      const item = await addItem(home, ana, list.id, { name: "Leche" });
      const [replica] = (await upToDate(home, eva)) as [Replica];

      // Ana ya ha comprobado que Carlos es miembro activo y se queda a punto de escribir el elemento.
      const held = await holdInTransaction((trx) => trx.selectFrom("lists_item").select("id").where("id", "=", item.id).forUpdate().execute());
      const assigning = ana.send("PATCH", L(home, `/${list.id}/items/${item.id}`), { assignedToMemberId: home.carlos });
      let leaving: Promise<Reply> | undefined;
      try {
        await waitForLockWaiters(1);
        // El evento se entrega en cuanto se confirma la baja.
        leaving = dani.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)).then(async (reply) => {
          await deliverMemberLeft(home.id, home.carlos);
          return reply;
        });
        await Promise.race([leaving, waitForLockWaiters(2)]);
      } finally {
        await held.release();
      }
      await ok(assigning);
      await ok(leaving);
      const row = await integrationDb().selectFrom("lists_item").select("assignedToMemberId").where("id", "=", item.id).executeTakeFirstOrThrow();
      expect(row.assignedToMemberId).toBeNull();
      await replica.sync();
      await expectFaithful(replica, home.eva);
    });

    it("RF-LIS-15 CA5, RF-LIS-04: una lista privada que aparece mientras se procesa la baja no bloquea entre sí a la baja y a una reordenación", async () => {
      const home = await newHome("Privada en vuelo");
      // El bloqueo va por `id`: la que aparezca irá siempre delante de la que ya estaba. Se ponen a
      // mano porque, con la baja confirmada, los servicios ya no dejan crearla.
      const [early, last] = [`a0${createId().slice(2)}`, `zz${createId().slice(2)}`];
      const seedPrivate = (id: string) =>
        seedReplicated([home.id], (trx) => trx.insertInto("lists_list").values({ id, householdId: home.id, name: "Diario", visibility: "PRIVATE", ownerMemberId: home.carlos, createdByMemberId: home.carlos }).execute());
      await seedPrivate(last);
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      const held = await holdInTransaction((trx) => trx.selectFrom("lists_list").select("id").where("id", "=", last).forUpdate().execute());
      const running: Array<Promise<unknown>> = [];
      try {
        running.push(deliverMemberLeft(home.id, home.carlos));
        await waitForLockWaiters(1);
        await seedPrivate(early);
        // Ana bloquea la nueva y espera a `last`, igual que la baja.
        running.push(ok(ana.send("PUT", L(home, "/order"), { order: [] })));
        await waitForLockWaiters(2);
      } finally {
        await held.release();
      }
      expect((await Promise.allSettled(running)).map((result) => (result.status === "rejected" ? String(result.reason) : result.status))).toEqual(["fulfilled", "fulfilled"]);
      const rows = await integrationDb().selectFrom("lists_list").select(["id", "archivedAt"]).where("id", "in", [last, early]).execute();
      expect(rows.map((row) => row.archivedAt)).toEqual([expect.any(Date), expect.any(Date)]);
    });

    it("RF-LIS-15 CA5, RF-NUC-40: si vuelve antes de que se procese su baja, no se le quita ni se le archiva nada", async () => {
      const home = await newHome("Vuelve antes");
      const shared = await newList(home, ana, { name: "Compra" });
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      await integrationDb().updateTable("core_member").set({ status: "ACTIVE", leftAt: null }).where("id", "=", home.carlos).execute();
      const item = await addItem(home, ana, shared.id, { name: "Leche", assignedToMemberId: home.carlos });
      const own = await newList(home, carlos, { name: "Diario", visibility: "PRIVATE" });
      await deliverMemberLeft(home.id, home.carlos);
      expect((await integrationDb().selectFrom("lists_item").select("assignedToMemberId").where("id", "=", item.id).executeTakeFirstOrThrow()).assignedToMemberId).toBe(home.carlos);
      expect((await integrationDb().selectFrom("lists_list").select("archivedAt").where("id", "=", own.id).executeTakeFirstOrThrow()).archivedAt).toBeNull();
    });

    it("RF-LIS-15 CA5, RF-LIS-10, RF-LIS-12: lo marcado conserva la asignación de quien salió, pero al desmarcarlo queda sin asignar", async () => {
      const home = await newHome("Desmarcar");
      const list = await newList(home, ana, { name: "Compra" });
      const items: ListItem[] = [];
      for (const [name, member] of [["Uno", home.carlos], ["Dos", home.carlos], ["Tres", home.dani]] as const) {
        const item = await addItem(home, ana, list.id, { name, assignedToMemberId: member });
        items.push(item);
        await ok(ana.send("POST", L(home, `/${list.id}/items/${item.id}/check`)));
      }
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      await deliverMemberLeft(home.id, home.carlos);
      const [replica] = (await upToDate(home, eva)) as [Replica];
      const assigned = async () => {
        const rows = await integrationDb().selectFrom("lists_item").select(["id", "assignedToMemberId"]).where("listId", "=", list.id).execute();
        return items.map((item) => rows.find((row) => row.id === item.id)?.assignedToMemberId);
      };
      expect(await assigned()).toEqual([home.carlos, home.carlos, home.dani]);
      await ok(ana.send("POST", L(home, `/${list.id}/items/${items[0]?.id}/uncheck`)));
      expect(await assigned()).toEqual([null, home.carlos, home.dani]);
      await ok(ana.send("POST", L(home, `/${list.id}/reset`)));
      expect(await assigned()).toEqual([null, null, home.dani]);
      await replica.sync();
      await expectFaithful(replica, home.eva);
    });

    it("RF-LIS-02, RF-LIS-03 (baja en vuelo): lo que quien sale tenía a medias no deja una lista privada activa sin dueño", async () => {
      const home = await newHome("A medias");
      const shared = await newList(home, dani, { name: "Compra" });
      const own = await newList(home, dani, { name: "Diario", visibility: "PRIVATE" });
      // Tres peticiones de Dani ya autorizadas que se guardan después de procesar su baja.
      const { ctx } = await loadHouseholdContext({ kind: "user", userId: dani.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.dani}`)));
      await deliverMemberLeft(home.id, home.dani);
      const late = await Promise.allSettled([
        createList(ctx, { name: "Nueva", visibility: "PRIVATE" }),
        updateList(ctx, { listId: shared.id, visibility: "PRIVATE" }),
        restoreList(ctx, { listId: own.id }),
      ]);
      const active = await integrationDb().selectFrom("lists_list").select("name").where("householdId", "=", home.id).where("visibility", "=", "PRIVATE").where("archivedAt", "is", null).execute();
      expect(active).toEqual([]);
      for (const result of late) expect(result).toMatchObject({ status: "rejected", reason: { code: "NOT_FOUND" } });
    });

    it("RF-LIS-06 CA5, RF-LIS-15 CA5: al reactivar el módulo se aplica la baja de quien salió mientras estaba desactivado, una sola vez, y no se toca lo de quien ha vuelto", async () => {
      const home = await newHome("Reactivar");
      await integrationDb().updateTable("core_member").set({ role: "MEMBER" }).where("id", "=", home.eva).execute();
      const shared = await newList(home, ana, { name: "Compra" });
      const pending: ListItem[] = [];
      const own: ListSummary[] = [];
      for (const [user, member] of [[carlos, home.carlos], [dani, home.dani], [eva, home.eva]] as const) {
        pending.push(await addItem(home, ana, shared.id, { name: "Pendiente", assignedToMemberId: member }));
        own.push(await newList(home, user, { name: "Diario", visibility: "PRIVATE" }));
      }
      const done = await addItem(home, ana, shared.id, { name: "Hecho", assignedToMemberId: home.carlos });
      await ok(ana.send("POST", L(home, `/${shared.id}/items/${done.id}/check`)));
      const [replica] = (await upToDate(home, ana)) as [Replica];
      const toggle = (enabled: boolean) => ok(ana.send("PUT", householdPath(home.id, "/modules/lists"), { enabled }));

      // Con el módulo desactivado, el bus no entrega la baja a Listas.
      await toggle(false);
      for (const member of [home.carlos, home.dani, home.eva]) await ok(ana.send("DELETE", householdPath(home.id, `/members/${member}`)));
      await integrationDb().updateTable("core_member").set({ status: "ACTIVE", leftAt: null }).where("id", "=", home.eva).execute();
      const revision = async () => (await integrationDb().selectFrom("core_household").select("syncRevision").where("id", "=", home.id).executeTakeFirstOrThrow()).syncRevision;
      const before = await revision();
      await toggle(true);

      const items = await integrationDb().selectFrom("lists_item").select(["id", "assignedToMemberId"]).where("listId", "=", shared.id).execute();
      expect([...pending, done].map((item) => items.find((row) => row.id === item.id)?.assignedToMemberId)).toEqual([null, null, home.eva, home.carlos]);
      const lists = await integrationDb().selectFrom("lists_list").select(["id", "archivedAt"]).where("householdId", "=", home.id).execute();
      expect(lists).toHaveLength(4);
      expect([shared, ...own].map((list) => lists.find((row) => row.id === list.id)?.archivedAt !== null)).toEqual([false, true, true, false]);
      // La compartida, las dos privadas y los dos elementos: cada uno una vez.
      expect(await revision()).toBe(before + 5);
      const { changes, reset, text } = await replica.sync();
      expect(reset).toBe(false);
      expect(idsOf(changes, "UPSERT")).toEqual([shared.id, pending[0]?.id, pending[1]?.id].sort());
      expect(text).not.toContain("Diario");
      await expectFaithful(replica, home.ana);

      await toggle(false);
      await toggle(true);
      expect(await revision()).toBe(before + 5);
    });

    it("RF-LIS-06 CA5 (a la vez): reactivar el módulo no se bloquea con una escritura en vuelo ni con otra baja", async () => {
      const home = await newHome("Reactivar a la vez");
      const list = await newList(home, ana, { name: "Compra" });
      const item = await addItem(home, ana, list.id, { name: "Leche", assignedToMemberId: home.carlos });
      // Una petición de Ana ya autorizada cuando se desactiva el módulo.
      const { ctx } = await loadHouseholdContext({ kind: "user", userId: ana.id, deviceId: null }, home.id, { descriptors: registry.descriptors, disabledModules: [] });
      await ok(ana.send("PUT", householdPath(home.id, "/modules/lists"), { enabled: false }));
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      const held = await holdInTransaction((trx) => trx.selectFrom("lists_item").select("id").where("id", "=", item.id).forUpdate().execute());
      const running: Array<Promise<unknown>> = [];
      try {
        // Tiene la lista y espera el elemento; después pedirá el hogar.
        running.push(updateItem(ctx, { listId: list.id, itemId: item.id, assignedToMemberId: home.eva }));
        await waitForLockWaiters(1);
        // Tiene el hogar y espera la lista.
        running.push(ok(ana.send("PUT", householdPath(home.id, "/modules/lists"), { enabled: true })));
        await waitForLockWaiters(2);
        // Espera el hogar.
        running.push(ok(ana.send("DELETE", householdPath(home.id, `/members/${home.dani}`))));
        await waitForLockWaiters(3);
      } finally {
        await held.release();
      }
      expect((await Promise.allSettled(running)).map((result) => (result.status === "rejected" ? String(result.reason) : result.status))).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
      expect((await integrationDb().selectFrom("lists_item").select("assignedToMemberId").where("id", "=", item.id).executeTakeFirstOrThrow()).assignedToMemberId).toBe(home.eva);
    });

    it("RF-LIS-17, RF-NUC-161 (quien se une o vuelve): no recibe ni los identificadores de lo que ya era privado cuando llegó, aunque pida desde el principio", async () => {
      const home = await newHome("Llega tarde");
      const list = await newList(home, ana, { name: "Antes de todos" });
      const item = await addItem(home, ana, list.id, { name: "Secreto" });
      await ok(ana.send("PATCH", L(home, `/${list.id}`), { visibility: "PRIVATE" }));
      const joinByInvite = async (user: User) => {
        const invite = await ok(ana.send("POST", householdPath(home.id, "/invites"), { role: "MEMBER", expiresAt: new Date(Date.now() + 86_400_000).toISOString() }));
        await ok(user.send("POST", "/api/v1/invites/claim", { token: invite.json?.["token"] }));
      };
      const nothing = async (user: User) => {
        const at = (await integrationDb().selectFrom("core_household").select("syncRevision").where("id", "=", home.id).executeTakeFirstOrThrow()).syncRevision;
        for (const since of [0, 1, at - 1]) {
          const { page, text } = await pull(user, home.id, { since });
          expect(page.reset, String(since)).toBe(true);
          for (const secret of [list.id, item.id, "Secreto"]) expect(text).not.toContain(secret);
        }
      };
      const fede = await createUser("Federica");
      await joinByInvite(fede);
      await nothing(fede);
      // Desde su llegada, incremental como cualquiera.
      const replica = new Replica(fede, home.id);
      await replica.sync();
      const later = await newList(home, ana, { name: "Para todos" });
      expect(await replica.sync()).toMatchObject({ reset: false, changes: [{ id: later.id, op: "UPSERT" }] });

      // Quien vuelve, igual: lo que pasó a privado mientras estaba fuera no se le menciona.
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      await ok(ana.send("PATCH", L(home, `/${later.id}`), { visibility: "PRIVATE" }));
      await joinByInvite(carlos);
      await nothing(carlos);
      expect((await pull(carlos, home.id, { since: 0 })).text).not.toContain(later.id);
    });

    it("guardián de destinatarios: rechaza al confirmar un cambio de visibilidad que no avisa a quien la veía, o que se deja los elementos", async () => {
      const home = await newHome("Mal anotado");
      const list = await newList(home, ana, { name: "De todos" });
      const item = await addItem(home, ana, list.id, { name: "Pan" });
      const hide = (changes: (before: ListSummary, after: ListSummary) => Parameters<typeof recordChanges>[2]) =>
        tenantDb(integrationDb(), home.id).transaction(async (tx) => {
          await tx.updateTable("lists_list").set({ visibility: "PRIVATE", ownerMemberId: home.ana }).where("id", "=", list.id).execute();
          await recordChanges(tx, { now: new Date() }, changes(list, { ...list, visibility: "PRIVATE", ownerMemberId: home.ana }));
        });
      await expect(hide((_, after) => [listChange(after), ...itemChanges([item.id], "UPSERT", after)])).rejects.toThrow(/destinatarios/);
      await expect(hide((before, after) => [listChange(after, "UPSERT", before)])).rejects.toThrow(/cada elemento/);
      await expect(hide((before, after) => [listChange(after, "UPSERT", before), ...itemChanges([item.id], "UPSERT", after)])).rejects.toThrow(/sincronización/);
      await hide((before, after) => [listChange(after, "UPSERT", before), ...itemChanges([item.id], "UPSERT", after, before)]);
    });

    it("RF-NUC-161: la salida de un miembro a la vez que otros marcan y reordenan ni se bloquea ni deja réplicas atrás", async () => {
      const home = await newHome("Salida a la vez");
      const lists: ListSummary[] = [];
      const items: ListItem[] = [];
      for (let index = 0; index < 4; index += 1) {
        const list = await newList(home, ana, { name: `Lista ${index}` });
        lists.push(list);
        for (let each = 0; each < 3; each += 1) items.push(await addItem(home, ana, list.id, { name: `${each}`, assignedToMemberId: home.carlos }));
      }
      const replicas = await upToDate(home, ana, eva);
      const order = lists.map((list) => list.id);
      await ok(ana.send("DELETE", householdPath(home.id, `/members/${home.carlos}`)));
      const left = deliverMemberLeft(home.id, home.carlos);
      const replies = Promise.all([
        ...items.map((item) => eva.send("POST", L(home, `/${item.listId}/items/${item.id}/check`))),
        ana.send("PUT", L(home, "/order"), { order: [...order].reverse() }),
        dani.send("PUT", L(home, "/order"), { order: [order[2], order[0], order[3], order[1]] }),
      ]);
      await Promise.all([left, replies, ...replicas.map((replica) => replica.sync(2))]);
      for (const reply of await replies) expect(reply.status, reply.text).toBe(200);
      for (const [index, replica] of replicas.entries()) {
        await replica.sync();
        await expectFaithful(replica, index === 0 ? home.ana : home.eva);
      }
    });
  });

  // ------------------------------------------------------------------ Acceso

  describe("quién puede sincronizar", () => {
    const status = async (user: User, householdId: string, query: string) => (await user.get(householdPath(householdId, `/sync?${query}`))).status;

    it("RF-NUC-161: hogar ajeno y ámbito que no existe, 404; un GUEST, sin permiso para ver listas, 403; sin sesión, 401", async () => {
      const home = await newHome("Acceso");
      const outsider = await createUser("Olga");
      expect(await status(outsider, home.id, "scope=lists")).toBe(404);
      for (const scope of ["nada", "expenses", "core", "__proto__"]) expect(await status(ana, home.id, `scope=${scope}`), scope).toBe(404);
      const guest = await createUser("Gus");
      await join(home.id, guest, "GUEST");
      expect(await status(guest, home.id, "scope=lists")).toBe(403);
      expect(await status(eva, home.id, "scope=lists")).toBe(200);
      expect((await call("GET", householdPath(home.id, "/sync?scope=lists"))).status).toBe(401);
    });

    it("RF-NUC-161: un cursor que no es de aquí es un error de validación, nunca un 500", async () => {
      const home = await newHome("Cursores");
      await newList(home, ana, { name: "Una" });
      const encode = (position: string) => Buffer.from(JSON.stringify(["lists", 0, position]), "utf8").toString("base64url");
      for (const cursor of ["basura", encode("otra:cosa"), encode("list:"), encode("listItem:a\u0000b"), encode("x"), encode(`list:${"a".repeat(65)}`)]) {
        const reply = await ana.get(householdPath(home.id, `/sync?scope=lists&cursor=${encodeURIComponent(cursor)}`));
        expect(reply.status, cursor).toBe(422);
        expect(reply.json).toMatchObject({ code: "VALIDATION_ERROR", data: { field: "cursor" } });
      }
      // Bien formado pero de una entidad que ya no existe: sigue por donde iba.
      expect(await status(ana, home.id, `scope=lists&cursor=${encode("list:a")}`)).toBe(200);
    });

    it("RF-NUC-161, RF-LIS-06: con el módulo desactivado, 404; al activarlo, la lista predeterminada llega a la réplica", async () => {
      const home = await newHome("Módulo");
      const [replica] = (await upToDate(home, eva)) as [Replica];
      const toggle = (enabled: boolean) => ok(ana.send("PUT", householdPath(home.id, "/modules/lists"), { enabled }));
      await toggle(false);
      expect(await status(ana, home.id, "scope=lists")).toBe(404);
      await toggle(true);
      const { changes, reset } = await replica.sync();
      expect([changes.length, reset]).toEqual([1, false]);
      expect([...replica.lists.values()].map((list) => list.name)).toEqual(["Compra"]);
      await expectFaithful(replica, home.eva);
    });

    it("RF-NUC-161: un hogar archivado se puede seguir sincronizando", async () => {
      const home = await newHome("Archivado");
      const list = await newList(home, ana, { name: "Queda" });
      const [replica] = (await upToDate(home, carlos)) as [Replica];
      await addItem(home, ana, list.id, { name: "Último" });
      await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", home.id).execute();
      expect((await replica.sync()).changes).toHaveLength(2);
      await expectFaithful(replica, home.carlos);
      expect((await new Replica(eva, home.id).sync()).reset).toBe(true);
    });
  });

  // ------------------------------------------------------------------ Guardián

  it("RF-NUC-161: el guardián de las pruebas rechaza al confirmar una escritura sin anotar o anotada con otra operación", async () => {
    const home = await newHome("Guardián");
    const list = await newList(home, ana, { name: "Vigilada" });
    const item = await addItem(home, ana, list.id, { name: "Intacto" });
    const db = tenantDb(integrationDb(), home.id);
    const now = new Date();
    await expect(db.transaction((tx) => tx.updateTable("lists_item").set({ name: "Colado" }).where("id", "=", item.id).execute())).rejects.toThrow(/lists_item sin su recordChange/);
    await expect(db.deleteFrom("lists_item").where("id", "=", item.id).execute()).rejects.toThrow(/sin su recordChange/);
    // La lista anotada, pero no el elemento que cae con ella.
    await expect(
      db.transaction(async (tx) => {
        await tx.deleteFrom("lists_list").where("id", "=", list.id).execute();
        await recordChanges(tx, { now }, [listChange(list, "DELETE")]);
      }),
    ).rejects.toThrow(/lists_item sin su recordChange/);
    await expect(
      db.transaction(async (tx) => {
        await tx.updateTable("lists_item").set({ name: "Colado" }).where("id", "=", item.id).execute();
        await recordChanges(tx, { now }, itemChanges([item.id], "DELETE", list));
      }),
    ).rejects.toThrow(/anotado: DELETE/);
    const rows = await integrationDb().selectFrom("lists_item").select("name").where("id", "=", item.id).execute();
    expect(rows).toEqual([{ name: "Intacto" }]);
  });
});
