import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { descriptors } from "@fogarr/api/descriptors";
import type { SyncPage, SyncPullInput } from "@fogarr/core/contract";
import { createId } from "@fogarr/core/lib/ids";
import { RESET_SYNC_AFTER_RESTORE } from "@/core/backup";
import { tenantDb, type TenantDb } from "@/core/db";
import { disconnectRootDb, getPool, getRootDb } from "@/core/db/root";
import { loadHouseholdContext } from "@/core/households";
import type { HouseholdContext, SyncProvider } from "@/core/kernel";
import {
  createTestHousehold,
  holdInTransaction,
  integrationDatabaseAvailable,
  removeTestHouseholds,
  useFreshDatabase,
  waitForLockWaiters,
  type TestHousehold,
} from "@/core/testing/integration";
import { configureSync, pruneSyncLog, pullChanges, recordChange, recordChanges, resetSyncLog, SYNC_RETENTION_MS, SyncError, unionAudience } from ".";

// El protocolo de sincronización (RF-NUC-161) contra PostgreSQL real, con un proveedor de
// mentira: lo que se prueba es el orden, los cursores, las retiradas y la purga. Que Listas
// anota todas sus escrituras y aplica la visibilidad está en `src/lists-sync.int.test.ts`.

const NOW = new Date("2026-12-20T10:00:00.000Z");
const DAY = 24 * 60 * 60_000;

/** Lo que «existe» para el proveedor: identificador → miembro que lo ve (`null`, todos). */
let world = new Map<string, string | null>();

const fakeProvider: SyncProvider = {
  scope: "lists",
  permission: "lists.list.read",
  entities: { list: "lists_list", listItem: "lists_item" },
  async load(ctx, entityType, ids) {
    return ids
      .filter((id) => world.has(id) && (world.get(id) === null || world.get(id) === ctx.member.id))
      .map((id) => ({ entityType, id, data: { id } }));
  },
  async snapshot(ctx, { cursor, limit }) {
    const ids = [...world.keys()].filter((id) => world.get(id) === null || world.get(id) === ctx.member.id).sort();
    const rest = cursor === null ? ids : ids.filter((id) => id > cursor);
    const page = rest.slice(0, limit);
    return { entities: page.map((id) => ({ entityType: "list", id, data: { id } })), nextCursor: rest.length > limit ? (page.at(-1) ?? null) : null };
  },
};

const ref = (entityId: string, entityType = "list") => ({ moduleId: "lists" as const, entityType, entityId });

describe.skipIf(!integrationDatabaseAvailable())("sincronización por revisión de hogar (PostgreSQL)", () => {
  let home: TestHousehold;
  let ctx: HouseholdContext;
  const created: TestHousehold[] = [];

  const contextOf = async (who: TestHousehold, now = NOW) =>
    (await loadHouseholdContext({ kind: "user", userId: who.userId, deviceId: null }, who.householdId, { descriptors, disabledModules: [], now })).ctx;
  const pull = (input: Partial<SyncPullInput> = {}, who = ctx) => pullChanges(who, { scope: "lists", ...input });
  const write = (id: string, options: { audience?: readonly string[] | null; op?: "UPSERT" | "DELETE"; now?: Date } = {}) =>
    ctx.db.transaction((tx) => recordChange(tx, { now: options.now ?? NOW }, ref(id), options.op ?? "UPSERT", { audience: options.audience ?? null }));
  const ids = (page: SyncPage) => page.changes.map((change) => change.id);
  const stored = async () => (await getRootDb().selectFrom("core_sync_change").select("entityId").where("householdId", "=", home.householdId).orderBy("revision").execute()).map((row) => row.entityId);

  beforeEach(async () => {
    configureSync({ providers: new Map([["lists", async () => fakeProvider]]), disabledModules: [] });
    world = new Map();
    home = await createTestHousehold();
    created.push(home);
    ctx = await contextOf(home);
  });
  afterEach(async () => removeTestHouseholds(created.splice(0)));
  afterAll(async () => disconnectRootDb());

  describe("orden de las revisiones", () => {
    it("RF-NUC-161 (concurrencia): una revisión que se confirma tarde no queda por debajo de un cursor ya entregado", async () => {
      world = new Map([["previa", null], ["lenta", null], ["rapida", null]]);
      await write("previa");
      // La lenta toma su revisión y se queda sin confirmar.
      const slow = await holdInTransaction((trx) => recordChange(tenantDb(trx, home.householdId), { now: NOW }, ref("lenta"), "UPSERT"));
      let fastDone = false;
      const fast = write("rapida").then(() => (fastDone = true));
      // La rápida no puede confirmarse antes: espera a la lenta.
      await waitForLockWaiters(1);
      const during = await pull({ since: 0 });
      expect(ids(during)).toEqual(["previa"]);
      expect(during.revision).toBe(1);
      expect(fastDone).toBe(false);

      await slow.release();
      await fast;
      const after = await pull({ since: during.revision });
      expect(ids(after)).toEqual(["lenta", "rapida"]);
      expect(after.revision).toBe(3);
    });

    it("RF-NUC-161 (concurrencia): si la que iba delante se deshace, su revisión la toma la siguiente y no se pierde nada", async () => {
      world = new Map([["deshecha", null], ["buena", null]]);
      const failing = ctx.db.transaction(async (tx) => {
        await recordChange(tx, ctx, ref("deshecha"), "UPSERT");
        throw new Error("se deshace");
      });
      await expect(failing).rejects.toThrow("se deshace");
      await write("buena");
      const page = await pull({ since: 0 });
      expect([page.revision, ids(page)]).toEqual([1, ["buena"]]);
    });

    it("RF-NUC-161 (concurrencia): con muchas escrituras simultáneas, un lector que no para de avanzar su cursor lo recibe todo", async () => {
      const all = Array.from({ length: 120 }, (_, index) => `e${index}`);
      world = new Map(all.map((id) => [id, null]));
      const received = new Set<string>();
      let cursor = 0;
      let writing = true;
      const reader = (async () => {
        for (;;) {
          const last = !writing;
          const page = await pull({ since: cursor });
          expect(page.reset).toBe(false);
          expect(page.revision).toBeGreaterThanOrEqual(cursor);
          cursor = page.revision;
          for (const id of ids(page)) received.add(id);
          if (last) return;
        }
      })();
      await Promise.all(
        all.map((id, index) =>
          ctx.db.transaction(async (tx) => {
            await recordChange(tx, ctx, ref(id), "UPSERT");
            // La transacción sigue abierta un rato distinto en cada una.
            if (index % 7 === 0) await new Promise((resolve) => setTimeout(resolve, index % 4));
          }),
        ),
      );
      writing = false;
      await reader;
      expect(received).toEqual(new Set(all));
      expect(cursor).toBe(all.length);
    });

    it("RF-NUC-161: anotar fuera de una transacción, en un ámbito que no existe o de un tipo no declarado es un error", async () => {
      await expect(recordChange(ctx.db, ctx, ref("a"), "UPSERT")).rejects.toThrow("solo dentro de una transacción");
      await expect(ctx.db.transaction((tx) => recordChange(tx, ctx, { moduleId: "pets", entityType: "pet", entityId: "a" }, "UPSERT"))).rejects.toThrow(SyncError);
      await expect(ctx.db.transaction((tx) => recordChange(tx, ctx, ref("a", "otro"), "UPSERT"))).rejects.toThrow(SyncError);
      expect(await stored()).toEqual([]);
    });

    it("RF-NUC-161: muchos cambios de una vez reciben revisiones consecutivas en su orden", async () => {
      const many = Array.from({ length: 2_500 }, (_, index) => `m${String(index).padStart(5, "0")}`);
      await ctx.db.transaction((tx) => recordChanges(tx, ctx, many.map((id) => ({ ref: ref(id), op: "DELETE" as const }))));
      expect(await stored()).toEqual(many);
      expect((await pull({ since: 0 })).revision).toBe(1_000);
    });
  });

  describe("cursores", () => {
    it("RF-NUC-161: por páginas, la revisión de cada una sirve de cursor; de una entidad repetida solo viaja el último cambio", async () => {
      world = new Map([["a", null], ["b", null], ["c", null]]);
      for (const id of ["a", "b", "a", "a", "c"]) await write(id);
      const first = await pull({ since: 0, limit: 3 });
      expect([first.revision, first.hasMore, ids(first)]).toEqual([3, true, ["b", "a"]]);
      const second = await pull({ since: first.revision, limit: 3 });
      expect([second.revision, second.hasMore, ids(second)]).toEqual([5, false, ["a", "c"]]);
      const idle = await pull({ since: 5 });
      expect(idle).toEqual({ revision: 5, changes: [], hasMore: false, reset: false, nextCursor: null });
    });

    it("RF-NUC-161: sin cursor, la instantánea completa por páginas; todas llevan la revisión en la que empezó y lo que cambia a medias llega después", async () => {
      world = new Map([["a", null], ["b", null], ["c", null]]);
      await write("a");
      const first = await pull({ limit: 2 });
      expect([first.reset, first.revision, first.hasMore, ids(first)]).toEqual([true, 1, true, ["a", "b"]]);
      // Entre las dos páginas se borra una entidad ya entregada y nace otra por delante del cursor.
      world.delete("a");
      world.set("aa", null);
      await write("a", { op: "DELETE" });
      await write("aa");
      const second = await pull({ limit: 2, cursor: first.nextCursor ?? "" });
      expect([second.reset, second.revision, second.nextCursor, ids(second)]).toEqual([true, 1, null, ["c"]]);
      const next = await pull({ since: second.revision });
      expect(next.changes).toEqual([
        { entityType: "list", id: "a", op: "DELETE" },
        { entityType: "list", id: "aa", op: "UPSERT", data: { id: "aa" } },
      ]);
    });

    it("RF-NUC-161: un cursor por encima de la revisión actual (base de datos restaurada) o un registro reiniciado → `reset: true`", async () => {
      await write("a");
      expect((await pull({ since: 9 })).reset).toBe(true);
      expect((await pull({ since: 1 })).reset).toBe(false);
      await resetSyncLog(getRootDb(), [home.householdId]);
      const page = await pull({ since: 1 });
      expect([page.reset, page.revision]).toEqual([true, 2]);
      expect((await pull({ since: 2 })).reset).toBe(false);
    });

    it("RF-NUC-161: un cursor de instantánea inventado, de otro ámbito o del futuro → 422, nunca un 500", async () => {
      const forged = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
      for (const cursor of ["basura", forged(["pets", 0, "a"]), forged(["lists", -1, "a"]), forged(["lists", 99, "a"]), forged(["lists", 0])]) {
        await expect(pull({ cursor }), cursor).rejects.toMatchObject({ status: 422, data: { field: "cursor" } });
      }
    });
  });

  describe("a quién llega", () => {
    it("RF-NUC-161: un cambio con destinatarios no deja rastro para los demás, ni el identificador, y su cursor avanza igual", async () => {
      world = new Map([["publica", null], ["privada", "otro"]]);
      await write("publica");
      await write("privada", { audience: ["otro"] });
      const page = await pull({ since: 0 });
      expect([page.revision, ids(page)]).toEqual([2, ["publica"]]);
      expect((await pull({ since: 2 })).changes).toEqual([]);
    });

    it("RF-NUC-161: lo que el proveedor no devuelve llega como retirada sin datos", async () => {
      world = new Map([["ajena", "otro"]]);
      await write("ajena");
      await write("borrada");
      expect((await pull({ since: 0 })).changes).toEqual([
        { entityType: "list", id: "ajena", op: "DELETE" },
        { entityType: "list", id: "borrada", op: "DELETE" },
      ]);
    });

    it("unionAudience: todo el hogar gana; si no, los de antes y los de después, sin repetir", () => {
      expect(unionAudience(null, ["a"])).toBeNull();
      expect(unionAudience(["a"], null)).toBeNull();
      expect(unionAudience(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
    });

    it("RF-NUC-161, RNF-NUC-01: los cambios de otro hogar no existen y no mueven la revisión de éste", async () => {
      const other = await createTestHousehold();
      created.push(other);
      const otherCtx = await contextOf(other);
      world = new Map([["de-otro", null]]);
      await otherCtx.db.transaction((tx) => recordChange(tx, otherCtx, ref("de-otro"), "UPSERT"));
      expect(await pull({ since: 0 })).toMatchObject({ revision: 0, changes: [] });
      expect(await pull({ since: 0 }, otherCtx)).toMatchObject({ revision: 1, changes: [{ id: "de-otro" }] });
    });

    it("RF-NUC-161 (volver a una versión anterior): un tipo que el servidor no conoce se omite, no llega como retirada", async () => {
      const since = (await pull()).revision;
      await ctx.db.transaction((tx) =>
        tx.insertInto("core_sync_change").values({ revision: since + 1, scope: "lists", entityType: "listSection", entityId: "futura", op: "UPSERT", createdAt: NOW }).execute().then(() => tx.allocateSyncRevisions(1)),
      );
      const page = await pull({ since });
      expect([page.reset, page.revision, page.changes]).toEqual([false, since + 1, []]);
    });

    it("RF-NUC-161: un ámbito desconocido, retirado de la instancia o sin acceso responde 404", async () => {
      await expect(pull({ scope: "pets" })).rejects.toMatchObject({ status: 404 });
      await expect(pullChanges({ ...ctx, canAccessModule: () => false }, { scope: "lists" })).rejects.toMatchObject({ status: 404 });
      configureSync({ providers: new Map([["lists", async () => fakeProvider]]), disabledModules: ["lists"] });
      await expect(pull()).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("purga y compactación (`core.sync.prune`)", () => {
    const later = new Date(NOW.getTime() + SYNC_RETENTION_MS + DAY);

    it("RF-NUC-161: pasados 90 días el cambio desaparece y un cursor anterior recibe una instantánea; uno que ya lo había leído, no", async () => {
      world = new Map([["vieja", null], ["nueva", null]]);
      await write("vieja");
      await write("nueva", { now: later });
      await pruneSyncLog({ now: later });
      expect(await stored()).toEqual(["nueva"]);
      expect((await pull({ since: 0 })).reset).toBe(true);
      const kept = await pull({ since: 1 });
      expect([kept.reset, ids(kept)]).toEqual([false, ["nueva"]]);
    });

    it("RF-NUC-161: un hogar sin cambios en 90 días no obliga a descargar nada a quien ya estaba al día", async () => {
      await write("a");
      await pruneSyncLog({ now: later });
      expect(await stored()).toEqual([]);
      expect(await pull({ since: 1 })).toMatchObject({ reset: false, changes: [], revision: 1 });
    });

    it("RF-NUC-161: se borra por revisión, aunque la hora de dos escrituras vaya al revés", async () => {
      await write("a", { now: later });
      await write("b", { now: NOW });
      await write("c", { now: later });
      await pruneSyncLog({ now: later });
      expect(await stored()).toEqual(["c"]);
      expect((await pull({ since: 1 })).reset).toBe(true);
      expect((await pull({ since: 2 })).reset).toBe(false);
    });

    it("RF-NUC-161: compactar quita los cambios sustituidos sin dejar sin su retirada a quien ya no ve la entidad", async () => {
      world = new Map([["lista", "otro"], ["repetida", null]]);
      for (let time = 0; time < 5; time += 1) await write("repetida");
      // Deja de ser del hogar (cambio para todos) y su dueño la edita dos veces (solo para él).
      await write("lista");
      await write("lista", { audience: ["otro"] });
      await write("lista", { audience: ["otro"] });
      expect((await pruneSyncLog({ now: NOW })).superseded).toBeGreaterThanOrEqual(5);
      expect(await stored()).toEqual(["repetida", "lista", "lista"]);
      const page = await pull({ since: 0 });
      expect(page.reset).toBe(false);
      expect(page.changes).toEqual([
        { entityType: "list", id: "repetida", op: "UPSERT", data: { id: "repetida" } },
        { entityType: "list", id: "lista", op: "DELETE" },
      ]);
    });
  });

  it("RF-NUC-161: el cliente acotado no puede cambiar ni borrar el registro (solo inserción)", async () => {
    await write("a");
    await expect(ctx.db.deleteFrom("core_sync_change").execute()).rejects.toThrow("solo inserción");
    await expect(ctx.db.updateTable("core_sync_change").set({ op: "DELETE" }).execute()).rejects.toThrow("solo inserción");
  });

  it("RF-NUC-161 (contención): escrituras simultáneas de filas distintas, con un bloqueo propio cada una, no se interbloquean", async () => {
    const keys = ["uno", "dos", "tres"];
    const work = (tx: TenantDb, index: number) => tx.lockKey(`prueba:${keys[index % keys.length]}`);
    await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        ctx.db.transaction(async (tx) => {
          await work(tx, index);
          await recordChanges(tx, ctx, [{ ref: ref(createId()), op: "UPSERT" }, { ref: ref(createId()), op: "UPSERT" }]);
        }),
      ),
    );
    expect((await stored()).length).toBe(120);
    expect((await pull({ since: 0 })).revision).toBe(120);
  });
});

describe.skipIf(!integrationDatabaseAvailable())("sincronización tras restaurar una copia (PostgreSQL)", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  beforeAll(async () => {
    database = await useFreshDatabase();
  }, 60_000);
  afterAll(async () => database.drop());

  it("RF-NUC-161, RF-NUC-131 (cursores): restaurar invalida todos los cursores, también con una copia anterior a la columna del suelo", async () => {
    configureSync({ providers: new Map([["lists", async () => fakeProvider]]), disabledModules: [] });
    const home = await createTestHousehold();
    const { ctx } = await loadHouseholdContext({ kind: "user", userId: home.userId, deviceId: null }, home.householdId, { descriptors, disabledModules: [], now: NOW });
    await ctx.db.transaction((tx) => recordChange(tx, ctx, ref("a"), "UPSERT"));
    await getPool().query(RESET_SYNC_AFTER_RESTORE);
    const page = await pullChanges(ctx, { scope: "lists", since: 1 });
    expect(page.reset).toBe(true);
    expect(page.revision).toBeGreaterThan(1_000_000);
    // Un cursor posterior a la copia, aunque el hogar siga escribiendo.
    await ctx.db.transaction((tx) => recordChanges(tx, ctx, [ref("b"), ref("c")].map((item) => ({ ref: item, op: "UPSERT" as const }))));
    expect((await pullChanges(ctx, { scope: "lists", since: 2 })).reset).toBe(true);

    // La MISMA copia otra vez: los cursores entregados entre las dos restauraciones tampoco valen.
    const between = (await pullChanges(ctx, { scope: "lists" })).revision;
    await getRootDb().updateTable("core_household").set({ syncRevision: 1, syncFloorRevision: 0 }).where("id", "=", home.householdId).execute();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await getPool().query(RESET_SYNC_AFTER_RESTORE);
    const again = await pullChanges(ctx, { scope: "lists", since: between });
    expect(again.reset).toBe(true);
    expect(again.revision).toBeGreaterThan(between);

    await getPool().query('ALTER TABLE "core_household" DROP COLUMN "syncFloorRevision"');
    await getPool().query(RESET_SYNC_AFTER_RESTORE);
    const row = await getRootDb().selectFrom("core_household").select("syncRevision").where("id", "=", home.householdId).executeTakeFirstOrThrow();
    expect(row.syncRevision).toBeGreaterThan(again.revision);
  });
});
