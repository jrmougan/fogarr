import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import {
  createTestHousehold,
  integrationDatabaseAvailable,
  removeTestHouseholds,
  type TestHousehold,
} from "@/core/testing/integration";
import { allExpectedPolicies, RLS_HOUSEHOLD_SETTING } from "./rls";
import { disconnectRootDb, getRootDb } from "./root";
import { tablesWithScope } from "./tables";
import { tenantDb } from "./tenant";

// Políticas RLS contra PostgreSQL REAL (03-tenancy-y-seguridad.md, apartado 4): están en el
// catálogo, están INACTIVAS con el rol único y, si un día se activan con un rol que no sea
// el propietario, hacen lo que dicen. La prueba de activación ocurre entera dentro de una
// transacción que se deshace: no deja ni el rol ni RLS activado.

class Rollback extends Error {}

describe.skipIf(!integrationDatabaseAvailable())("políticas RLS de las tablas de hogar (PostgreSQL)", () => {
  let a: TestHousehold;
  let b: TestHousehold;
  const listA = createId();
  const listB = createId();
  const systemCategory = `test_sys_${createId()}`;
  const categoryB = createId();

  beforeAll(async () => {
    a = await createTestHousehold({ name: "RLS A" });
    b = await createTestHousehold({ name: "RLS B" });
    const root = getRootDb();
    await tenantDb(root, a.householdId).insertInto("lists_list").values({ id: listA, name: "Lista de A" }).execute();
    await tenantDb(root, b.householdId).insertInto("lists_list").values({ id: listB, name: "Lista de B" }).execute();
    const category = { hex: "#000000", icon: "x", emoji: "x" };
    await root.insertInto("expenses_category").values({ id: systemCategory, key: systemCategory, isSystem: true, ...category }).execute();
    await tenantDb(root, b.householdId).insertInto("expenses_category").values({ id: categoryB, key: "rls", name: "De B", ...category }).execute();
  });

  afterAll(async () => {
    await getRootDb().deleteFrom("expenses_category").where("id", "=", systemCategory).execute();
    if (a && b) await removeTestHouseholds([a, b]);
    await disconnectRootDb();
  });

  it("toda tabla `tenant` o `catalog` tiene exactamente sus políticas en el catálogo", async () => {
    const { rows } = await sql<{ tablename: string; policyname: string; cmd: string }>`
      select tablename, policyname, cmd from pg_policies where schemaname = current_schema()
    `.execute(getRootDb());
    const found = rows.map((row) => `${row.tablename}.${row.policyname}:${row.cmd}`).sort();
    const expected = allExpectedPolicies().map((policy) => `${policy.table}.${policy.name}:${policy.command}`).sort();
    expect(found).toEqual(expected);
    const covered = new Set(rows.map((row) => row.tablename));
    for (const table of [...tablesWithScope("tenant"), ...tablesWithScope("catalog")]) {
      expect(covered.has(table), `${table}: tabla de hogar sin política RLS`).toBe(true);
    }
  });

  it("están inactivas: ninguna tabla tiene RLS activado ni forzado y el rol único lo ve todo", async () => {
    const { rows } = await sql<{ relname: string }>`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = current_schema() and c.relkind = 'r' and (c.relrowsecurity or c.relforcerowsecurity)
    `.execute(getRootDb());
    expect(rows).toEqual([]);
    const seen = await getRootDb().selectFrom("lists_list").select("id").where("id", "in", [listA, listB]).execute();
    expect(seen).toHaveLength(2);
  });

  it("activadas con un rol que no es el propietario, solo dejan ver y escribir el hogar de la sesión", async (context) => {
    const root = getRootDb();
    const me = await sql<{ can: boolean }>`
      select (rolsuper or rolcreaterole) as can from pg_roles where rolname = current_user
    `.execute(root);
    if (!me.rows[0]?.can) return context.skip(); // sin permiso para crear un rol de prueba

    const role = `fogarr_rls_test_${createId()}`;
    await root
      .transaction()
      .execute(async (trx) => {
        await sql`create role ${sql.id(role)}`.execute(trx);
        for (const table of ["lists_list", "expenses_category"]) {
          await sql`alter table ${sql.id(table)} enable row level security`.execute(trx);
          await sql`grant select, insert, update, delete on ${sql.id(table)} to ${sql.id(role)}`.execute(trx);
        }
        await sql`set local role ${sql.id(role)}`.execute(trx);
        const lists = () => trx.selectFrom("lists_list").select("id").where("id", "in", [listA, listB]).execute();

        // Sin la variable de sesión: ni una fila (falla en cerrado).
        expect(await lists()).toEqual([]);

        await sql`select set_config(${RLS_HOUSEHOLD_SETTING}, ${a.householdId}, true)`.execute(trx);
        expect((await lists()).map((row) => row.id)).toEqual([listA]);
        // No puede tocar ni borrar la fila de B, ni escribir una fila en B.
        expect((await trx.updateTable("lists_list").set({ name: "pisada" }).where("id", "=", listB).executeTakeFirst()).numUpdatedRows).toBe(0n);
        expect((await trx.deleteFrom("lists_list").where("id", "=", listB).executeTakeFirst()).numDeletedRows).toBe(0n);
        await sql`savepoint antes`.execute(trx);
        await expect(
          trx.insertInto("lists_list").values({ id: createId(), householdId: b.householdId, name: "colada" }).execute(),
        ).rejects.toThrow(/row-level security/);
        await sql`rollback to savepoint antes`.execute(trx);

        // Catálogo: ve las filas de sistema y no las de B; las de sistema no se modifican.
        const categories = await trx.selectFrom("expenses_category").select("id").where("id", "in", [systemCategory, categoryB]).execute();
        expect(categories.map((row) => row.id)).toEqual([systemCategory]);
        const touched = await trx.updateTable("expenses_category").set({ hex: "#ffffff" }).where("id", "in", [systemCategory, categoryB]).executeTakeFirst();
        expect(touched.numUpdatedRows).toBe(0n);
        const removed = await trx.deleteFrom("expenses_category").where("id", "in", [systemCategory, categoryB]).executeTakeFirst();
        expect(removed.numDeletedRows).toBe(0n);
        throw new Rollback();
      })
      .catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error;
      });

    // Nada de lo anterior ha quedado: ni el rol ni RLS activado.
    const left = await sql<{ n: number }>`select count(*) as n from pg_roles where rolname = ${role}`.execute(root);
    expect(left.rows[0]?.n).toBe(0);
    expect(await root.selectFrom("lists_list").select("id").where("id", "in", [listA, listB]).execute()).toHaveLength(2);
  });
});
