import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SyncPage } from "@fogarr/core/contract";
import type { MemberRole } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { LISTS_SYNC_SCHEMAS, MAX_ITEMS_PER_LIST } from "@fogarr/module-lists/domain/types";
import { loadEnv } from "@/core/config";
import { configureEvents, moduleEvents } from "@/core/events";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext } from "@/core/kernel";
import { propose } from "@/core/list-proposals";
import { pullChanges } from "@/core/sync";
import { createTestHousehold, integrationDatabaseAvailable, integrationDb, removeTestHouseholds, seedReplicated, useFreshDatabase, type FreshDatabase, type TestHousehold } from "@/core/testing/integration";
import { bootstrap, type Bootstrapped } from "@/bootstrap";
import { registry } from "@/modules/registry";
import { archiveList, createList } from "@/modules/lists/server/lists.service";
import { listsListTarget as provider } from "@/modules/lists/server/list-target";

// Listas como destino de las propuestas de otros módulos (docs/spec/03-listas.md, RF-LIS-36 y
// apartado 8.6) contra PostgreSQL REAL, llamando al proveedor como lo hace el núcleo: `addItem`
// dentro de una transacción ya abierta. La base de datos lleva el guardián de la sincronización.

describe.skipIf(!integrationDatabaseAvailable())("listas: destino de las propuestas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let deps: Bootstrapped;
  const dataDir = mkdtempSync(path.join(tmpdir(), "fogarr-list-target-"));
  const created: TestHousehold[] = [];

  interface Home {
    id: string;
    owner: HouseholdContext;
    member: HouseholdContext;
    limited: HouseholdContext;
  }

  const contextOf = async (householdId: string, userId: string) =>
    (await loadHouseholdContext({ kind: "user", userId, deviceId: null }, householdId, { descriptors: registry.descriptors, disabledModules: [] })).ctx;

  async function join(householdId: string, role: MemberRole): Promise<HouseholdContext> {
    const userId = createId();
    await integrationDb().insertInto("core_user").values({ id: userId, name: role, email: `${userId}@fogarr.test` }).execute();
    await integrationDb().insertInto("core_member").values({ id: createId(), householdId, userId, displayName: role, role }).execute();
    return contextOf(householdId, userId);
  }

  async function newHome(): Promise<Home> {
    const home = await createTestHousehold({ modules: ["lists", "pets"] });
    created.push(home);
    return { id: home.householdId, owner: await contextOf(home.householdId, home.userId), member: await join(home.householdId, "MEMBER"), limited: await join(home.householdId, "LIMITED") };
  }

  /** El mismo contexto sin `lists.item.create` (ningún rol de hoy carece de él). */
  const withoutCreate = (ctx: HouseholdContext): HouseholdContext => ({
    ...ctx,
    can: (permission) => permission !== "lists.item.create" && ctx.can(permission),
    denial: (permission) => (permission === "lists.item.create" ? "role" : ctx.denial(permission)),
  });

  /** Como el núcleo al aceptar: `ctx.db` es ya la transacción. */
  const addItem = (ctx: HouseholdContext, input: Parameters<typeof provider.addItem>[1]) => ctx.db.transaction((tx) => provider.addItem({ ...ctx, db: tx }, input));

  const listRow = (id: string) => integrationDb().selectFrom("lists_list").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
  const itemsOf = (listId: string) => integrationDb().selectFrom("lists_item").selectAll().where("listId", "=", listId).orderBy("sortOrder").execute();
  const changesOf = (householdId: string) => integrationDb().selectFrom("core_sync_change").select(["entityType", "entityId", "op"]).where("householdId", "=", householdId).orderBy("revision").execute();

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_list_target");
    deps = await bootstrap(
      registry,
      loadEnv({
        DATABASE_URL: database.url,
        FOGARR_URL: "https://fogarr.test",
        FOGARR_SECRET: "int-0123456789abcdef0123456789abcdef0123456789",
        FOGARR_WORKER: "off",
        FOGARR_DATA_DIR: dataDir,
      }),
    );
  });
  afterEach(async () => removeTestHouseholds(created.splice(0)));
  afterAll(async () => {
    await deps?.jobs.stop();
    await database?.drop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  describe("destinos", () => {
    it("RF-LIS-36 (CA2): las de la compra activas que ve el miembro, en el orden del índice; ni privadas ajenas (tampoco para el OWNER), ni archivadas, ni de otro tipo", async () => {
      const home = await newHome();
      const mine = await createList(home.member, { name: "Mía", visibility: "PRIVATE" });
      const shared = await createList(home.member, { name: "Súper" });
      await createList(home.owner, { name: "Tareas", type: "TODO" });
      const old = await createList(home.owner, { name: "Vieja" });
      await archiveList(home.owner, { listId: old.id });
      const ownerPrivate = await createList(home.owner, { name: "Del OWNER", visibility: "PRIVATE" });

      expect(await provider.listTargets(home.owner)).toEqual([
        { listId: shared.id, name: "Súper", isDefault: true },
        { listId: ownerPrivate.id, name: "Del OWNER", isDefault: false },
      ]);
      // La privada es la primera de su índice, pero la predeterminada es la del hogar.
      expect(await provider.listTargets(home.member)).toEqual([
        { listId: mine.id, name: "Mía", isDefault: false },
        { listId: shared.id, name: "Súper", isDefault: true },
      ]);
      expect((await provider.listTargets(home.limited)).map((target) => target.listId)).toEqual([shared.id]);
    });

    it("RF-LIS-36 (CA2): sin ninguna del hogar, la predeterminada es la primera; sin `lists.item.create`, ninguna", async () => {
      const home = await newHome();
      const first = await createList(home.member, { name: "Primera", visibility: "PRIVATE" });
      await createList(home.member, { name: "Segunda", visibility: "PRIVATE" });
      expect((await provider.listTargets(home.member)).map((target) => [target.listId === first.id, target.isDefault])).toEqual([
        [true, true],
        [false, false],
      ]);
      expect(await provider.listTargets(home.owner)).toEqual([]);
      expect(await provider.listTargets(withoutCreate(home.member))).toEqual([]);
    });
  });

  describe("añadir al confirmar", () => {
    it("RF-LIS-36 (CA3): un elemento al final, de quien confirma, con pasillo automático, revisión nueva, cambio anotado y `lists.item.created`", async () => {
      const home = await newHome();
      const list = await createList(home.owner, { name: "Compra" });
      await addItem(home.owner, { listId: list.id, text: "Pan" });
      const before = await listRow(list.id);
      const since = (await changesOf(home.id)).length;

      // Un suscriptor de prueba para ver el evento en `core_event_outbox`.
      configureEvents({ events: moduleEvents(registry.manifests), subscribers: [{ consumer: "lists", event: "lists.item.created", mode: "job", handler: async () => async () => {} }], kickDelaysMs: [] });
      try {
        const result = await addItem(home.limited, { listId: list.id, text: "  Leche   entera ", quantity: "2", note: " desnatada no " });
        const items = await itemsOf(list.id);
        const added = items.at(-1);
        expect(result).toEqual({ itemRef: { moduleId: "lists", entityType: "listItem", entityId: added?.id }, href: `/lists/items/${added?.id}` });
        expect(Number(added?.quantity)).toBe(2);
        expect(added).toMatchObject({ name: "Leche entera", note: "desnatada no", aisleKey: "dairy_eggs", createdByMemberId: home.limited.member.id, isChecked: false, assignedToMemberId: null });
        expect(items.map((item) => item.name)).toEqual(["Pan", "Leche entera"]);
        expect((await listRow(list.id)).revision).toBe(before.revision + 1);
        expect((await changesOf(home.id)).slice(since)).toEqual([
          { entityType: "list", entityId: list.id, op: "UPSERT" },
          { entityType: "listItem", entityId: added?.id, op: "UPSERT" },
        ]);
        const outbox = await integrationDb().selectFrom("core_event_outbox").select(["event", "payload"]).where("householdId", "=", home.id).execute();
        expect(outbox).toEqual([{ event: "lists.item.created", payload: { listId: list.id, itemId: added?.id } }]);
      } finally {
        configureEvents({ events: moduleEvents(registry.manifests), kickDelaysMs: [] });
      }
    });

    it("RF-LIS-36 (CA3): el texto es el nombre tal cual, sin el análisis de la captura rápida; la nota se valida como en cualquier alta", async () => {
      const home = await newHome();
      const list = await createList(home.owner, { name: "Compra" });
      await addItem(home.owner, { listId: list.id, text: "2 kg de patatas" });
      expect((await itemsOf(list.id)).map((item) => [item.name, item.quantity])).toEqual([["2 kg de patatas", null]]);
      await expect(addItem(home.owner, { listId: list.id, text: "x".repeat(121) })).rejects.toMatchObject({ status: 422 });
      await expect(addItem(home.owner, { listId: list.id, text: "Arroz", note: "n".repeat(501) })).rejects.toMatchObject({ status: 422 });
      expect(await itemsOf(list.id)).toHaveLength(1);
    });

    it("RF-LIS-36 (CA3): la cantidad libre «2 sacos» se separa en cantidad y unidad; la que no es un número va a la nota", async () => {
      const home = await newHome();
      const list = await createList(home.owner, { name: "Compra" });
      await addItem(home.owner, { listId: list.id, text: "Pienso", quantity: "2 sacos" });
      await addItem(home.owner, { listId: list.id, text: "Arena", quantity: "un par", note: "la de siempre" });
      await expect(addItem(home.owner, { listId: list.id, text: "Champú", quantity: "un par", note: "n".repeat(495) })).rejects.toMatchObject({ status: 422, data: { field: "quantity" } });
      const items = await itemsOf(list.id);
      expect(items.map((item) => [item.name, item.quantity === null ? null : Number(item.quantity), item.unit, item.note])).toEqual([
        ["Pienso", 2, "sacos", null],
        ["Arena", null, null, "un par · la de siempre"],
      ]);
    });

    it("RF-LIS-36 (CA2, CA3): sin `listId`, a la predeterminada; sin ninguna lista de compra, 404 `LIST_NOT_FOUND`", async () => {
      const home = await newHome();
      await expect(addItem(home.owner, { text: "Pan" })).rejects.toMatchObject({ status: 404, code: "LIST_NOT_FOUND" });
      const mine = await createList(home.owner, { name: "Mía", visibility: "PRIVATE" });
      const shared = await createList(home.owner, { name: "Súper" });
      const { itemRef } = await addItem(home.owner, { text: "Pan" });
      expect((await itemsOf(shared.id)).map((item) => item.id)).toEqual([itemRef.entityId]);
      expect(await itemsOf(mine.id)).toEqual([]);
    });

    it("RF-LIS-36 (CA4): una lista que no es un destino responde 404 `LIST_NOT_FOUND` y no añade nada", async () => {
      const home = await newHome();
      const foreign = await createList(home.member, { name: "Privada", visibility: "PRIVATE" });
      const todo = await createList(home.owner, { name: "Tareas", type: "TODO" });
      const old = await createList(home.owner, { name: "Vieja" });
      await archiveList(home.owner, { listId: old.id });
      const other = await newHome();
      const elsewhere = await createList(other.owner, { name: "De otro hogar" });
      for (const listId of [foreign.id, todo.id, old.id, elsewhere.id, createId()]) {
        await expect(addItem(home.owner, { listId, text: "Pan" }), listId).rejects.toMatchObject({ status: 404, code: "LIST_NOT_FOUND" });
      }
      for (const listId of [foreign.id, todo.id, old.id, elsewhere.id]) expect(await itemsOf(listId)).toEqual([]);
    });

    it("RF-LIS-36 (CA4): sin `lists.item.create`, 403 antes de mirar la lista; una lista llena, 422 `ITEM_LIMIT_REACHED`", async () => {
      const home = await newHome();
      const list = await createList(home.owner, { name: "Compra" });
      await expect(addItem(withoutCreate(home.member), { listId: list.id, text: "Pan" })).rejects.toMatchObject({ status: 403 });
      await expect(addItem(withoutCreate(home.member), { listId: createId(), text: "Pan" })).rejects.toMatchObject({ status: 403 });

      await seedReplicated([home.id], (trx) =>
        trx
          .insertInto("lists_item")
          .values(
            Array.from({ length: MAX_ITEMS_PER_LIST }, (_, index) => ({
              id: createId(),
              householdId: home.id,
              listId: list.id,
              name: `Cosa ${index}`,
              sortOrder: index + 1,
              createdByMemberId: home.owner.member.id,
            })),
          )
          .execute(),
      );
      const revision = (await listRow(list.id)).revision;
      await expect(addItem(home.owner, { listId: list.id, text: "Una más" })).rejects.toMatchObject({ status: 422, code: "ITEM_LIMIT_REACHED" });
      expect(await itemsOf(list.id)).toHaveLength(MAX_ITEMS_PER_LIST);
      expect((await listRow(list.id)).revision).toBe(revision);
    });

    it("RF-LIS-36: `visibleItems` solo devuelve los elementos de las listas que ve el miembro", async () => {
      const home = await newHome();
      const shared = await createList(home.owner, { name: "Súper" });
      const own = await createList(home.member, { name: "Mía", visibility: "PRIVATE" });
      const a = await addItem(home.owner, { listId: shared.id, text: "Pan" });
      const b = await addItem(home.member, { listId: own.id, text: "Regalo" });
      const ids = [a.itemRef.entityId, b.itemRef.entityId, createId()];
      expect([...(await provider.visibleItems(home.owner, ids))]).toEqual([a.itemRef.entityId]);
      expect([...(await provider.visibleItems(home.member, ids))].sort()).toEqual([a.itemRef.entityId, b.itemRef.entityId].sort());
      expect(await provider.visibleItems(home.member, [])).toEqual(new Set());
    });
  });

  describe("propuestas pendientes", () => {
    const PHASES = ["list", "listItem", "listProposal"];
    const source = () => ({ moduleId: "pets" as const, entityType: "supply", entityId: createId() });

    it("RF-LIS-36 (CA1): con una propuesta pendiente ninguna lista cambia: ni elementos, ni revisión, ni cambios anotados de listas", async () => {
      const home = await newHome();
      const list = await createList(home.owner, { name: "Compra" });
      const before = await listRow(list.id);
      const since = (await changesOf(home.id)).length;
      const result = await propose(home.owner, { source: source(), text: "Pienso", dedupeKey: `pienso-${createId()}` });
      expect(result).toMatchObject({ available: true });
      expect(await itemsOf(list.id)).toEqual([]);
      expect(await listRow(list.id)).toEqual(before);
      expect((await changesOf(home.id)).slice(since).map((change) => change.entityType)).toEqual(["listProposal"]);
    });

    it("RF-NUC-161, RF-LIS-36: la instantánea entrega listas, elementos y propuestas pendientes, por páginas que cruzan las fases", async () => {
      const home = await newHome();
      const lists = [await createList(home.owner, { name: "Uno" }), await createList(home.owner, { name: "Dos" })];
      for (const name of ["Pan", "Leche", "Huevos"]) await addItem(home.owner, { listId: lists[0]?.id, text: name });
      const proposals: string[] = [];
      for (const text of ["Pienso", "Arena", "Champú"]) {
        const result = await propose(home.owner, { source: source(), text, dedupeKey: `${text}-${createId()}` });
        if (result.available) proposals.push(result.proposalId);
      }
      // Una decidida ya no está pendiente: no viaja.
      const decided = await propose(home.owner, { source: source(), text: "Decidida", dedupeKey: `d-${createId()}` }, { accept: {} });
      expect(decided).toMatchObject({ available: true, accepted: expect.anything() });

      for (const limit of [1, 2, 4, 5, 100]) {
        const seen: SyncPage["changes"] = [];
        let cursor: string | undefined;
        for (let pages = 0; pages < 50; pages += 1) {
          const page = await pullChanges(home.member, { scope: "lists", limit, ...(cursor === undefined ? {} : { cursor }) });
          expect(page.reset).toBe(true);
          expect(page.changes.length).toBeLessThanOrEqual(limit);
          expect(page.hasMore && page.changes.length === 0, `límite ${limit}: una página vacía no anuncia más`).toBe(false);
          seen.push(...page.changes);
          if (page.nextCursor === null) break;
          cursor = page.nextCursor;
        }
        const byType = (type: string) => seen.filter((change) => change.entityType === type).map((change) => change.id).sort();
        expect(byType("list"), `límite ${limit}`).toEqual(lists.map((list) => list.id).sort());
        expect(byType("listItem"), `límite ${limit}`).toHaveLength(4);
        expect(byType("listProposal"), `límite ${limit}`).toEqual([...proposals].sort());
        const phases = seen.map((change) => PHASES.indexOf(change.entityType));
        expect(phases, `límite ${limit}: las fases en orden`).toEqual([...phases].sort((a, b) => a - b));
        for (const change of seen.filter((entry) => entry.entityType === "listProposal")) {
          if (change.op === "UPSERT") LISTS_SYNC_SCHEMAS.listProposal.strict().parse(change.data);
        }
      }
    });

    it("RF-NUC-161, RF-LIS-36: sin listas, la instantánea entrega igualmente las propuestas; un cursor de otra forma, 422", async () => {
      const home = await newHome();
      const result = await propose(home.owner, { source: source(), text: "Pienso", dedupeKey: `p-${createId()}` });
      const page = await pullChanges(home.owner, { scope: "lists", limit: 10 });
      expect(page.changes.map((change) => [change.entityType, change.id])).toEqual([["listProposal", result.available ? result.proposalId : ""]]);
      // Directamente al proveedor: el cursor de la instantánea lo valida el módulo.
      const { listsSyncProvider } = await import("@/modules/lists/server/sync");
      await expect(listsSyncProvider.snapshot(home.owner, { cursor: "listProposal:a b", limit: 10 })).rejects.toMatchObject({ status: 422 });
      const tail = await listsSyncProvider.snapshot(home.owner, { cursor: `listProposal:${result.available ? result.proposalId : ""}`, limit: 10 });
      expect(tail).toEqual({ entities: [], nextCursor: null });
    });
  });
});
