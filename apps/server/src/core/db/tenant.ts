import { PrismaClient } from "@/generated/prisma/client";
import { CATALOG_MODELS, TENANT_MODELS } from "./tenant-models";

type Args = Record<string, unknown>;

const WHERE_MANY = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "count",
  "aggregate",
  "groupBy",
  "updateMany",
  "updateManyAndReturn",
  "deleteMany",
]);
const WHERE_UNIQUE = new Set(["findUnique", "findUniqueOrThrow", "update", "delete"]);
const READS = new Set(["findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "count", "aggregate", "groupBy"]);

function withHousehold(data: unknown, householdId: string): unknown {
  if (Array.isArray(data)) return data.map((item) => withHousehold(item, householdId));
  return { ...(data as Args), householdId };
}

/**
 * Inyecta el hogar en los argumentos de una operación Prisma: filtro en `where` de
 * lecturas, actualizaciones y borrados, y valor en `create` / `createMany` / `upsert`.
 * Función pura (probada en `tenant.test.ts`); `tenantDb()` la aplica a toda consulta.
 *
 * Con `ctx.db` las creaciones se escriben con los identificadores escalares
 * (`householdId`, `listId`…), no con `connect`.
 */
export function scopeArgs(model: string, operation: string, args: Args | undefined, householdId: string): Args {
  const input: Args = { ...args };
  const isCatalog = CATALOG_MODELS.has(model);
  if (!TENANT_MODELS.has(model) && !isCatalog) return input;

  // Catálogos: las lecturas ven sistema + hogar; las escrituras, solo el hogar.
  const scope: Args =
    isCatalog && READS.has(operation) ? { OR: [{ householdId }, { householdId: null }] } : { householdId };

  if (WHERE_MANY.has(operation)) {
    input["where"] = input["where"] ? { AND: [input["where"], scope] } : scope;
  } else if (WHERE_UNIQUE.has(operation)) {
    input["where"] = { ...(input["where"] as Args | undefined), ...scope };
  } else if (operation === "create") {
    input["data"] = withHousehold(input["data"], householdId);
  } else if (operation === "createMany" || operation === "createManyAndReturn") {
    input["data"] = withHousehold(input["data"], householdId);
  } else if (operation === "upsert") {
    input["where"] = { ...(input["where"] as Args | undefined), householdId };
    input["create"] = withHousehold(input["create"], householdId);
  } else {
    // Operación desconocida sobre un modelo de hogar: mejor fallar que filtrar de menos.
    throw new Error(`tenantDb: operación no soportada sobre ${model}: ${operation}`);
  }
  return input;
}

/**
 * Cliente Prisma acotado a un hogar (`ctx.db`). Los servicios y repositorios de módulo
 * usan SOLO este cliente. `$queryRaw` no pasa por aquí: exige filtrar por `householdId`
 * a mano y se revisa en cada PR.
 */
export function tenantDb(root: PrismaClient, householdId: string) {
  return root.$extends({
    name: "tenant",
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          return query(scopeArgs(model, operation, args as Args, householdId) as typeof args);
        },
      },
    },
  });
}

export type TenantDb = ReturnType<typeof tenantDb>;
