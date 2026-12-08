import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundError } from "@fogarr/core/kernel";
import { registry } from "@/modules/registry";
import { loadHouseholdContext } from "@/core/households";
import {
  createTestHousehold,
  integrationDatabaseAvailable,
  removeTestHouseholds,
  type TestHousehold,
} from "@/core/testing/integration";
import { getRootDb } from "./root";
import { tenantDb } from "./tenant";

// Prueba de integración contra PostgreSQL REAL (03-tenancy-y-seguridad.md, apartado 4):
// el cliente acotado no deja leer ni escribir datos de otro hogar, y el contexto de hogar
// solo se concede a un miembro activo. Necesita DATABASE_URL y las migraciones aplicadas.

describe.skipIf(!integrationDatabaseAvailable())("aislamiento entre hogares (PostgreSQL)", () => {
  let a: TestHousehold;
  let b: TestHousehold;
  let listA: string;
  let listB: string;

  beforeAll(async () => {
    a = await createTestHousehold({ name: "Hogar A" });
    b = await createTestHousehold({ name: "Hogar B" });
    const root = getRootDb();
    listA = (await tenantDb(root, a.householdId).list.create({ data: { name: "Compra A" } as never })).id;
    listB = (await tenantDb(root, b.householdId).list.create({ data: { name: "Compra B" } as never })).id;
  });

  afterAll(async () => {
    if (a && b) await removeTestHouseholds([a, b]);
    await getRootDb().$disconnect();
  });

  it("las creaciones quedan en el hogar del cliente aunque los datos digan otra cosa", async () => {
    const root = getRootDb();
    const forged = await tenantDb(root, a.householdId).list.create({
      data: { name: "Intento de escribir en B", householdId: b.householdId },
    });
    expect(forged.householdId).toBe(a.householdId);
    expect((await root.list.findUniqueOrThrow({ where: { id: listA } })).householdId).toBe(a.householdId);
  });

  it("las lecturas solo ven el hogar propio", async () => {
    const dbA = tenantDb(getRootDb(), a.householdId);
    const names = (await dbA.list.findMany()).map((list) => list.name);
    expect(names).toContain("Compra A");
    expect(names).not.toContain("Compra B");
    expect(await dbA.list.findUnique({ where: { id: listB } })).toBeNull();
    expect(await dbA.list.findFirst({ where: { id: listB } })).toBeNull();
    expect(await dbA.list.count({ where: { id: { in: [listA, listB] } } })).toBe(1);
  });

  it("no se puede modificar ni borrar una fila de otro hogar", async () => {
    const root = getRootDb();
    const dbA = tenantDb(root, a.householdId);
    await expect(dbA.list.update({ where: { id: listB }, data: { name: "pisada" } })).rejects.toThrow();
    await expect(dbA.list.delete({ where: { id: listB } })).rejects.toThrow();
    expect((await dbA.list.updateMany({ where: { id: listB }, data: { name: "pisada" } })).count).toBe(0);
    expect((await dbA.list.deleteMany({ where: { id: listB } })).count).toBe(0);
    expect((await root.list.findUniqueOrThrow({ where: { id: listB } })).name).toBe("Compra B");
  });

  it("los elementos tampoco cruzan de hogar", async () => {
    const root = getRootDb();
    await tenantDb(root, b.householdId).listItem.create({ data: { listId: listB, name: "Leche" } as never });
    expect(await tenantDb(root, a.householdId).listItem.count()).toBe(0);
    expect(await tenantDb(root, b.householdId).listItem.count()).toBe(1);
  });

  it("el contexto de hogar solo se concede a un miembro activo (404 en otro caso)", async () => {
    const actorA = { kind: "user", userId: a.userId, deviceId: null } as const;
    const scope = { descriptors: registry.descriptors, disabledModules: [] };
    const loaded = await loadHouseholdContext(actorA, a.householdId, scope);
    expect(loaded.ctx.householdId).toBe(a.householdId);
    expect(loaded.ctx.member.id).toBe(a.memberId);
    expect(loaded.ctx.can("core.household.delete")).toBe(true);
    // El contexto lleva un cliente ya acotado.
    expect((await loaded.ctx.db.list.findMany()).every((list) => list.householdId === a.householdId)).toBe(true);

    // Un hogar ajeno y uno inexistente responden igual: no se revela que existe.
    await expect(loadHouseholdContext(actorA, b.householdId, scope)).rejects.toBeInstanceOf(NotFoundError);
    await expect(loadHouseholdContext(actorA, "no-existe", scope)).rejects.toBeInstanceOf(NotFoundError);

    // Quien ha salido del hogar pierde el acceso en la siguiente petición.
    await getRootDb().member.update({ where: { id: a.memberId }, data: { status: "LEFT", leftAt: new Date() } });
    await expect(loadHouseholdContext(actorA, a.householdId, scope)).rejects.toBeInstanceOf(NotFoundError);
  });
});
