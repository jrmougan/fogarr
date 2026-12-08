// Utilidades de las pruebas de INTEGRACIÓN (`*.int.test.ts`): PostgreSQL real.
// Se ejecutan con `pnpm test:int` y necesitan DATABASE_URL apuntando a una base de datos
// con las migraciones aplicadas (`pnpm db:deploy`). No se reexportan desde
// `@/core/testing` para que las pruebas unitarias no carguen Prisma.
import { randomUUID } from "node:crypto";
import type { HouseholdType, MemberRole } from "@fogarr/core/kernel";
import { getRootDb } from "@/core/db/root";
import { getDatabaseUrl } from "@/core/config";

/**
 * ¿Hay base de datos para las pruebas de integración? En local, sin DATABASE_URL, las
 * pruebas se saltan; en CI su ausencia es un error (no deben saltarse en silencio).
 */
export function integrationDatabaseAvailable(env: Record<string, string | undefined> = process.env): boolean {
  if (getDatabaseUrl(env)) return true;
  if (env["CI"]) throw new Error("Las pruebas de integración necesitan DATABASE_URL en CI");
  return false;
}

export interface TestHousehold {
  householdId: string;
  userId: string;
  memberId: string;
}

/** Crea un hogar real con un usuario y su miembro. Los identificadores son únicos por ejecución. */
export async function createTestHousehold(
  options: {
    name?: string;
    type?: HouseholdType;
    role?: MemberRole;
    modules?: readonly string[];
  } = {},
): Promise<TestHousehold> {
  const root = getRootDb();
  const suffix = randomUUID();
  const user = await root.user.create({ data: { name: `Prueba ${suffix}`, email: `prueba-${suffix}@fogarr.test` } });
  const household = await root.household.create({
    data: {
      name: options.name ?? `Hogar ${suffix}`,
      type: options.type ?? "HOME",
      timezone: "Europe/Madrid",
      createdByUserId: user.id,
      modules: {
        create: (options.modules ?? ["expenses", "lists"]).map((moduleId) => ({ moduleId, enabled: true })),
      },
    },
  });
  const member = await root.member.create({
    data: { householdId: household.id, userId: user.id, displayName: "Prueba", role: options.role ?? "OWNER" },
  });
  return { householdId: household.id, userId: user.id, memberId: member.id };
}

/** Borra lo creado por `createTestHousehold` (los datos del hogar caen en cascada). */
export async function removeTestHouseholds(households: readonly TestHousehold[]): Promise<void> {
  const root = getRootDb();
  await root.household.deleteMany({ where: { id: { in: households.map((item) => item.householdId) } } });
  await root.user.deleteMany({ where: { id: { in: households.map((item) => item.userId) } } });
}
