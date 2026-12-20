import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { registry } from "@/modules/registry";
import { loadHouseholdContext } from "@/core/households";
import {
  createTestHousehold,
  integrationDatabaseAvailable,
  removeTestHouseholds,
  type TestHousehold,
} from "@/core/testing/integration";
import { sumInt } from "./aggregates";
import { keysetPage } from "./mapping";
import { disconnectRootDb, getRootDb } from "./root";
import { tableScope, tablesWithScope } from "./tables";
import { tenantDb, type TenantDb } from "./tenant";
import { TenantScopeError } from "./tenant-plugin";

// Prueba de integración contra PostgreSQL REAL (03-tenancy-y-seguridad.md, apartado 4):
// el cliente acotado no deja leer ni escribir datos de otro hogar, la base de datos rechaza
// referencias entre hogares y el contexto de hogar solo se concede a un miembro activo.
// Necesita DATABASE_URL; las migraciones las aplica la preparación global.

describe.skipIf(!integrationDatabaseAvailable())("aislamiento entre hogares (PostgreSQL)", () => {
  let a: TestHousehold;
  let b: TestHousehold;
  let dbA: TenantDb;
  let dbB: TenantDb;
  const listA = createId();
  const listB = createId();
  const itemB = createId();

  beforeAll(async () => {
    a = await createTestHousehold({ name: "Hogar A" });
    b = await createTestHousehold({ name: "Hogar B" });
    const root = getRootDb();
    dbA = tenantDb(root, a.householdId);
    dbB = tenantDb(root, b.householdId);
    await dbA.insertInto("lists_list").values({ id: listA, name: "Compra A" }).execute();
    await dbB.insertInto("lists_list").values({ id: listB, name: "Compra B" }).execute();
    await dbB.insertInto("lists_item").values({ id: itemB, listId: listB, name: "Leche" }).execute();
  });

  afterAll(async () => {
    if (a && b) await removeTestHouseholds([a, b]);
    await disconnectRootDb();
  });

  const rootList = (id: string) => getRootDb().selectFrom("lists_list").select(["name", "householdId"]).where("id", "=", id).executeTakeFirstOrThrow();

  it("las creaciones quedan en el hogar del cliente aunque los datos digan otra cosa", async () => {
    const forged = createId();
    await dbA
      .insertInto("lists_list")
      .values({ id: forged, name: "Intento de escribir en B", householdId: b.householdId } as never)
      .execute();
    expect((await rootList(forged)).householdId).toBe(a.householdId);
    expect((await rootList(listA)).householdId).toBe(a.householdId);
  });

  it("las lecturas solo ven el hogar propio", async () => {
    const names = (await dbA.selectFrom("lists_list").select("name").execute()).map((list) => list.name);
    expect(names).toContain("Compra A");
    expect(names).not.toContain("Compra B");
    expect(await dbA.selectFrom("lists_list").select("id").where("id", "=", listB).executeTakeFirst()).toBeUndefined();
    const visible = await dbA.selectFrom("lists_list").select("id").where("id", "in", [listA, listB]).execute();
    expect(visible.map((list) => list.id)).toEqual([listA]);
    // Un OR crudo tampoco abre la puerta.
    const all = await dbA
      .selectFrom("lists_list")
      .select("householdId")
      .where(sql<boolean>`${sql.ref("id")} = ${listB} or true`)
      .execute();
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((list) => list.householdId === a.householdId)).toBe(true);
  });

  it("uniones, subconsultas y agregados tampoco cruzan de hogar", async () => {
    // Unión externa hacia los elementos: los de B no aparecen aunque la condición los pida.
    const joined = await dbA
      .selectFrom("lists_list")
      .leftJoin("lists_item", (join) => join.onTrue())
      .select(["lists_list.id", "lists_item.id as itemId"])
      .execute();
    expect(joined.every((row) => row.itemId === null)).toBe(true);

    const nested = await dbB
      .selectFrom("lists_list")
      .select((eb) => [
        "lists_list.id",
        jsonArrayFrom(eb.selectFrom("lists_item").select("lists_item.name").whereRef("lists_item.listId", "=", "lists_list.id")).as("items"),
        eb.selectFrom("lists_item").select((inner) => inner.fn.countAll<number>().as("total")).as("total"),
      ])
      .where("lists_list.id", "=", listB)
      .executeTakeFirstOrThrow();
    expect(nested.items).toEqual([{ name: "Leche" }]);
    expect(nested.total).toBe(1);

    const counted = await dbA.selectFrom("lists_item").select((eb) => eb.fn.countAll<number>().as("total")).executeTakeFirstOrThrow();
    // `count(*)` es bigint: llega como número, no como cadena.
    expect(counted.total).toBe(0);
  });

  // Fuga reproducida en el estudio (docs/decisiones/0004, apartado 2.3).
  it("una subconsulta escrita como fragmento sql se rechaza antes de llegar a la base de datos", async () => {
    await expect(
      dbA
        .selectFrom("lists_list")
        .select(sql<number>`(select count(*) from "lists_item")`.as("total"))
        .execute(),
    ).rejects.toThrow(TenantScopeError);
    await expect(
      dbA
        .selectFrom("lists_list")
        .select("id")
        .where(sql<boolean>`exists (select 1 from lists_list l2 where l2.id = ${listB})`)
        .execute(),
    ).rejects.toThrow(TenantScopeError);
  });

  it("no se puede modificar ni borrar una fila de otro hogar", async () => {
    const updated = await dbA.updateTable("lists_list").set({ name: "pisada" }).where("id", "=", listB).executeTakeFirst();
    expect(updated.numUpdatedRows).toBe(0n);
    const loose = await dbA
      .updateTable("lists_item")
      .set({ name: "pisada" })
      .where(sql<boolean>`${sql.ref("id")} = ${itemB} or true`)
      .executeTakeFirst();
    expect(loose.numUpdatedRows).toBe(0n);
    const removed = await dbA.deleteFrom("lists_list").where("id", "=", listB).executeTakeFirst();
    expect(removed.numDeletedRows).toBe(0n);
    expect(await dbA.deleteFrom("lists_item").executeTakeFirst()).toMatchObject({ numDeletedRows: 0n });
    expect((await rootList(listB)).name).toBe("Compra B");
    expect(await dbB.selectFrom("lists_item").select("name").execute()).toEqual([{ name: "Leche" }]);
  });

  it("cambiar el hogar de una fila se rechaza en ejecución", async () => {
    await expect(
      dbA
        .updateTable("lists_list")
        .set({ householdId: b.householdId } as never)
        .where("id", "=", listA)
        .execute(),
    ).rejects.toThrow(TenantScopeError);
    expect((await rootList(listA)).householdId).toBe(a.householdId);
  });

  it("un upsert no pisa la fila de otro hogar", async () => {
    const result = await dbA
      .insertInto("lists_list")
      .values({ id: listB, name: "pisada" })
      .onConflict((conflict) => conflict.column("id").doUpdateSet({ name: "pisada" }))
      .executeTakeFirst();
    expect(result.numInsertedOrUpdatedRows).toBe(0n);
    expect(await rootList(listB)).toEqual({ name: "Compra B", householdId: b.householdId });
  });

  it("la base de datos rechaza referencias entre hogares (claves foráneas compuestas)", async () => {
    // Elemento del hogar A que apunta a una lista del hogar B: ni con el cliente acotado…
    await expect(dbA.insertInto("lists_item").values({ id: createId(), listId: listB, name: "colado" }).execute()).rejects.toThrow(
      /lists_item_householdId_listId_fkey|foreign key/,
    );
    // …ni con el cliente sin acotar.
    await expect(
      getRootDb().insertInto("lists_item").values({ id: createId(), householdId: a.householdId, listId: listB, name: "colado" }).execute(),
    ).rejects.toThrow(/foreign key/);
    // Un miembro de otro hogar tampoco puede ser dueño de una lista.
    await expect(dbA.updateTable("lists_list").set({ ownerMemberId: b.memberId, visibility: "PRIVATE" }).where("id", "=", listA).execute()).rejects.toThrow(
      /foreign key/,
    );
  });

  it("los catálogos muestran las filas de sistema y las del hogar, y solo se escriben las del hogar", async () => {
    const root = getRootDb();
    const systemId = `test_sys_${createId()}`;
    const ownId = createId();
    const otherId = createId();
    await root.insertInto("expenses_category").values({ id: systemId, key: `test_${systemId}`, hex: "#000000", icon: "x", emoji: "x", isSystem: true }).execute();
    try {
      await dbA.insertInto("expenses_category").values({ id: ownId, key: "propia", name: "De A", hex: "#111111", icon: "x", emoji: "x" }).execute();
      await dbB.insertInto("expenses_category").values({ id: otherId, key: "propia", name: "De B", hex: "#222222", icon: "x", emoji: "x" }).execute();
      const seen = await dbA.selectFrom("expenses_category").select("id").where("id", "in", [systemId, ownId, otherId]).execute();
      expect(seen.map((row) => row.id).sort()).toEqual([systemId, ownId].sort());

      const touched = await dbA.updateTable("expenses_category").set({ hex: "#ffffff" }).where("id", "in", [systemId, ownId, otherId]).executeTakeFirst();
      expect(touched.numUpdatedRows).toBe(1n);
      const removed = await dbA.deleteFrom("expenses_category").where("id", "in", [systemId, otherId]).executeTakeFirst();
      expect(removed.numDeletedRows).toBe(0n);
    } finally {
      await root.deleteFrom("expenses_category").where("id", "=", systemId).execute();
    }
  });

  it("`transaction()` confirma o deshace todo y sigue acotada", async () => {
    const kept = createId();
    const discarded = createId();
    await dbA.transaction(async (trx) => {
      await trx.insertInto("lists_list").values({ id: kept, name: "En transacción" }).execute();
      expect(await trx.selectFrom("lists_list").select("id").where("id", "=", listB).executeTakeFirst()).toBeUndefined();
    });
    await expect(
      dbA.transaction(async (trx) => {
        await trx.insertInto("lists_list").values({ id: discarded, name: "Se deshace" }).execute();
        throw new Error("fallo a propósito");
      }),
    ).rejects.toThrow("fallo a propósito");
    const found = await dbA.selectFrom("lists_list").select("id").where("id", "in", [kept, discarded]).execute();
    expect(found.map((row) => row.id)).toEqual([kept]);
  });

  it("fechas civiles, sumas y paginación por cursor", async () => {
    const ids = [createId(), createId(), createId()].sort();
    const dates = ["2026-03-01", "2026-03-02", "2026-03-02"];
    const category = { key: "pruebas", name: "Pruebas", hex: "#333333", icon: "x", emoji: "x" };
    const [categoryA, categoryB] = [createId(), createId()];
    await dbA.insertInto("expenses_category").values({ id: categoryA, ...category }).execute();
    await dbB.insertInto("expenses_category").values({ id: categoryB, ...category }).execute();
    const common = { currency: "EUR", splitStrategy: "EQUAL" as const, descriptionSearch: "gasto" };
    // Cada gasto con su parte, en la misma transacción: la base de datos exige al COMMIT que
    // las partes sumen el importe (docs/spec/02-gastos.md §4.4, invariante 1).
    await dbA.transaction(async (trx) => {
      await trx
        .insertInto("expenses_expense")
        .values(
          ids.map((id, index) => ({
            id,
            description: `Gasto ${index}`,
            amountCents: 1000 * (index + 1),
            date: dates[index] as string,
            categoryId: categoryA,
            paidByMemberId: a.memberId,
            createdByMemberId: a.memberId,
            ...common,
          })),
        )
        .execute();
      await trx
        .insertInto("expenses_split")
        .values(ids.map((id, index) => ({ id: createId(), expenseId: id, memberId: a.memberId, amountCents: 1000 * (index + 1) })))
        .execute();
    });
    const expenseB = createId();
    await dbB.transaction(async (trx) => {
      await trx
        .insertInto("expenses_expense")
        .values({ id: expenseB, description: "De B", amountCents: 999_999, date: "2026-03-02", categoryId: categoryB, paidByMemberId: b.memberId, createdByMemberId: b.memberId, ...common })
        .execute();
      await trx.insertInto("expenses_split").values({ id: createId(), expenseId: expenseB, memberId: b.memberId, amountCents: 999_999 }).execute();
    });

    // DATE llega como "YYYY-MM-DD", sin pasar por `Date` ni por la zona horaria del proceso.
    const first = await dbA.selectFrom("expenses_expense").select(["date", "amountCents"]).where("id", "=", ids[0] as string).executeTakeFirstOrThrow();
    expect(first).toEqual({ date: "2026-03-01", amountCents: 1000 });

    // `sum` de enteros: número, no cadena (el estudio reprodujo la cadena), y solo del hogar.
    const totals = await dbA
      .selectFrom("expenses_expense")
      .select((eb) => [sumInt(eb, "amountCents").as("total"), eb.fn.sum("amountCents").as("raw")])
      .executeTakeFirstOrThrow();
    expect(totals.total).toBe(6000);
    expect(typeof totals.raw).toBe("number");
    const empty = await dbA.selectFrom("expenses_expense").select((eb) => sumInt(eb, "amountCents").as("total")).where("id", "=", "no-existe").executeTakeFirstOrThrow();
    expect(empty.total).toBe(0);
    // Con `numeric` (aquí forzado) el valor llega como cadena exacta: nunca un float silencioso.
    const numeric = await dbA.selectFrom("expenses_expense").select((eb) => eb.cast<string>(eb.fn.sum("amountCents"), "numeric").as("total")).executeTakeFirstOrThrow();
    expect(numeric.total).toBe("6000");

    const page = (cursor?: string) =>
      keysetPage(dbA.selectFrom("expenses_expense").select(["id", "date"]), {
        table: "expenses_expense",
        orderBy: [
          { column: "date", direction: "desc" },
          { column: "id", direction: "desc" },
        ],
        query: { limit: 2, cursor },
      }).execute();
    const one = await page();
    expect(one.map((row) => row.id)).toEqual([ids[2], ids[1], ids[0]]);
    const two = await page(ids[1]);
    expect(two.map((row) => row.id)).toEqual([ids[0]]);
    // El cursor de otro hogar no sitúa nada: página vacía.
    const foreign = await getRootDb().selectFrom("expenses_expense").select("id").where("householdId", "=", b.householdId).executeTakeFirstOrThrow();
    expect(await page(foreign.id)).toEqual([]);
  });

  // El plugin contra el esquema REAL: todas las tablas de hogar y los catálogos se pueden leer
  // acotados, y ninguna fila que devuelvan es de otro hogar.
  it("todas las tablas de hogar del esquema real se leen acotadas", async () => {
    const loose = dbA as unknown as { selectFrom(table: string): { select(column: string): { execute(): Promise<Array<{ householdId: string | null }>> } } };
    const tables = [...tablesWithScope("tenant"), ...tablesWithScope("catalog")];
    expect(tables.length).toBeGreaterThan(15);
    for (const table of tables) {
      const rows = await loose.selectFrom(table).select("householdId").execute();
      expect(rows.every((row) => row.householdId === a.householdId || (row.householdId === null && tableScope(table) === "catalog")), table).toBe(true);
    }
    for (const table of tablesWithScope("global")) {
      await expect(loose.selectFrom(table).select("id").execute(), table).rejects.toThrow(TenantScopeError);
    }
  });

  it("`for update` bloquea las filas del hogar a través del origen acotado", async () => {
    await dbA.transaction(async (trx) => {
      const locked = await trx.selectFrom("lists_list").select("id").where("id", "in", [listA, listB]).forUpdate().execute();
      expect(locked.map((row) => row.id)).toEqual([listA]);
    });
  });

  it("`lockKey` serializa la misma clave en el mismo hogar, no entre hogares, y solo vale dentro de una transacción", async () => {
    await expect(dbA.lockKey("prueba")).rejects.toThrow(/transacción/);
    const order: string[] = [];
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    let ready: () => void = () => undefined;
    const locked = new Promise<void>((resolve) => (ready = resolve));
    const first = dbA.transaction(async (trx) => {
      await trx.lockKey("prueba");
      ready();
      await released;
      order.push("primera");
    });
    await locked;
    // Otro hogar con la misma clave no espera.
    await dbB.transaction(async (trx) => {
      await trx.lockKey("prueba");
      order.push("otro hogar");
    });
    // El mismo hogar sí: termina después de la primera.
    const second = dbA.transaction(async (trx) => {
      await trx.lockKey("prueba");
      order.push("segunda");
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(order).toEqual(["otro hogar"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["otro hogar", "primera", "segunda"]);
  });

  it("`savepoint` deshace solo lo suyo si falla, también anidado, y solo vale dentro de una transacción", async () => {
    await expect(dbA.savepoint(async () => undefined)).rejects.toThrow(/transacción/);
    const ids = { before: createId(), kept: createId(), outer: createId(), inner: createId(), after: createId() };
    const add = (trx: TenantDb, id: string) => trx.insertInto("lists_list").values({ id, name: "Punto de guardado" }).execute();
    await dbA.transaction(async (trx) => {
      await add(trx, ids.before);
      expect(await trx.savepoint(async () => (await add(trx, ids.kept), "valor"))).toBe("valor");
      await trx.savepoint(async () => {
        await add(trx, ids.outer);
        await expect(
          trx.savepoint(async () => {
            await add(trx, ids.inner);
            // Un error de la base de datos deja abortada la transacción hasta volver al punto.
            await add(trx, ids.inner);
          }),
        ).rejects.toMatchObject({ code: "23505" });
      });
      const failure = new Error("rechazo");
      await expect(trx.savepoint(async () => (await trx.deleteFrom("lists_list").where("id", "=", ids.before).execute(), Promise.reject(failure)))).rejects.toBe(failure);
      await add(trx, ids.after);
    });
    const rows = await dbA.selectFrom("lists_list").select("id").where("id", "in", Object.values(ids)).execute();
    expect(rows.map((row) => row.id).sort()).toEqual([ids.before, ids.kept, ids.outer, ids.after].sort());
  });

  it("el contexto de hogar solo se concede a un miembro activo (404 en otro caso)", async () => {
    const actorA = { kind: "user", userId: a.userId, deviceId: null } as const;
    const scope = { descriptors: registry.descriptors, disabledModules: [] };
    const loaded = await loadHouseholdContext(actorA, a.householdId, scope);
    expect(loaded.ctx.householdId).toBe(a.householdId);
    expect(loaded.ctx.member.id).toBe(a.memberId);
    expect(loaded.ctx.can("core.household.delete")).toBe(true);
    // El contexto lleva un cliente ya acotado.
    const lists = await loaded.ctx.db.selectFrom("lists_list").select("householdId").execute();
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((list) => list.householdId === a.householdId)).toBe(true);
    expect(await loaded.ctx.db.selectFrom("core_household").select("id").execute()).toEqual([{ id: a.householdId }]);

    // Un hogar ajeno y uno inexistente responden igual: no se revela que existe.
    await expect(loadHouseholdContext(actorA, b.householdId, scope)).rejects.toBeInstanceOf(NotFoundError);
    await expect(loadHouseholdContext(actorA, "no-existe", scope)).rejects.toBeInstanceOf(NotFoundError);

    // Quien ha salido del hogar pierde el acceso en la siguiente petición.
    await getRootDb().updateTable("core_member").set({ status: "LEFT", leftAt: new Date() }).where("id", "=", a.memberId).execute();
    await expect(loadHouseholdContext(actorA, a.householdId, scope)).rejects.toBeInstanceOf(NotFoundError);
  });
});
