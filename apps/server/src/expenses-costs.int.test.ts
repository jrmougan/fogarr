import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EntityRef, MemberRole } from "@fogarr/core/kernel";
import { addToPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { link } from "@/core/attachments";
import { linkCosts, recordCost, removeCost, sumCostsBySubject, updateCost, type CostPatch, type RecordCostInput } from "@/core/costs";
import { costLockKey } from "@/core/costs/config";
import { loadHouseholdContext } from "@/core/households";
import { listFor, upsert } from "@/core/reminders";
import { createTranslatorFactory, type Translate } from "@/core/i18n";
import { defineRegistry, type CostRecord, type HouseholdContext } from "@/core/kernel";
import { registerCostSource, withCostableTestEntity } from "@/core/testing/costable";
import { holdHouseholdKey, holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { seedExpenses } from "@/modules/expenses/seed";
import { costProvider } from "@/modules/expenses/server/cost-provider";
import { moduleMessages } from "@/modules/messages";
import { registry } from "@/modules/registry";
import { createApp } from "./app";
import { bootstrap, type Bootstrapped } from "./bootstrap";
import { verifyHouseholdLedger } from "../scripts/verify-ledger";

// «Gasto asociado» de extremo a extremo contra PostgreSQL REAL (docs/spec/02-gastos.md,
// RF-GAS-57 y apartado 8.1; docs/cambios/2026-12-20-costes-y-gasto-asociado.md): el servicio de
// costes del núcleo y Gastos como proveedor, sin dobles. Ningún módulo origina costes todavía:
// el origen es la entidad de prueba de `@/core/testing/costable` y el sujeto, un vehículo real.
// Cada prueba trabaja en un hogar NUEVO y acaba comprobando su libro mayor.

const ORIGIN = "https://fogarr.test";
const PASSWORD = "contraseña-larga-de-prueba";
const SESSION = "__Secure-fogarr_session";
const TZ = "Europe/Madrid";

interface Reply {
  status: number;
  json: Record<string, unknown> | null;
  text: string;
}

interface User {
  id: string;
  cookie: string;
  get(path: string): Promise<Reply>;
  send(method: string, path: string, body?: unknown): Promise<Reply>;
}

// Además de resolver las entidades de prueba, Vehículos se suscribe a los eventos de costes:
// con la cola parada, cada evento emitido deja su fila en `core_event_outbox` y se puede contar.
const COST_EVENTS = ["core.cost.recorded", "core.cost.updated", "core.cost.removed", "core.cost.detached"];
const testRegistry = defineRegistry(
  withCostableTestEntity([...registry.manifests]).map((manifest) =>
    manifest.descriptor.id === "vehicles" ? { ...manifest, consumes: COST_EVENTS.map((event) => ({ event, handler: async () => async () => undefined })) } : manifest,
  ),
);

describe.skipIf(!integrationDatabaseAvailable())("gastos: proveedor de costes (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  let app: ReturnType<typeof createApp>;
  let t: Translate;
  let ipCounter = 0;
  let passwordHash = "";
  let photo: Buffer;
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1");
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-costs-"));

  async function call(method: string, url: string, options: { cookie?: string; body?: unknown; form?: FormData } = {}): Promise<Reply> {
    const headers: Record<string, string> = { "x-forwarded-for": `198.51.100.${(ipCounter += 1) % 250}`, origin: ORIGIN };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    if (options.cookie) headers["cookie"] = options.cookie;
    const body = options.form ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
    const response = await app.request(url, { method, headers, ...(body === undefined ? {} : { body }) });
    const text = await response.text();
    let json: Record<string, unknown> | null = null;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  async function signIn(id: string, email: string): Promise<User> {
    const response = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `203.0.113.${(ipCounter += 1) % 250}` },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION}=`))?.split(";")[0];
    if (!cookie) throw new Error("el inicio de sesión no ha fijado la cookie");
    return { id, cookie, get: (url) => call("GET", url, { cookie }), send: (method, url, body = {}) => call(method, url, { cookie, body }) };
  }

  async function createUser(name: string): Promise<User> {
    const id = createId();
    const email = `${name.toLowerCase()}@fogarr.test`;
    await integrationDb().insertInto("core_user").values({ id, name, email }).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: id, accountId: id, providerId: "credential", password: passwordHash }).execute();
    return signIn(id, email);
  }

  let joinTick = 0;
  async function join(householdId: string, displayName: string, role: MemberRole, user?: User): Promise<string> {
    const id = createId();
    joinTick += 1;
    await integrationDb()
      .insertInto("core_member")
      .values({ id, householdId, userId: user?.id ?? null, displayName, role, joinedAt: new Date(Date.UTC(2030, 0, 1, 0, 0, joinTick)) })
      .execute();
    return id;
  }

  const H = (householdId: string, rest = "") => `/api/v1/households/${householdId}${rest}`;

  let ana: User;
  let dani: User;
  let carlos: User;
  let eva: User;
  let gus: User;

  interface Home {
    id: string;
    /** Ana (OWNER), Dani (ADMIN), Carlos (MEMBER) y Eva (LIMITED), en ese orden canónico. */
    m: { ana: string; dani: string; carlos: string; eva: string };
    vehicle: EntityRef;
    E(rest?: string): string;
  }

  async function setModule(homeId: string, moduleId: string, enabled: boolean): Promise<void> {
    const reply = await ana.send("PUT", H(homeId, `/modules/${moduleId}`), { enabled });
    expect(reply.status, reply.text).toBe(200);
  }

  async function newHome(name: string): Promise<Home> {
    const reply = await ana.send("POST", "/api/v1/households", { name, type: "HOME" });
    expect(reply.status, reply.text).toBe(201);
    const id = String(reply.json?.["id"]);
    const owner = (await integrationDb().selectFrom("core_member").select("id").where("householdId", "=", id).executeTakeFirstOrThrow()).id;
    const m = { ana: owner, dani: await join(id, "Dani", "ADMIN", dani), carlos: await join(id, "Carlos", "MEMBER", carlos), eva: await join(id, "Eva", "LIMITED", eva) };
    await setModule(id, "expenses", true);
    await setModule(id, "vehicles", true);
    const vehicleId = createId();
    await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicleId, householdId: id, type: "CAR", name: "León", createdByMemberId: owner }).execute();
    return { id, m, vehicle: { moduleId: "vehicles", entityType: "vehicle", entityId: vehicleId }, E: (rest = "") => H(id, `/expenses${rest}`) };
  }

  async function setStatus(home: Home, status: "ACTIVE" | "SETTLING" | "ARCHIVED"): Promise<void> {
    const reply = await ana.send("POST", H(home.id, "/status"), { status });
    expect(reply.status, reply.text).toBe(200);
  }

  const today = () => todayIn(TZ, new Date());

  /** El contexto que tendría el servicio de un módulo de origen al atender a `user`, recién cargado. */
  async function ctxOf(home: Home, user: User = ana): Promise<HouseholdContext> {
    return (await loadHouseholdContext({ kind: "user", userId: user.id, deviceId: null }, home.id, { descriptors: testRegistry.descriptors, disabledModules: [] })).ctx;
  }

  const newSource = (home: Home, title?: string) => registerCostSource(home.id, createId(), title);
  async function record(home: Home, source: EntityRef, over: Partial<RecordCostInput> = {}, user: User = ana) {
    return recordCost(await ctxOf(home, user), { source, subject: home.vehicle, amountCents: 6000, date: today(), description: "Repostaje", ...over }, t);
  }
  const change = async (home: Home, source: EntityRef, patch: CostPatch, user: User = ana) => updateCost(await ctxOf(home, user), source, patch, t);

  const costRow = (home: Home, source: EntityRef) =>
    integrationDb().selectFrom("core_cost").selectAll().where("householdId", "=", home.id).where("sourceId", "=", source.entityId).executeTakeFirst();
  const expensesFrom = (home: Home, source: EntityRef) =>
    integrationDb().selectFrom("expenses_expense").selectAll().where("householdId", "=", home.id).where("originId", "=", source.entityId).execute();
  async function expenseOf(home: Home, source: EntityRef) {
    const rows = await expensesFrom(home, source);
    expect(rows).toHaveLength(1);
    return rows[0] as (typeof rows)[number];
  }
  const allExpenses = (home: Home) => integrationDb().selectFrom("expenses_expense").selectAll().where("householdId", "=", home.id).execute();
  const detail = async (home: Home, id: string, user: User = ana) => {
    const reply = await user.get(home.E(`/expenses/${id}`));
    expect(reply.status, reply.text).toBe(200);
    return reply.json as Record<string, unknown>;
  };
  const splitsOf = (expense: Record<string, unknown>) => Object.fromEntries((expense["splits"] as Array<{ memberId: string; amountCents: number }>).map((split) => [split.memberId, split.amountCents]));
  const patchExpense = (home: Home, id: string, body: Record<string, unknown>, user: User = ana) => user.send("PATCH", home.E(`/expenses/${id}`), body);

  const costEvents = async (home: Home) =>
    (await integrationDb().selectFrom("core_event_outbox").select(["event", "payload"]).where("householdId", "=", home.id).where("consumer", "=", "vehicles").where("event", "like", "core.cost.%").orderBy("createdAt").execute()).map((row) => ({
      event: row.event,
      payload: row.payload as Record<string, unknown>,
    }));
  const activityOf = async (home: Home, expenseId: string) =>
    (await integrationDb().selectFrom("core_activity").select("event").where("householdId", "=", home.id).where("refId", "=", expenseId).orderBy("createdAt").execute()).map((row) => row.event);

  async function balances(home: Home): Promise<Record<string, number>> {
    const reply = await ana.get(home.E("/balances"));
    expect(reply.status, reply.text).toBe(200);
    const members = reply.json?.["members"] as Array<{ memberId: string; balanceCents: number }>;
    return Object.fromEntries(members.filter((row) => row.balanceCents !== 0).map((row) => [row.memberId, row.balanceCents]));
  }

  /** Un pago ya confirmado: lo declara quien lo cobra. */
  async function settled(home: Home): Promise<void> {
    const reply = await ana.send("POST", home.E("/settlements"), { fromMemberId: home.m.carlos, toMemberId: home.m.ana, amountCents: 100 });
    expect(reply.status, reply.text).toBe(201);
    expect(reply.json?.["status"]).toBe("CONFIRMED");
  }

  /** El libro corresponde a partes y liquidaciones, y todo coste enlazado dice lo mismo que su gasto. */
  async function assertCoherent(home: Home): Promise<void> {
    expect(await verifyHouseholdLedger(integrationDb(), home.id)).toEqual([]);
    const expenses = new Map((await allExpenses(home)).map((row) => [row.id, row]));
    const costs = await integrationDb().selectFrom("core_cost").selectAll().where("householdId", "=", home.id).execute();
    const linked = costs.filter((cost) => cost.status === "LINKED");
    for (const cost of linked) {
      const expense = expenses.get(cost.providerRefId ?? "");
      expect(expense, "el gasto de un coste enlazado existe").toBeDefined();
      expect({ amountCents: cost.amountCents, date: cost.date }).toEqual({ amountCents: expense?.amountCents, date: expense?.date });
      expect(expense?.originId).toBe(cost.sourceId);
    }
  }

  async function upload(home: Home, data: Buffer, name: string, type: string): Promise<string> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(data)], name, { type }));
    const reply = await call("POST", H(home.id, "/attachments"), { cookie: ana.cookie, form });
    expect(reply.status, reply.text).toBe(201);
    return String(reply.json?.["id"]);
  }

  const categoryKey = async (id: string) => (await integrationDb().selectFrom("expenses_category").select("key").where("id", "=", id).executeTakeFirstOrThrow()).key;

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_costs");
    deps = await bootstrap(
      testRegistry,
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
    t = (await createTranslatorFactory(moduleMessages))("es");
    photo = await sharp({ create: { width: 320, height: 450, channels: 3, background: { r: 250, g: 250, b: 245 } } })
      .jpeg()
      .toBuffer();
    await seedExpenses({ db: integrationDb() });
    const setup = await call("POST", "/api/v1/setup", {
      body: { name: "Ana", email: "ana@fogarr.test", password: PASSWORD, household: { name: "Casa", timezone: TZ, currency: "EUR", locale: "es" } },
    });
    expect(setup.status, setup.text).toBe(201);
    ana = await signIn(String(setup.json?.["userId"]), "ana@fogarr.test");
    passwordHash = (await integrationDb().selectFrom("core_account").select("password").executeTakeFirstOrThrow()).password ?? "";
    [dani, carlos, eva, gus] = (await Promise.all(["Dani", "Carlos", "Eva", "Gus"].map(createUser))) as [User, User, User, User];
  });

  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------ El proveedor, directamente

  describe("puerto CostProvider", () => {
    const costOf = (home: Home, source: EntityRef, over: Partial<CostRecord> = {}): CostRecord => ({
      id: createId(),
      source,
      subject: home.vehicle,
      amountCents: 6000,
      currency: "EUR",
      date: today(),
      description: "Repostaje",
      categoryHint: null,
      paidByMemberId: null,
      ...over,
    });

    it("RF-GAS-57: create da de alta un gasto normal con su origen, su asiento y su evento; repetirlo devuelve el mismo sin tocarlo", async () => {
      const home = await newHome("Puerto alta");
      const source = newSource(home);
      const first = await costProvider.create(await ctxOf(home, carlos), costOf(home, source), []);
      expect(first.existed).toBe(false);
      const row = await expenseOf(home, source);
      expect(row).toMatchObject({ id: first.providerRefId, amountCents: 6000, paidByMemberId: home.m.carlos, createdByMemberId: home.m.carlos, splitStrategy: "EQUAL", originModule: "vehicles", originType: "refuel", clientInputHash: null });
      expect(await activityOf(home, row.id)).toEqual(["expenses.expense.created"]);

      const again = await costProvider.create(await ctxOf(home, dani), costOf(home, source, { amountCents: 9999, description: "Otro" }), []);
      expect(again).toEqual({ providerRefId: first.providerRefId, existed: true });
      expect(await expenseOf(home, source)).toEqual(row);
      await assertCoherent(home);
    });

    it("RF-GAS-57, RF-NUC-129: create rechaza antes de escribir, también si el gasto ya existe: hogar saldando o archivado y miembro sin permiso", async () => {
      const home = await newHome("Puerto rechazo");
      const source = newSource(home);
      await costProvider.create(await ctxOf(home), costOf(home, source), []);
      const before = await allExpenses(home);
      const denied = { ...(await ctxOf(home)), denial: () => "role" as const, can: () => false };
      for (const target of [source, newSource(home)]) {
        await expect(costProvider.create(denied as HouseholdContext, costOf(home, target), [])).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
      for (const status of ["SETTLING", "ARCHIVED"] as const) {
        await setStatus(home, status);
        for (const target of [source, newSource(home)]) {
          await expect(costProvider.create(await ctxOf(home), costOf(home, target), [])).rejects.toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE" });
        }
      }
      expect(await allExpenses(home)).toEqual(before);
    });

    it("RF-GAS-57: describe resuelve varios gastos de una vez, con rutas según el permiso, «liquidado» y resumen traducido; quien no puede ver gastos no recibe nada", async () => {
      const home = await newHome("Puerto describe");
      const [a, b] = [newSource(home), newSource(home)];
      const one = await costProvider.create(await ctxOf(home, ana), costOf(home, a), []);
      const two = await costProvider.create(await ctxOf(home, eva), costOf(home, b), []);
      const ids = [one.providerRefId, two.providerRefId, createId()];
      const seen = await costProvider.describe(await ctxOf(home, eva), ids, t);
      expect(seen).toHaveLength(2);
      expect(seen).toEqual(
        expect.arrayContaining([
          { providerRefId: one.providerRefId, href: `/expenses/${one.providerRefId}`, editHref: null, settled: false, splitSummary: "A partes iguales entre 4", documentCount: 0 },
          { providerRefId: two.providerRefId, href: `/expenses/${two.providerRefId}`, editHref: `/expenses/${two.providerRefId}/edit`, settled: false, splitSummary: "A partes iguales entre 4", documentCount: 0 },
        ]),
      );
      await settled(home);
      const later = await costProvider.create(await ctxOf(home), costOf(home, newSource(home)), []);
      const after = new Map((await costProvider.describe(await ctxOf(home), [...ids, later.providerRefId], t)).map((item) => [item.providerRefId, item]));
      expect(after.get(one.providerRefId)).toMatchObject({ settled: true, editHref: `/expenses/${one.providerRefId}/edit` });
      expect(after.get(later.providerRefId)).toMatchObject({ settled: false });

      await setStatus(home, "SETTLING");
      expect((await costProvider.describe(await ctxOf(home), ids, t)).map((item) => item.editHref)).toEqual([null, null]);
      const blind = { ...(await ctxOf(home)), can: () => false };
      expect(await costProvider.describe(blind as HouseholdContext, ids, t)).toEqual([]);
      const other = await newHome("Otro describe");
      expect(await costProvider.describe(await ctxOf(other), ids, t)).toEqual([]);
    });

    it("RF-GAS-57: update sin campos no hace nada; remove de un gasto que ya no existe, tampoco", async () => {
      const home = await newHome("Puerto vacío");
      const source = newSource(home);
      const { providerRefId } = await costProvider.create(await ctxOf(home), costOf(home, source), []);
      const before = await expenseOf(home, source);
      await costProvider.update(await ctxOf(home), providerRefId, {});
      await costProvider.update(await ctxOf(home), createId(), {});
      expect(await expenseOf(home, source)).toEqual(before);
      expect(await costProvider.remove(await ctxOf(home), createId())).toEqual({ deleted: false });
    });
  });

  // ------------------------------------------------------------------ Alta

  describe("alta desde otro módulo", () => {
    it("RF-GAS-57 CA1, RF-GAS-06: registrar un coste crea un gasto con procedencia visible en detalle y listado y enlace «Ajustar reparto»; volver a registrarlo no lo duplica", async () => {
      const home = await newHome("Alta");
      const source = newSource(home, "Repostaje del martes");
      const cost = await record(home, source, { paidByMemberId: home.m.carlos });
      const row = await expenseOf(home, source);
      expect(cost).toMatchObject({ status: "LINKED", amountCents: 6000, link: { href: `/h/${home.id}/expenses/${row.id}`, editHref: `/h/${home.id}/expenses/${row.id}/edit`, settled: false, splitSummary: "A partes iguales entre 4" } });
      expect(cost.warning).toBeUndefined();

      const origin = { moduleId: "vehicles", entityType: "refuel", entityId: source.entityId, title: "Repostaje del martes", icon: expect.any(String), href: expect.stringContaining(`/h/${home.id}/`) };
      const seen = await detail(home, row.id);
      expect(seen).toMatchObject({ description: "Repostaje", paidByMemberId: home.m.carlos, createdByMemberId: home.m.ana, origin });
      expect(splitsOf(seen)).toEqual({ [home.m.ana]: 1500, [home.m.dani]: 1500, [home.m.carlos]: 1500, [home.m.eva]: 1500 });
      const list = await ana.get(home.E("/expenses"));
      expect((list.json as { items: Array<Record<string, unknown>> }).items.map((item) => item["origin"])).toEqual([origin]);

      await record(home, source, { paidByMemberId: home.m.carlos });
      expect(await allExpenses(home)).toHaveLength(1);
      expect(await activityOf(home, row.id)).toEqual(["expenses.expense.created"]);
      await assertCoherent(home);
    });

    it("RF-GAS-57: la procedencia que no se puede resolver (entidad borrada, módulo desactivado) queda en la referencia, sin título ni ruta", async () => {
      const home = await newHome("Sin resolver");
      const unknown: EntityRef = newSource(home);
      await record(home, unknown);
      const id = (await expenseOf(home, unknown)).id;
      await integrationDb().updateTable("expenses_expense").set({ originId: "borrada" }).where("id", "=", id).execute();
      expect((await detail(home, id))["origin"]).toEqual({ moduleId: "vehicles", entityType: "refuel", entityId: "borrada" });
      await integrationDb().updateTable("expenses_expense").set({ originId: unknown.entityId }).where("id", "=", id).execute();
      expect((await detail(home, id))["origin"]).toHaveProperty("title");
      await setModule(home.id, "vehicles", false);
      expect((await detail(home, id))["origin"]).toEqual({ moduleId: "vehicles", entityType: "refuel", entityId: unknown.entityId });
    });

    it("RF-GAS-57: la categoría sale del ajuste del hogar para esa sugerencia, de la categoría con esa clave o es `other`", async () => {
      const home = await newHome("Categorías");
      const keyFor = async (hint?: string) => {
        const source = newSource(home);
        await record(home, source, hint === undefined ? {} : { categoryHint: hint });
        return categoryKey((await expenseOf(home, source)).categoryId);
      };
      expect(await keyFor("vehicle")).toBe("vehicle");
      expect(await keyFor("no-existe")).toBe("other");
      expect(await keyFor("constructor")).toBe("other");
      expect(await keyFor()).toBe("other");

      const own = await ana.send("POST", home.E("/categories"), { name: "Coche", emoji: "🎁", icon: "Gift", hex: "#f87171" });
      expect(own.status, own.text).toBe(201);
      const map = (costCategoryMap: Record<string, string>) =>
        integrationDb().updateTable("core_household_module").set({ settings: JSON.stringify({ costCategoryMap }) }).where("householdId", "=", home.id).where("moduleId", "=", "expenses").execute();
      await map({ vehicle: String(own.json?.["id"]) });
      expect(await keyFor("vehicle")).toBe(String(own.json?.["key"]));
      // Un ajuste que apunta a una categoría que ya no existe no rompe el alta.
      await map({ vehicle: createId() });
      expect(await keyFor("vehicle")).toBe("vehicle");
      await assertCoherent(home);
    });

    it("RF-GAS-57 (adjuntos), RF-NUC-71: al gasto solo pasan la factura o el ticket que declara el módulo; quien solo tiene acceso a Gastos no ve ni descarga los demás documentos del origen", async () => {
      const home = await newHome("Adjuntos");
      const [pdfReceipt, image, privateDoc, privatePhoto] = [
        await upload(home, pdf, "ticket.pdf", "application/pdf"),
        await upload(home, photo, "ticket.jpg", "image/jpeg"),
        await upload(home, pdf, "informe.pdf", "application/pdf"),
        await upload(home, photo, "averia.jpg", "image/jpeg"),
      ];
      const ctx = await ctxOf(home);
      const attach = async (source: EntityRef) => {
        await link(ctx, privateDoc, source, "document");
        await link(ctx, privatePhoto, source, "photo");
        await link(ctx, pdfReceipt, source, "receipt");
        await link(ctx, image, source, "receipt");
      };
      const linksOf = async (expenseId: string) =>
        (await integrationDb().selectFrom("core_attachment_link").select("attachmentId").where("refModule", "=", "expenses").where("refId", "=", expenseId).execute()).map((row) => row.attachmentId).sort();
      const receipts = [pdfReceipt, image].sort();

      // En el alta enlazada, al pedirlo después y con «Pasar a Gastos».
      const [created, asked, moved] = [newSource(home), newSource(home), newSource(home)];
      for (const source of [created, asked, moved]) await attach(source);
      await record(home, created);
      await record(home, asked, { createExpense: false });
      await change(home, asked, { createExpense: true });
      const pending = await record(home, moved, { createExpense: false });
      expect((await linkCosts(ctx, { costIds: [pending.id] })).linked).toEqual([pending.id]);
      for (const source of [created, asked, moved]) {
        const expense = await expenseOf(home, source);
        expect(await linksOf(expense.id)).toEqual(receipts);
        // El ticket del gasto es la primera imagen; un PDF solo se enlaza.
        expect(expense.receiptAttachmentId).toBe(image);
      }
      // `serviceRecord` declara la factura, no el ticket: aquí no pasa ninguno.
      const service = registerCostSource(home.id, createId(), "Revisión", "serviceRecord");
      await attach(service);
      await record(home, service);
      expect(await linksOf((await expenseOf(home, service)).id)).toEqual([]);

      // Carlos, sin acceso a Vehículos, abre el ticket desde Gastos, pero no lo demás.
      await integrationDb().insertInto("core_member_module_access").values({ householdId: home.id, memberId: home.m.carlos, moduleId: "vehicles", access: "NONE" }).execute();
      const statusOf = async (user: User, id: string, rest = "") => (await user.get(H(home.id, `/attachments/${id}${rest}`))).status;
      for (const id of receipts) expect(await statusOf(carlos, id, "/content")).toBe(200);
      for (const id of [privateDoc, privatePhoto]) {
        expect(await statusOf(ana, id, "/content")).toBe(200);
        expect(await statusOf(carlos, id, "/content")).toBe(404);
        expect(await statusOf(carlos, id, "/content?variant=thumb")).toBe(404);
      }
      const listed = await carlos.get(H(home.id, `/attachments?refModule=expenses&refType=expense&refId=${(await expenseOf(home, created)).id}`));
      expect(listed.status, listed.text).toBe(200);
      expect(((listed.json?.["items"] ?? []) as Array<{ id: string }>).map((item) => item.id).sort()).toEqual(receipts);

      // Borrar un gasto solo suelta SUS enlaces.
      const gone = await expenseOf(home, created);
      expect((await ana.send("DELETE", home.E(`/expenses/${gone.id}`))).status).toBe(200);
      expect(await linksOf(gone.id)).toEqual([]);
      expect(await linksOf((await expenseOf(home, asked)).id)).toEqual(receipts);
      await assertCoherent(home);
    });

    it("RF-GAS-57: LIMITED registra costes que crean gasto; GUEST no ve la entidad de origen, así que no registra ni coste ni gasto", async () => {
      const home = await newHome("Roles");
      const limited = newSource(home);
      expect(await record(home, limited, {}, eva)).toMatchObject({ status: "LINKED" });
      expect(await expenseOf(home, limited)).toMatchObject({ createdByMemberId: home.m.eva, paidByMemberId: home.m.eva });
      await join(home.id, "Gus", "GUEST", gus);
      const guest = newSource(home);
      await expect(record(home, guest, {}, gus)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(await expensesFrom(home, guest)).toEqual([]);
      expect(await costRow(home, guest)).toBeUndefined();
      await assertCoherent(home);
    });

    it("RF-GAS-07: el filtro por módulo de origen y su resumen cuentan solo los gastos que vienen de él", async () => {
      const home = await newHome("Filtro");
      await record(home, newSource(home), { amountCents: 1000 });
      await record(home, newSource(home), { amountCents: 2500 });
      expect((await ana.send("POST", home.E("/expenses"), { description: "Normal", amountCents: 700 })).status).toBe(201);
      const filtered = await ana.get(home.E("/expenses?originModule=vehicles&limit=1"));
      expect(filtered.json).toMatchObject({ summary: { count: 2, totalCents: 3500 } });
      expect(filtered.json?.["items"]).toHaveLength(1);
      expect((await ana.get(home.E("/expenses?originModule=pets"))).json).toMatchObject({ items: [], summary: { count: 0, totalCents: 0 } });
      const all = (await ana.get(home.E("/expenses"))).json?.["items"] as Array<Record<string, unknown>>;
      expect(all.filter((item) => item["origin"] === null)).toHaveLength(1);
    });

    it("RF-GAS-57, RF-GAS-51: hacer recurrente un gasto con origen no copia el origen a sus ocurrencias", async () => {
      const home = await newHome("Recurrente");
      const source = newSource(home);
      await record(home, source, { date: addToPlainDate(today(), { days: -14 }) });
      const id = (await expenseOf(home, source)).id;
      const edited = await patchExpense(home, id, { recurrence: { unit: "WEEK", every: 1 } });
      expect(edited.status, edited.text).toBe(200);
      const job = deps.jobs.jobs.find((candidate) => candidate.name === "expenses.recurring.materialize");
      if (!job) throw new Error("falta el trabajo de recurrentes");
      await (await job.handler())({}, { id: createId(), attempt: 1, signal: new AbortController().signal, now: new Date() });
      const rows = await allExpenses(home);
      expect(rows.length).toBeGreaterThan(1);
      expect(rows.filter((row) => row.originId !== null).map((row) => row.id)).toEqual([id]);
      await assertCoherent(home);
    });
  });

  // ------------------------------------------------------------------ Sincronización

  describe("sincronización en los dos sentidos", () => {
    it("RF-GAS-57 CA2, RF-NUC-128: editar importe, fecha y pagador del gasto actualiza el coste con un solo evento y una sola actividad; cambiar lo demás no lo toca", async () => {
      const home = await newHome("Gasto a coste");
      const source = newSource(home);
      await record(home, source);
      const id = (await expenseOf(home, source)).id;
      const date = addToPlainDate(today(), { days: -3 });
      const reply = await patchExpense(home, id, { amountCents: 7200, date, paidByMemberId: home.m.dani });
      expect(reply.status, reply.text).toBe(200);
      expect(await costRow(home, source)).toMatchObject({ status: "LINKED", providerRefId: id, amountCents: 7200, date, paidByMemberId: home.m.dani });
      const updates = (await costEvents(home)).filter((item) => item.event === "core.cost.updated");
      expect(updates).toHaveLength(1);
      expect(updates[0]?.payload).toMatchObject({ amountCents: 7200, origin: "PROVIDER" });
      expect(await activityOf(home, id)).toEqual(["expenses.expense.created", "expenses.expense.updated"]);

      const before = await costRow(home, source);
      expect((await patchExpense(home, id, { notes: "Con tarjeta", description: "Gasolina" })).status).toBe(200);
      expect(await costRow(home, source)).toEqual(before);
      expect((await costEvents(home)).filter((item) => item.event === "core.cost.updated")).toHaveLength(1);
      await assertCoherent(home);
    });

    it("RF-GAS-57 CA2, RF-GAS-05 CA4, RF-NUC-128: borrar el gasto deja el coste DETACHED con su último importe", async () => {
      const home = await newHome("Borrar gasto");
      const source = newSource(home);
      await record(home, source);
      const id = (await expenseOf(home, source)).id;
      await patchExpense(home, id, { amountCents: 6500 });
      expect((await ana.send("DELETE", home.E(`/expenses/${id}`))).status).toBe(200);
      expect(await costRow(home, source)).toMatchObject({ status: "DETACHED", amountCents: 6500, providerModule: null, providerRefId: null });
      expect((await costEvents(home)).filter((item) => item.event === "core.cost.detached")).toHaveLength(1);
      expect(await balances(home)).toEqual({});
      // Guardar otra vez la entidad no rehace un gasto que alguien borró (decisión 4).
      await change(home, source, { amountCents: 6600 });
      expect(await allExpenses(home)).toEqual([]);
      await assertCoherent(home);
    });

    it("RF-GAS-57, RF-GAS-17: cambiar el importe del coste conserva el reparto por importes o porcentajes y la descripción retocada en Gastos, sin bucles", async () => {
      const home = await newHome("Coste a gasto");
      const custom = newSource(home);
      const percent = newSource(home);
      await record(home, custom);
      await record(home, percent);
      const [customId, percentId] = [(await expenseOf(home, custom)).id, (await expenseOf(home, percent)).id];
      const customSplit = { strategy: "CUSTOM", participants: [{ memberId: home.m.ana, value: 2000 }, { memberId: home.m.carlos, value: 4000 }] };
      const percentSplit = { strategy: "PERCENT", participants: [{ memberId: home.m.ana, value: 2500 }, { memberId: home.m.dani, value: 7500 }] };
      for (const [id, split] of [[customId, customSplit], [percentId, percentSplit]] as const) {
        const reply = await patchExpense(home, id, { split, description: "Gasolina del viaje" });
        expect(reply.status, reply.text).toBe(200);
      }
      const eventsBefore = (await costEvents(home)).filter((item) => item.event === "core.cost.updated").length;

      await change(home, custom, { amountCents: 9000 });
      await change(home, percent, { amountCents: 10_000 });
      const [first, second] = [await detail(home, customId), await detail(home, percentId)];
      expect(first).toMatchObject({ amountCents: 9000, splitStrategy: "CUSTOM", description: "Gasolina del viaje" });
      expect(splitsOf(first)).toEqual({ [home.m.ana]: 3000, [home.m.carlos]: 6000 });
      expect(second).toMatchObject({ amountCents: 10_000, splitStrategy: "PERCENT", description: "Gasolina del viaje" });
      expect(splitsOf(second)).toEqual({ [home.m.ana]: 2500, [home.m.dani]: 7500 });

      const updates = (await costEvents(home)).filter((item) => item.event === "core.cost.updated");
      expect(updates).toHaveLength(eventsBefore + 2);
      expect(updates.slice(-2).map((item) => item.payload["origin"])).toEqual(["MODULE", "MODULE"]);
      expect(await activityOf(home, customId)).toEqual(["expenses.expense.created", "expenses.expense.updated", "expenses.expense.updated"]);
      await assertCoherent(home);
    });

    it("RF-GAS-57, RF-GAS-34: cambiar el importe de un coste cuyo gasto ya está liquidado corrige los saldos", async () => {
      const home = await newHome("Liquidado cambia");
      const source = newSource(home);
      await record(home, source, { amountCents: 4000 });
      await settled(home);
      expect(await balances(home)).toEqual({ [home.m.ana]: 2900, [home.m.dani]: -1000, [home.m.carlos]: -900, [home.m.eva]: -1000 });
      expect(await change(home, source, { amountCents: 8000 })).toMatchObject({ status: "LINKED", link: { settled: true } });
      expect(await balances(home)).toEqual({ [home.m.ana]: 5900, [home.m.dani]: -2000, [home.m.carlos]: -1900, [home.m.eva]: -2000 });
      await assertCoherent(home);
    });
  });

  // ------------------------------------------------------------------ Borrar el origen

  describe("borrar la entidad de origen", () => {
    it("RF-GAS-57, RF-NUC-128: sin liquidar, el gasto se borra; liquidado o con «conservar», se queda sin procedencia y con su asiento intacto", async () => {
      const home = await newHome("Borrar origen");
      const [gone, keep, done] = [newSource(home), newSource(home), newSource(home)];
      for (const source of [gone, keep, done]) await record(home, source);
      const [keepId, doneId] = [(await expenseOf(home, keep)).id, (await expenseOf(home, done)).id];
      expect(await removeCost(await ctxOf(home), gone)).toEqual({ expense: "deleted" });
      expect(await expensesFrom(home, gone)).toEqual([]);
      expect(await removeCost(await ctxOf(home), keep, { deleteExpense: false })).toEqual({ expense: "kept" });
      await settled(home);
      const before = await balances(home);
      expect(await removeCost(await ctxOf(home), done)).toEqual({ expense: "kept" });
      expect(await balances(home)).toEqual(before);
      for (const id of [keepId, doneId]) expect(await detail(home, id)).toMatchObject({ origin: null, amountCents: 6000 });
      for (const source of [gone, keep, done]) expect(await costRow(home, source)).toBeUndefined();
      expect((await costEvents(home)).filter((item) => item.event === "core.cost.detached")).toEqual([]);
      expect((await costEvents(home)).filter((item) => item.event === "core.cost.removed")).toHaveLength(3);
      // Ya es un gasto cualquiera: se puede editar y borrar sin que el núcleo se entere.
      expect((await patchExpense(home, keepId, { amountCents: 100 })).status).toBe(200);
      expect((await ana.send("DELETE", home.E(`/expenses/${keepId}`))).status).toBe(200);
      await assertCoherent(home);
    });

    it("RF-GAS-57: sin permiso para borrar ese gasto, o con el hogar saldando cuentas, se conserva sin procedencia y el origen se borra igual", async () => {
      const home = await newHome("Borrar sin permiso");
      const [others, settling] = [newSource(home), newSource(home)];
      await record(home, others);
      await record(home, settling);
      const [othersId, settlingId] = [(await expenseOf(home, others)).id, (await expenseOf(home, settling)).id];
      expect(await removeCost(await ctxOf(home, eva), others)).toEqual({ expense: "kept" });
      await setStatus(home, "SETTLING");
      expect(await removeCost(await ctxOf(home), settling)).toEqual({ expense: "kept" });
      for (const id of [othersId, settlingId]) expect((await detail(home, id))["origin"]).toBeNull();
      expect(await costRow(home, others)).toBeUndefined();
      expect(await costRow(home, settling)).toBeUndefined();
      await assertCoherent(home);
    });
  });

  it("RF-GAS-57, RF-NUC-128: borrar el origen con Gastos desactivado, siga el coste enlazado o no, no deja un gasto apuntando a una entidad borrada", async () => {
    const home = await newHome("Origen borrado");
    const [unlinked, disabled] = [newSource(home), newSource(home)];
    await record(home, unlinked);
    await record(home, disabled);
    const ids = [(await expenseOf(home, unlinked)).id, (await expenseOf(home, disabled)).id];
    await setModule(home.id, "expenses", false);
    expect(await change(home, unlinked, { amountCents: 8800 })).toMatchObject({ status: "UNLINKED" });
    expect(await removeCost(await ctxOf(home), unlinked)).toEqual({ expense: "kept" });
    expect(await removeCost(await ctxOf(home), disabled)).toEqual({ expense: "kept" });
    await setModule(home.id, "expenses", true);
    for (const id of ids) expect(await detail(home, id)).toMatchObject({ origin: null, amountCents: 6000 });
    await assertCoherent(home);
  });

  // ------------------------------------------------------------------ Estados del hogar y del módulo

  describe("hogar saldando, Gastos desactivado y aislamiento", () => {
    it("RF-NUC-128, RF-NUC-129: en SETTLING no se puede cambiar un coste con gasto y no se guarda nada; uno nuevo se guarda sin enlazar y, al volver a ACTIVE, se pasa a Gastos", async () => {
      const home = await newHome("Saldando");
      const [known, fresh] = [newSource(home), newSource(home)];
      await record(home, known);
      const id = (await expenseOf(home, known)).id;
      await setStatus(home, "SETTLING");
      await expect(change(home, known, { amountCents: 8800 })).rejects.toMatchObject({ code: "COST_LOCKED_SETTLING" });
      await expect(record(home, known, { amountCents: 8800 })).rejects.toMatchObject({ code: "COST_LOCKED_SETTLING" });
      expect(await change(home, known, { description: "Con nota", amountCents: 6000 })).toMatchObject({ status: "LINKED", description: "Con nota" });
      expect(await record(home, fresh, { amountCents: 500 })).toMatchObject({ status: "UNLINKED", warning: { code: "COST_NOT_LINKED", reason: "POLICY" } });
      expect((await allExpenses(home)).map((row) => [row.id, row.amountCents, row.description])).toEqual([[id, 6000, "Repostaje"]]);
      await setStatus(home, "ARCHIVED");
      await expect(change(home, known, { amountCents: 8800 })).rejects.toMatchObject({ code: "COST_LOCKED_ARCHIVED" });
      expect(await costRow(home, known)).toMatchObject({ status: "LINKED", amountCents: 6000, providerRefId: id });

      await setStatus(home, "ACTIVE");
      const linked = await linkCosts(await ctxOf(home), { subject: home.vehicle });
      expect(linked).toMatchObject({ linked: [(await costRow(home, fresh))?.id], failed: [] });
      await change(home, known, { amountCents: 8800 });
      expect(await expenseOf(home, known)).toMatchObject({ id, amountCents: 8800 });
      expect(await allExpenses(home)).toHaveLength(2);
      await assertCoherent(home);
    });

    it("RF-NUC-128, RF-NUC-80: coste y recordatorio de la misma operación van juntos; si el gasto no admite el cambio, tampoco cambia el recordatorio", async () => {
      const home = await newHome("Coste y recordatorio");
      const source = newSource(home);
      const day = (days: number) => addToPlainDate(today(), { days });
      const save = async (amountCents: number, dueDate: string) => {
        const ctx = await ctxOf(home);
        await ctx.db.transaction(async (tx) => {
          await upsert(ctx, { ref: home.vehicle, kind: "vehicles.service", dedupeKey: `vehicles:service:${home.vehicle.entityId}`, title: "Revisión", dueDate }, { tx });
          await recordCost({ ...ctx, db: tx }, { source, subject: home.vehicle, amountCents, date: today(), description: "Revisión" }, t);
        });
      };
      const state = async () => ({
        due: (await listFor(await ctxOf(home), home.vehicle)).map((reminder) => reminder.dueDate),
        amount: (await expenseOf(home, source)).amountCents,
        cost: (await costRow(home, source))?.amountCents,
      });
      await save(6000, day(30));
      expect(await state()).toEqual({ due: [day(30)], amount: 6000, cost: 6000 });
      await setStatus(home, "SETTLING");
      await expect(save(7000, day(60))).rejects.toMatchObject({ code: "COST_LOCKED_SETTLING" });
      expect(await state()).toEqual({ due: [day(30)], amount: 6000, cost: 6000 });
      await setStatus(home, "ACTIVE");
      await save(7000, day(60));
      expect(await state()).toEqual({ due: [day(60)], amount: 7000, cost: 7000 });
      await assertCoherent(home);
    });

    it("RF-NUC-128 (permiso): quien no puede cambiar el gasto no puede cambiar su importe desde el origen; puede guardar lo demás", async () => {
      const home = await newHome("Gasto ajeno");
      const source = newSource(home);
      await record(home, source);
      await expect(change(home, source, { amountCents: 100 }, eva)).rejects.toMatchObject({ code: "COST_LOCKED_FORBIDDEN" });
      expect(await change(home, source, { description: "De Eva" }, eva)).toMatchObject({ status: "LINKED", description: "De Eva" });
      expect(await expenseOf(home, source)).toMatchObject({ amountCents: 6000, description: "Repostaje" });
      await assertCoherent(home);
    });

    it("RF-NUC-128, RF-NUC-126: si el coste se desenlazó con Gastos desactivado y después alguien corrige o borra su gasto en Gastos, manda Gastos: el coste toma su importe y vuelve a enlazarse, o queda DETACHED", async () => {
      const home = await newHome("Corregido después");
      const [edited, deleted] = [newSource(home), newSource(home)];
      for (const source of [edited, deleted]) await record(home, source);
      const [editedId, deletedId] = [(await expenseOf(home, edited)).id, (await expenseOf(home, deleted)).id];
      await setModule(home.id, "expenses", false);
      for (const source of [edited, deleted]) expect(await change(home, source, { amountCents: 8800 })).toMatchObject({ status: "UNLINKED" });
      await setModule(home.id, "expenses", true);

      expect((await patchExpense(home, editedId, { amountCents: 9000 })).status).toBe(200);
      expect(await costRow(home, edited)).toMatchObject({ status: "LINKED", providerRefId: editedId, amountCents: 9000 });
      expect((await ana.send("DELETE", home.E(`/expenses/${deletedId}`))).status).toBe(200);
      expect(await costRow(home, deleted)).toMatchObject({ status: "DETACHED", amountCents: 8800 });
      // «Pasar a Gastos» no pisa la corrección.
      await linkCosts(await ctxOf(home), { subject: home.vehicle });
      expect(await expenseOf(home, edited)).toMatchObject({ id: editedId, amountCents: 9000 });
      await assertCoherent(home);
    });

    it("RF-NUC-128, RF-GAS-17: si el reparto del gasto no se puede recalcular (su único beneficiario salió), el cambio se impide hasta ajustarlo en Gastos", async () => {
      const home = await newHome("Beneficiario fuera");
      const source = newSource(home);
      await record(home, source);
      const id = (await expenseOf(home, source)).id;
      const reply = await patchExpense(home, id, { split: { strategy: "EXCLUSIVE", participants: [{ memberId: home.m.carlos }] } });
      expect(reply.status, reply.text).toBe(200);
      await integrationDb().updateTable("core_member").set({ status: "LEFT" }).where("id", "=", home.m.carlos).execute();
      await expect(change(home, source, { amountCents: 7000 })).rejects.toMatchObject({ code: "COST_LOCKED_SPLIT" });
      expect(await expenseOf(home, source)).toMatchObject({ id, amountCents: 6000 });
      expect((await patchExpense(home, id, { split: { strategy: "EQUAL", participants: [{ memberId: home.m.ana }, { memberId: home.m.dani }] } })).status).toBe(200);
      expect(await change(home, source, { amountCents: 7000 })).toMatchObject({ status: "LINKED", amountCents: 7000 });
      await assertCoherent(home);
    });

    it("RF-GAS-57 CA3, RF-NUC-126: con Gastos desactivado los costes se guardan y se totalizan; reactivarlo no crea gastos y los enlazados se reencuentran", async () => {
      const home = await newHome("Sin Gastos");
      const [before, during] = [newSource(home), newSource(home)];
      await record(home, before, { amountCents: 1000 });
      const id = (await expenseOf(home, before)).id;
      await setModule(home.id, "expenses", false);
      const cost = await record(home, during, { amountCents: 2000 });
      expect(cost).toMatchObject({ status: "UNLINKED", link: null });
      expect(await change(home, before, { amountCents: 1500 })).toMatchObject({ status: "UNLINKED", warning: { reason: "INACTIVE" } });
      expect(await sumCostsBySubject(await ctxOf(home), home.vehicle)).toEqual({ totalCents: 3500, count: 2 });
      await setModule(home.id, "expenses", true);
      expect((await allExpenses(home)).map((row) => [row.id, row.amountCents])).toEqual([[id, 1000]]);
      await linkCosts(await ctxOf(home), { subject: home.vehicle });
      expect(await expenseOf(home, before)).toMatchObject({ id, amountCents: 1500 });
      expect(await expenseOf(home, during)).toMatchObject({ amountCents: 2000 });
      await assertCoherent(home);
    });

    it("RF-GAS-57: el mismo origen en dos hogares son dos gastos, y nada de uno alcanza al otro", async () => {
      const [one, two] = [await newHome("Uno"), await newHome("Dos")];
      const shared = createId();
      const [inOne, inTwo] = [registerCostSource(one.id, shared), registerCostSource(two.id, shared)];
      await record(one, inOne, { amountCents: 1000 });
      await record(two, inTwo, { amountCents: 2000 });
      const other = await expenseOf(two, inTwo);
      await change(one, inOne, { amountCents: 1100 });
      await expect(costProvider.update(await ctxOf(one), other.id, { amountCents: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await costProvider.remove(await ctxOf(one), other.id)).toEqual({ deleted: false });
      expect(await removeCost(await ctxOf(one), inOne)).toEqual({ expense: "deleted" });
      expect(await expenseOf(two, inTwo)).toEqual(other);
      expect(await costRow(two, inTwo)).toMatchObject({ status: "LINKED", amountCents: 2000 });
      await assertCoherent(one);
      await assertCoherent(two);
    });
  });

  // ------------------------------------------------------------------ Carreras

  describe("a la vez", () => {
    it("RF-NUC-128, RF-GAS-57: editar el gasto y cambiar el coste a la vez no se interbloquea, y los dos acaban con el mismo importe", async () => {
      const home = await newHome("Carrera edición");
      const source = newSource(home);
      await record(home, source);
      const id = (await expenseOf(home, source)).id;
      // Los dos lados parados en la clave del origen: la edición no tiene aún el gasto bloqueado.
      const held = await holdHouseholdKey(home.id, costLockKey(source));
      const racing = Promise.all([patchExpense(home, id, { amountCents: 7001 }), change(home, source, { amountCents: 7002 })]);
      await waitForLockWaiters(2).finally(() => held.release());
      const [reply, cost] = await racing;
      expect(reply.status, reply.text).toBe(200);
      expect(cost.status).toBe("LINKED");
      expect([7001, 7002]).toContain((await expenseOf(home, source)).amountCents);
      await assertCoherent(home);

      // Sin cruce fijado, muchas a la vez.
      const outcomes = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => (index % 2 === 0 ? patchExpense(home, id, { amountCents: 8000 + index }) : change(home, source, { amountCents: 8000 + index }))));
      expect(outcomes.map((outcome) => (outcome.status === "rejected" ? String(outcome.reason) : "ok"))).toEqual(Array.from({ length: 12 }, () => "ok"));
      for (const outcome of outcomes) if (outcome.status === "fulfilled" && "text" in outcome.value) expect(outcome.value.status).toBe(200);
      await assertCoherent(home);
    });

    it("RF-GAS-57, RF-NUC-127: altas simultáneas del mismo origen dan un solo gasto", async () => {
      const home = await newHome("Carrera alta");
      const source = newSource(home);
      const costs = await Promise.all([record(home, source), record(home, source, {}, carlos), record(home, source, {}, dani)]);
      expect(costs.map((cost) => cost.status)).toEqual(["LINKED", "LINKED", "LINKED"]);
      expect(await allExpenses(home)).toHaveLength(1);
      await assertCoherent(home);
    });

    it("RF-GAS-57 CA2: borrar el gasto mientras se cambia el coste: gana el borrado, en cualquier orden, sin gasto ni enlace a medias", async () => {
      const home = await newHome("Carrera borrado");
      for (let round = 0; round < 6; round += 1) {
        const source = newSource(home);
        await record(home, source);
        const id = (await expenseOf(home, source)).id;
        const [reply] = await Promise.all([ana.send("DELETE", home.E(`/expenses/${id}`)), change(home, source, { amountCents: 6100 + round })]);
        expect(reply.status, reply.text).toBe(200);
        expect(await expensesFrom(home, source)).toEqual([]);
        expect(await costRow(home, source)).toMatchObject({ status: "DETACHED", amountCents: 6100 + round });
      }
      await assertCoherent(home);
    });

    it("RF-GAS-57: editar el gasto mientras se borra el origen no se interbloquea ni deja un gasto apuntando a un origen borrado", async () => {
      const home = await newHome("Carrera origen");
      for (let round = 0; round < 6; round += 1) {
        const source = newSource(home);
        await record(home, source);
        const id = (await expenseOf(home, source)).id;
        const [reply, removed] = await Promise.all([patchExpense(home, id, { amountCents: 6200 }), removeCost(await ctxOf(home), source, { deleteExpense: round % 2 === 0 })]);
        expect([200, 404]).toContain(reply.status);
        expect(removed.expense).toBe(round % 2 === 0 ? "deleted" : "kept");
        expect(await expensesFrom(home, source)).toEqual([]);
        expect(await costRow(home, source)).toBeUndefined();
      }
      await assertCoherent(home);
    });

    it("RF-GAS-57, RF-GAS-01: una baja a la vez que se registra un coste pagado por quien sale: o entra el gasto antes o no entra a su nombre", async () => {
      const home = await newHome("Carrera baja");
      const source = newSource(home);
      // La baja tiene ya la fila del miembro; el alta espera y, al seguir, lo ve inactivo.
      const held = await holdInTransaction((trx) => trx.updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", home.m.carlos).execute());
      const registering = record(home, source, { paidByMemberId: home.m.carlos }).then((cost) => cost.status, (error: { code?: string }) => error.code);
      await waitForLockWaiters(1).finally(() => held.release());
      expect(await registering).not.toBe("LINKED");
      expect(await allExpenses(home)).toEqual([]);

      const other = newSource(home);
      const [left, status] = await Promise.all([
        ana.send("DELETE", H(home.id, `/members/${home.m.eva}`)),
        record(home, other, { paidByMemberId: home.m.eva }).then((cost) => cost.status, (error: { code?: string }) => error.code),
      ]);
      expect([200, 409], left.text).toContain(left.status);
      expect(await expensesFrom(home, other)).toHaveLength(status === "LINKED" ? 1 : 0);
      await assertCoherent(home);
    });
  });
});
