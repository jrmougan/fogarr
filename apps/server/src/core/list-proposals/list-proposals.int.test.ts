import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ListProposalDecidedData, SyncPage } from "@fogarr/core/contract";
import { ForbiddenError, NotFoundError, ValidationError, type EntityRef, type MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { loadEnv } from "@/core/config";
import { openExport, requestExport, runExports } from "@/core/export";
import { loadHouseholdContext } from "@/core/households";
import { defineRegistry, type HouseholdContext } from "@/core/kernel";
import { pullChanges } from "@/core/sync";
import { createTestHousehold, holdHouseholdKey, holdInTransaction, integrationDatabaseAvailable, integrationDb, useFreshDatabase, waitForLockWaiters, type FreshDatabase } from "@/core/testing/integration";
import { registerSupply, withListProposerTestEntity } from "@/core/testing/list-proposer";
import { readZip } from "@/core/testing/zip";
import { archiveList, createList } from "@/modules/lists/server/lists.service";
import { registry as installed } from "@/modules/registry";
import { createApp } from "../../app";
import { bootstrap, type Bootstrapped } from "../../bootstrap";
import { acceptProposal, dismissProposal, listProposals, propose, proposeFrom, withdraw, type ProposeInput } from ".";

// Propuestas a listas (RF-NUC-170 y RF-NUC-171; RF-LIS-36) contra PostgreSQL REAL, con el arranque
// de verdad y el destino de verdad (Listas). El origen es de mentira (`pets.supply`,
// `@/core/testing/list-proposer`): ningún módulo propone todavía. Toda escritura pasa por el
// guardián de la sincronización: si olvida su `recordChanges`, la prueba falla al confirmar.

const ORIGIN = "https://fogarr.test";
const SECRET = "int-0123456789abcdef0123456789abcdef0123456789";
const PASSWORD = "contraseña-larga-de-prueba";

describe.skipIf(!integrationDatabaseAvailable())("propuestas a listas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  const registry = defineRegistry(withListProposerTestEntity([...installed.manifests]));
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-proposals-"));

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_proposals");
    deps = await bootstrap(registry, loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET, FOGARR_WORKER: "off", FOGARR_TRUST_PROXY: "true", FOGARR_DATA_DIR: dataDir }));
  });
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // ------------------------------------------------------------------------- Andamiaje

  interface Person {
    userId: string;
    memberId: string;
    /** Contexto RECIÉN leído (estado del hogar, módulos, rol y accesos al día). */
    ctx(): Promise<HouseholdContext>;
  }
  interface Home extends Person {
    householdId: string;
    /** La lista de la compra del hogar (la ve todo el hogar). */
    shopping: string;
  }

  const contextOf = async (userId: string, householdId: string) =>
    (await loadHouseholdContext({ kind: "user", userId, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [] })).ctx;

  async function newHome(): Promise<Home> {
    const ids = await createTestHousehold({ modules: ["lists", "pets"] });
    const ctx = () => contextOf(ids.userId, ids.householdId);
    const shopping = await createList(await ctx(), { name: "Compra", type: "SHOPPING" });
    return { ...ids, ctx, shopping: shopping.id };
  }

  /** Otro miembro con cuenta; `access`, su acceso por módulo. */
  async function addPerson(home: Home, role: MemberRole, access: Record<string, "NONE" | "READ" | "WRITE"> = {}): Promise<Person> {
    const userId = createId();
    const memberId = createId();
    const db = integrationDb();
    await db.insertInto("core_user").values({ id: userId, name: "Nico", email: `${userId}@fogarr.test` }).execute();
    await db.insertInto("core_member").values({ id: memberId, householdId: home.householdId, userId, displayName: "Nico", role }).execute();
    for (const [moduleId, value] of Object.entries(access)) {
      await db.insertInto("core_member_module_access").values({ householdId: home.householdId, memberId, moduleId, access: value }).execute();
    }
    return { userId, memberId, ctx: () => contextOf(userId, home.householdId) };
  }

  const supplyIn = (home: Home) => registerSupply(home.householdId, createId());
  const input = (home: Home, overrides: Partial<ProposeInput> = {}): ProposeInput => {
    const source = overrides.source ?? supplyIn(home);
    return { source, text: "Pienso", quantity: "2", note: "El de siempre", dedupeKey: `pets.supply:${source.entityId}:low`, ...overrides };
  };
  /** Como un trabajo de hogar: sin miembro. */
  const fromJob = async (home: Home, data: ProposeInput) => {
    const ctx = await home.ctx();
    return proposeFrom({ householdId: home.householdId, db: ctx.db, now: ctx.now }, data);
  };
  async function pending(home: Home, data: ProposeInput = input(home)): Promise<string> {
    const result = await fromJob(home, data);
    if (!result.available) throw new Error("Listas no está activo");
    return result.proposalId;
  }

  const rowsOf = (home: Home) => integrationDb().selectFrom("core_list_proposal").selectAll().where("householdId", "=", home.householdId).orderBy("createdAt").execute();
  const rowOf = (id: string) => integrationDb().selectFrom("core_list_proposal").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const itemsOf = (home: Home) => integrationDb().selectFrom("lists_item").select(["id", "listId", "name", "quantity", "note", "createdByMemberId"]).where("householdId", "=", home.householdId).execute();
  const listRevision = async (listId: string) => (await integrationDb().selectFrom("lists_list").select("revision").where("id", "=", listId).executeTakeFirstOrThrow()).revision;
  const setLists = (home: Home, enabled: boolean) =>
    integrationDb().updateTable("core_household_module").set({ enabled }).where("householdId", "=", home.householdId).where("moduleId", "=", "lists").execute();
  const failure = (promise: Promise<unknown>) => promise.then(
    () => {
      throw new Error("debía fallar");
    },
    (error: unknown) => error as { code?: string; status?: number; data?: unknown },
  );

  // -------------------------------------------------------------------------- Proponer

  it("RF-NUC-170 (b), RF-LIS-36 (CA1): la propuesta de un trabajo queda pendiente, sin autor, y ninguna lista cambia", async () => {
    const home = await newHome();
    const before = await listRevision(home.shopping);
    const data = input(home, { text: "  Pienso   de Lúa ", quantity: "  ", note: "" });
    const id = await pending(home, data);
    expect(await rowOf(id)).toMatchObject({ status: "PENDING", text: "Pienso de Lúa", quantity: null, note: null, createdByMemberId: null, decidedAt: null, itemId: null, sourceModule: "pets", sourceType: "supply", sourceId: data.source.entityId });
    expect(await itemsOf(home)).toEqual([]);
    expect(await listRevision(home.shopping)).toBe(before);

    const page = await listProposals(await home.ctx(), {});
    expect(page).toMatchObject({ items: [{ id, source: data.source, text: "Pienso de Lúa", status: "PENDING", item: null, createdByMemberId: null }], nextCursor: null, canDecide: true, targets: [{ listId: home.shopping, name: "Compra", isDefault: true }] });
  });

  it("RF-NUC-170 (a): los datos se validan (422 con su campo) y no queda nada", async () => {
    const home = await newHome();
    const cases: Array<[string, Partial<ProposeInput>]> = [
      ["text", { text: "   " }],
      ["text", { text: "x".repeat(121) }],
      ["quantity", { quantity: "x".repeat(41) }],
      ["note", { note: "x".repeat(501) }],
      ["dedupeKey", { dedupeKey: "" }],
      ["dedupeKey", { dedupeKey: "x".repeat(201) }],
      ["source", { source: { moduleId: "core", entityType: "member", entityId: "x" } }],
      ["source", { source: { moduleId: "pets", entityType: "", entityId: "x" } }],
    ];
    for (const [field, overrides] of cases) {
      const error = await failure(propose(await home.ctx(), input(home, overrides)));
      expect(error, field).toBeInstanceOf(ValidationError);
      expect(error.data, field).toEqual({ field });
    }
    // 120 caracteres que no caben en 120 unidades UTF-16 valen: se cuentan como PostgreSQL.
    await pending(home, input(home, { text: "🥫".repeat(120) }));
    expect(await rowsOf(home)).toHaveLength(1);
  });

  it("RF-NUC-170 (d): con la misma `dedupeKey` pendiente no se crea otra, tampoco a la vez", async () => {
    const home = await newHome();
    const data = input(home);
    const first = await pending(home, data);
    expect(await pending(home, { ...data, text: "Otro texto" })).toBe(first);

    const other = input(home);
    const held = await holdHouseholdKey(home.householdId, `core.listProposal:pets:${other.dedupeKey}`);
    const both = [fromJob(home, other), propose(await home.ctx(), other)];
    await waitForLockWaiters(2);
    await held.release();
    const [a, b] = await Promise.all(both);
    expect(a).toMatchObject({ available: true });
    expect(a).toEqual(b);
    expect(await rowsOf(home)).toHaveLength(2);
  });

  it("RF-NUC-170 (e): dentro de la transacción del módulo; si se deshace, no hay propuesta", async () => {
    const home = await newHome();
    const ctx = await home.ctx();
    const error = await failure(
      ctx.db.transaction(async (tx) => {
        expect(await propose(ctx, input(home), { tx })).toMatchObject({ available: true });
        throw new Error("el módulo falla después");
      }),
    );
    expect(error).toBeInstanceOf(Error);
    expect(await rowsOf(home)).toEqual([]);
  });

  it("RF-NUC-170 (c), RF-LIS-36 (CA3): con `accept`, crea y acepta en la misma transacción; el elemento es de quien confirma", async () => {
    const home = await newHome();
    const data = input(home);
    const result = await propose(await home.ctx(), data, { accept: {} });
    if (!result.available) throw new Error("Listas no está activo");
    const [item] = await itemsOf(home);
    expect(result.accepted).toEqual({ itemRef: { moduleId: "lists", entityType: "listItem", entityId: item?.id }, href: `/lists/items/${item?.id}` });
    expect(item).toMatchObject({ listId: home.shopping, name: "Pienso", note: "El de siempre", createdByMemberId: home.memberId });
    expect(Number(item?.quantity)).toBe(2);
    expect(await rowOf(result.proposalId)).toMatchObject({ status: "ACCEPTED", createdByMemberId: home.memberId, decidedByMemberId: home.memberId, itemModule: "lists", itemType: "listItem", itemId: item?.id });

    // Con una pendiente de la misma clave, `accept` acepta esa.
    const later = input(home);
    const id = await pending(home, later);
    expect(await propose(await home.ctx(), later, { accept: { listId: home.shopping } })).toMatchObject({ available: true, proposalId: id, accepted: {} });
    expect(await rowOf(id)).toMatchObject({ status: "ACCEPTED" });
    expect(await itemsOf(home)).toHaveLength(2);
  });

  it("RF-NUC-170 (c), RF-LIS-36 (CA5): con `accept.proposalId`, si otro la confirmó antes por Listas, 409 y UN solo elemento; el reintento propio, `decidedByYou`", async () => {
    const home = await newHome();
    const other = await addPerson(home, "MEMBER");
    const data = input(home);
    const id = await pending(home, data);
    // Otro la confirma desde la franja de Listas mientras la persona pulsa «Añadir a la lista» en la ficha.
    await acceptProposal(await other.ctx(), id, {});
    const late = await failure(propose(await home.ctx(), data, { accept: { proposalId: id } }));
    expect(late).toMatchObject({ code: "PROPOSAL_ALREADY_DECIDED", data: { status: "ACCEPTED", decidedByYou: false } satisfies ListProposalDecidedData });
    expect(await itemsOf(home)).toHaveLength(1);
    expect(await rowsOf(home)).toHaveLength(1);

    // La persona la acepta desde la ficha y repite la petición tras perder la respuesta.
    const again = input(home);
    const second = await pending(home, again);
    await propose(await home.ctx(), again, { accept: { proposalId: second } });
    expect(await failure(propose(await home.ctx(), again, { accept: { proposalId: second } }))).toMatchObject({ code: "PROPOSAL_ALREADY_DECIDED", data: { decidedByYou: true } });
    expect(await itemsOf(home)).toHaveLength(2);
    // La `proposalId` de otra entidad: 422.
    const third = await pending(home);
    expect(await failure(propose(await home.ctx(), input(home), { accept: { proposalId: third } }))).toBeInstanceOf(ValidationError);
    expect(await rowOf(third)).toMatchObject({ status: "PENDING" });
  });

  it("RF-NUC-170 (d): la `dedupeKey` es de cada módulo de origen: la misma clave en otro módulo es otra propuesta", async () => {
    const home = await newHome();
    const data = input(home, { dedupeKey: "pienso" });
    const first = await pending(home, data);
    const second = await pending(home, { ...data, source: { moduleId: "vehicles", entityType: "vehicle", entityId: createId() } });
    expect(second).not.toBe(first);
    expect(await rowsOf(home)).toHaveLength(2);
  });

  it("RF-NUC-170 (c), RF-LIS-36 (CA4): con `accept` y sin permiso de Listas, `ForbiddenError` y no queda nada", async () => {
    const home = await newHome();
    const reader = await addPerson(home, "LIMITED", { lists: "READ" });
    expect(await failure(propose(await reader.ctx(), input(home), { accept: {} }))).toBeInstanceOf(ForbiddenError);
    // Una lista que no es un destino: 404 y tampoco queda nada.
    expect(await failure(propose(await home.ctx(), input(home), { accept: { listId: "no-existe" } }))).toMatchObject({ code: "LIST_NOT_FOUND", status: 404 });
    expect(await rowsOf(home)).toEqual([]);
    expect(await itemsOf(home)).toEqual([]);
  });

  it("RF-NUC-170 (f): `withdraw` borra las pendientes de la entidad y deja las decididas", async () => {
    const home = await newHome();
    const source = supplyIn(home);
    const accepted = await propose(await home.ctx(), input(home, { source, dedupeKey: "a" }), { accept: {} });
    const open = await pending(home, input(home, { source, dedupeKey: "b" }));
    const another = await pending(home, input(home, { source, dedupeKey: "c" }));
    const unrelated = await pending(home);
    const ctx = await home.ctx();
    await ctx.db.transaction((tx) => withdraw(ctx, source, { tx }));
    const ids = (await rowsOf(home)).map((row) => row.id).sort();
    expect(accepted).toMatchObject({ available: true });
    expect(ids).toEqual([accepted.available ? accepted.proposalId : "", unrelated].sort());
    expect(ids).not.toContain(open);
    expect(ids).not.toContain(another);
    // Retirar lo que no hay no hace nada.
    await withdraw({ householdId: home.householdId, db: ctx.db, now: ctx.now }, source);
  });

  it("RF-NUC-170 (g): sin Listas activo no se escribe nada, no se ve nada y no se decide; al reactivarlo vuelven", async () => {
    const home = await newHome();
    const id = await pending(home);
    await setLists(home, false);
    expect(await fromJob(home, input(home))).toEqual({ available: false });
    expect(await propose(await home.ctx(), input(home), { accept: {} })).toEqual({ available: false });
    expect(await listProposals(await home.ctx(), {})).toEqual({ items: [], nextCursor: null, targets: [], canDecide: false });
    expect(await failure(acceptProposal(await home.ctx(), id, {}))).toBeInstanceOf(NotFoundError);
    expect(await failure(dismissProposal(await home.ctx(), id))).toBeInstanceOf(NotFoundError);
    expect(await rowsOf(home)).toHaveLength(1);

    await setLists(home, true);
    expect((await listProposals(await home.ctx(), {})).items.map((item) => item.id)).toEqual([id]);
  });

  // -------------------------------------------------------------------------- Ver

  it("RF-NUC-171 (a): ver exige leer Listas (si no, vacío); el origen se omite a quien no accede a su módulo", async () => {
    const home = await newHome();
    const data = input(home);
    const id = await pending(home, data);
    const blind = await addPerson(home, "MEMBER", { lists: "NONE" });
    const noPets = await addPerson(home, "MEMBER", { pets: "NONE" });
    const reader = await addPerson(home, "LIMITED", { lists: "READ" });

    expect(await listProposals(await blind.ctx(), {})).toEqual({ items: [], nextCursor: null, targets: [], canDecide: false });
    expect(await listProposals(await noPets.ctx(), {})).toMatchObject({ items: [{ id, source: null, text: "Pienso" }], canDecide: true });
    expect(await listProposals(await reader.ctx(), {})).toMatchObject({ items: [{ id, source: data.source }], targets: [], canDecide: false });

    // Filtro por entidad de origen: los tres campos o ninguno.
    const other = await pending(home);
    const bySource = { sourceModule: "pets", sourceType: "supply", sourceId: data.source.entityId } as const;
    expect((await listProposals(await home.ctx(), bySource)).items.map((item) => item.id)).toEqual([id]);
    expect((await listProposals(await home.ctx(), {})).items.map((item) => item.id)).toEqual([other, id]);
    expect(await failure(listProposals(await home.ctx(), { sourceModule: "pets" }))).toBeInstanceOf(ValidationError);
    // Quien no accede al módulo de origen no puede preguntar por sus entidades.
    expect((await listProposals(await noPets.ctx(), bySource)).items).toEqual([]);
    // Paginación: de la más reciente a la más antigua.
    const first = await listProposals(await home.ctx(), { limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual([other]);
    expect((await listProposals(await home.ctx(), { limit: 1, cursor: first.nextCursor ?? "" })).items.map((item) => item.id)).toEqual([id]);
  });

  it("RF-LIS-36 (CA2), RF-NUC-171 (f): la lista privada de otro miembro no es destino, ni para el OWNER; aceptar hacia ella, 404 y sigue pendiente", async () => {
    const home = await newHome();
    const nico = await addPerson(home, "MEMBER");
    const hidden = await createList(await nico.ctx(), { name: "Mía", type: "SHOPPING", visibility: "PRIVATE" });
    const id = await pending(home);
    expect((await listProposals(await home.ctx(), {})).targets.map((target) => target.listId)).toEqual([home.shopping]);
    expect((await listProposals(await nico.ctx(), {})).targets.map((target) => target.listId).sort()).toEqual([home.shopping, hidden.id].sort());

    expect(await failure(acceptProposal(await home.ctx(), id, { listId: hidden.id }))).toMatchObject({ code: "LIST_NOT_FOUND", status: 404 });
    // Archivada: tampoco es un destino.
    const old = await createList(await home.ctx(), { name: "Vieja", type: "SHOPPING" });
    await archiveList(await home.ctx(), { listId: old.id });
    expect(await failure(acceptProposal(await home.ctx(), id, { listId: old.id }))).toMatchObject({ code: "LIST_NOT_FOUND", status: 404 });
    expect(await rowOf(id)).toMatchObject({ status: "PENDING", decidedAt: null });
    expect(await itemsOf(home)).toEqual([]);
  });

  // -------------------------------------------------------------------------- Decidir

  it("RF-NUC-171 (b, d), RF-LIS-36 (CA3): aceptar con texto, cantidad y lista corregidos; el elemento es de quien confirma", async () => {
    const home = await newHome();
    const other = await createList(await home.ctx(), { name: "Súper", type: "SHOPPING" });
    const nico = await addPerson(home, "MEMBER");
    const data = input(home);
    const id = await pending(home, data);
    const { proposal, href } = await acceptProposal(await nico.ctx(), id, { listId: other.id, text: " Pienso  grande ", quantity: null });
    const [item] = await itemsOf(home);
    expect(item).toMatchObject({ listId: other.id, name: "Pienso grande", quantity: null, note: "El de siempre", createdByMemberId: nico.memberId });
    expect(href).toBe(`/lists/items/${item?.id}`);
    expect(proposal).toMatchObject({ id, status: "ACCEPTED", source: data.source, decidedByMemberId: nico.memberId, item: { moduleId: "lists", entityType: "listItem", entityId: item?.id } });
    expect(proposal.decidedAt).not.toBeNull();
    expect((await listProposals(await home.ctx(), { status: "ACCEPTED" })).items).toMatchObject([{ id, item: { entityId: item?.id } }]);
    expect((await listProposals(await home.ctx(), {})).items).toEqual([]);
  });

  it("RF-NUC-171 (c), RF-LIS-36 (CA5): dos confirmaciones a la vez añaden UN elemento y la segunda recibe 409", async () => {
    const home = await newHome();
    const nico = await addPerson(home, "MEMBER");
    const id = await pending(home);
    const held = await holdInTransaction((trx) => trx.selectFrom("core_list_proposal").select("id").where("id", "=", id).forUpdate().execute());
    const both = [acceptProposal(await home.ctx(), id, {}), acceptProposal(await nico.ctx(), id, {})];
    await waitForLockWaiters(2);
    await held.release();
    const results = await Promise.allSettled(both);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.reason).toMatchObject({ code: "PROPOSAL_ALREADY_DECIDED", status: 409, data: { status: "ACCEPTED", decidedByYou: false } satisfies ListProposalDecidedData });
    expect(await itemsOf(home)).toHaveLength(1);
  });

  it("RF-NUC-171 (c): un reintento tras perder la respuesta recibe 409 con `decidedByYou` y no añade otro elemento", async () => {
    const home = await newHome();
    const id = await pending(home);
    await acceptProposal(await home.ctx(), id, {});
    expect(await failure(acceptProposal(await home.ctx(), id, {}))).toMatchObject({ code: "PROPOSAL_ALREADY_DECIDED", status: 409, data: { status: "ACCEPTED", decidedByYou: true } });
    expect(await failure(dismissProposal(await home.ctx(), id))).toMatchObject({ code: "PROPOSAL_ALREADY_DECIDED", data: { decidedByYou: true } });
    expect(await itemsOf(home)).toHaveLength(1);
  });

  it("RF-NUC-171 (c, e): descartar no toca ninguna lista; aceptar después, 409; el módulo puede volver a proponer", async () => {
    const home = await newHome();
    const nico = await addPerson(home, "MEMBER");
    const data = input(home);
    const id = await pending(home, data);
    const before = await listRevision(home.shopping);
    expect(await dismissProposal(await nico.ctx(), id)).toMatchObject({ id, status: "DISMISSED", decidedByMemberId: nico.memberId, item: null });
    expect(await listRevision(home.shopping)).toBe(before);
    expect(await failure(acceptProposal(await home.ctx(), id, {}))).toMatchObject({ code: "PROPOSAL_ALREADY_DECIDED", data: { status: "DISMISSED", decidedByYou: false } });
    expect(await itemsOf(home)).toEqual([]);
    const again = await pending(home, data);
    expect(again).not.toBe(id);
  });

  it("RF-LIS-36 (CA4), RF-NUC-171 (a): un LIMITED con acceso de escritura confirma; sin `lists.item.create`, 403 y sigue pendiente", async () => {
    const home = await newHome();
    const writer = await addPerson(home, "LIMITED", { lists: "WRITE" });
    const reader = await addPerson(home, "LIMITED", { lists: "READ" });
    const blind = await addPerson(home, "MEMBER", { lists: "NONE" });
    const id = await pending(home);
    expect(await failure(acceptProposal(await reader.ctx(), id, {}))).toBeInstanceOf(ForbiddenError);
    expect(await failure(dismissProposal(await reader.ctx(), id))).toBeInstanceOf(ForbiddenError);
    expect(await failure(acceptProposal(await blind.ctx(), id, {}))).toBeInstanceOf(ForbiddenError);
    expect(await rowOf(id)).toMatchObject({ status: "PENDING" });
    expect((await listProposals(await writer.ctx(), {})).canDecide).toBe(true);
    expect((await acceptProposal(await writer.ctx(), id, {})).proposal).toMatchObject({ status: "ACCEPTED", decidedByMemberId: writer.memberId });
  });

  it("RF-NUC-171 (f): una propuesta de otro hogar responde 404; con el hogar archivado, 409", async () => {
    const home = await newHome();
    const other = await newHome();
    const foreign = await pending(other);
    expect(await failure(acceptProposal(await home.ctx(), foreign, {}))).toBeInstanceOf(NotFoundError);
    expect(await failure(dismissProposal(await home.ctx(), foreign))).toBeInstanceOf(NotFoundError);
    expect(await failure(acceptProposal(await home.ctx(), "no-existe", {}))).toBeInstanceOf(NotFoundError);
    expect(await rowOf(foreign)).toMatchObject({ status: "PENDING" });

    const id = await pending(home);
    await integrationDb().updateTable("core_household").set({ status: "ARCHIVED" }).where("id", "=", home.householdId).execute();
    expect(await failure(acceptProposal(await home.ctx(), id, {}))).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE", status: 409 });
    expect(await failure(dismissProposal(await home.ctx(), id))).toMatchObject({ code: "HOUSEHOLD_NOT_WRITABLE", status: 409 });
    expect(await listProposals(await home.ctx(), {})).toMatchObject({ items: [{ id }], canDecide: false, targets: [] });
  });

  it("RF-NUC-171 (a, d): `item` es nulo para quien no ve el elemento (aceptada hacia una lista privada)", async () => {
    const home = await newHome();
    const nico = await addPerson(home, "MEMBER");
    const mine = await createList(await home.ctx(), { name: "Mía", type: "SHOPPING", visibility: "PRIVATE" });
    const id = await pending(home);
    const { proposal } = await acceptProposal(await home.ctx(), id, { listId: mine.id });
    expect(proposal.item).not.toBeNull();
    const [seen] = (await listProposals(await nico.ctx(), { status: "ACCEPTED" })).items;
    expect(seen).toMatchObject({ id, status: "ACCEPTED", item: null });
  });

  // -------------------------------------------------------------------------- Réplica y exportación

  async function pull(person: Person, since?: number): Promise<SyncPage> {
    const changes: SyncPage["changes"] = [];
    let page = await pullChanges(await person.ctx(), { scope: "lists", ...(since === undefined ? {} : { since }) });
    changes.push(...page.changes);
    while (page.nextCursor !== null) {
      page = await pullChanges(await person.ctx(), { scope: "lists", cursor: page.nextCursor });
      changes.push(...page.changes);
    }
    return { ...page, changes };
  }
  const ofType = (page: SyncPage, entityType: string) => page.changes.filter((change) => change.entityType === entityType).map(({ id, op }) => ({ id, op }));

  it("RF-NUC-161, RF-LIS-36: la pendiente llega a quien lee Listas; al aceptarla se retira, y el elemento solo llega a quien ve su lista", async () => {
    const home = await newHome();
    const nico = await addPerson(home, "MEMBER", { pets: "NONE" });
    const mine = await createList(await home.ctx(), { name: "Mía", type: "SHOPPING", visibility: "PRIVATE" });
    const id = await pending(home);

    const snapshot = await pull(nico);
    expect(snapshot.reset).toBe(true);
    expect(snapshot.changes.filter((change) => change.entityType === "listProposal")).toMatchObject([{ id, op: "UPSERT", data: { id, status: "PENDING", source: null, text: "Pienso" } }]);
    const ownerSnapshot = await pull(home);
    expect(ofType(ownerSnapshot, "listProposal")).toEqual([{ id, op: "UPSERT" }]);

    await acceptProposal(await home.ctx(), id, { listId: mine.id });
    const [item] = await itemsOf(home);
    const forNico = await pull(nico, snapshot.revision);
    expect(ofType(forNico, "listProposal")).toEqual([{ id, op: "DELETE" }]);
    expect(ofType(forNico, "listItem")).toEqual([]);
    const forOwner = await pull(home, ownerSnapshot.revision);
    expect(ofType(forOwner, "listProposal")).toEqual([{ id, op: "DELETE" }]);
    expect(ofType(forOwner, "listItem")).toEqual([{ id: item?.id, op: "UPSERT" }]);

    // Retirar se anota como borrado.
    const other = input(home);
    const removed = await pending(home, other);
    const middle = await pull(nico, forNico.revision);
    expect(ofType(middle, "listProposal")).toEqual([{ id: removed, op: "UPSERT" }]);
    const ctx = await home.ctx();
    await withdraw(ctx, other.source);
    expect(ofType(await pull(nico, middle.revision), "listProposal")).toEqual([{ id: removed, op: "DELETE" }]);
  });

  it("RF-NUC-134: `core.json` lleva `listProposals`, sin su clave, solo de orígenes exportados y sin el elemento que no se exporta", async () => {
    const home = await newHome();
    const nico = await addPerson(home, "MEMBER");
    const hidden = await createList(await nico.ctx(), { name: "Mía", type: "SHOPPING", visibility: "PRIVATE" });
    const toHidden = await pending(home);
    await acceptProposal(await nico.ctx(), toHidden, { listId: hidden.id });
    const toShared = await pending(home);
    await acceptProposal(await nico.ctx(), toShared, {});
    const open = await pending(home);
    // Un origen que su módulo no exporta (no registrado): la propuesta no sale.
    const ghost: EntityRef = { moduleId: "pets", entityType: "supply", entityId: createId() };
    await pending(home, input(home, { source: ghost }));

    const requested = await requestExport(await home.ctx());
    expect(await runExports({ now: new Date(), signal: new AbortController().signal })).toBeDefined();
    const { file } = await openExport(await home.ctx(), requested.id);
    const core = JSON.parse(String(readZip(Buffer.from(await new Response(file.stream()).arrayBuffer())).get("core.json"))) as { listProposals: Array<Record<string, unknown>> };
    const byId = new Map(core.listProposals.map((row) => [row["id"], row]));
    expect([...byId.keys()].sort()).toEqual([toHidden, toShared, open].sort());
    expect(byId.get(toHidden)).toMatchObject({ status: "ACCEPTED", itemModule: null, itemType: null, itemId: null, decidedByMemberId: nico.memberId });
    expect(byId.get(toShared)).toMatchObject({ status: "ACCEPTED", itemModule: "lists", itemType: "listItem" });
    expect(byId.get(toShared)?.["itemId"]).toEqual(expect.any(String));
    expect(byId.get(open)).toMatchObject({ status: "PENDING", text: "Pienso", sourceModule: "pets", sourceType: "supply" });
    expect(byId.get(open)).not.toHaveProperty("dedupeKey");
    expect(byId.get(open)).not.toHaveProperty("householdId");
  });

  // -------------------------------------------------------------------------- HTTP

  it("RF-NUC-171 (HTTP): las tres rutas responden por la API con su contrato y el 409 lleva sus datos", async () => {
    const app = createApp(deps);
    const call = async (method: string, url: string, body?: unknown, cookie?: string) => {
      const response = await app.request(url, {
        method,
        headers: { origin: ORIGIN, "x-forwarded-for": "198.51.100.8", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, json: (await response.json()) as Record<string, unknown>, cookie: response.headers.getSetCookie().find((value) => value.startsWith("__Secure-fogarr_session="))?.split(";")[0] ?? "" };
    };
    const home = await newHome();
    const email = `${home.userId}@fogarr.test`;
    const { createAuthService } = await import("@/core/auth");
    const { toAuthEnv } = await import("@/core/config");
    const auth = createAuthService(toAuthEnv(loadEnv({ DATABASE_URL: database.url, FOGARR_URL: ORIGIN, FOGARR_SECRET: SECRET })), {
      provisionSso: async () => {
        throw new Error("sin SSO en esta prueba");
      },
    });
    await integrationDb().updateTable("core_user").set({ email }).where("id", "=", home.userId).execute();
    await integrationDb().insertInto("core_account").values({ id: createId(), userId: home.userId, accountId: home.userId, providerId: "credential", password: await auth.hashPassword(PASSWORD) }).execute();
    const { cookie } = await call("POST", "/api/auth/sign-in/email", { email, password: PASSWORD });

    const accepted = await pending(home);
    const dismissed = await pending(home);
    const base = `/api/v1/households/${home.householdId}/list-proposals`;
    expect(await call("GET", base, undefined, cookie)).toMatchObject({ status: 200, json: { items: [{ id: dismissed }, { id: accepted }], canDecide: true, targets: [{ listId: home.shopping, isDefault: true }] } });
    expect(await call("POST", `${base}/${accepted}/accept`, { quantity: "3" }, cookie)).toMatchObject({ status: 200, json: { proposal: { id: accepted, status: "ACCEPTED" }, href: expect.stringMatching(/^\/lists\/items\//) } });
    expect(await call("POST", `${base}/${accepted}/accept`, {}, cookie)).toMatchObject({ status: 409, json: { code: "PROPOSAL_ALREADY_DECIDED", data: { status: "ACCEPTED", decidedByYou: true } } });
    expect(await call("POST", `${base}/${dismissed}/dismiss`, undefined, cookie)).toMatchObject({ status: 200, json: { id: dismissed, status: "DISMISSED" } });
    expect(await call("POST", `${base}/${dismissed}/accept`, { listId: "no-existe" }, cookie)).toMatchObject({ status: 409 });
    const open = await pending(home);
    expect(await call("POST", `${base}/${open}/accept`, { listId: "no-existe" }, cookie)).toMatchObject({ status: 404, json: { code: "LIST_NOT_FOUND" } });
    expect((await call("GET", base)).status).toBe(401);
  });
});
