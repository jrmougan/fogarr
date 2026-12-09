// Utilidades de prueba del servidor (`@/core/testing`). Las factorías puras de dominio
// están en `@fogarr/core/testing`.
import type { HouseholdContextSource, LoadedHouseholdContext } from "@/core/households";
import { buildHouseholdContext } from "@/core/households";
import type { TenantDb } from "@/core/db";
import type { Actor } from "@/core/kernel";
import type { ModuleDescriptor, ModuleId } from "@fogarr/core/kernel";

export const TEST_NOW = new Date("2026-12-07T10:00:00.000Z");

export function makeActor(overrides: Partial<Actor> = {}): Actor {
  return { kind: "user", userId: "user_1", deviceId: null, ...overrides };
}

export function makeHouseholdSource(overrides: Partial<HouseholdContextSource> = {}): HouseholdContextSource {
  return {
    household: {
      id: "house_1",
      name: "Casa",
      type: "HOME",
      status: "ACTIVE",
      timezone: "Europe/Madrid",
      currency: "EUR",
      locale: "es",
      icon: null,
    },
    member: { id: "member_1", displayName: "Ana", role: "MEMBER", userId: "user_1" },
    modules: [
      { moduleId: "expenses", enabled: true },
      { moduleId: "lists", enabled: true },
      { moduleId: "pets", enabled: false },
    ],
    moduleAccess: [],
    ...overrides,
  };
}

/**
 * Contexto de hogar sin base de datos: `db` es un objeto vacío, o el que se pase (lo normal,
 * `tenantDb(createRecordingDb().db, "house_1")` para ver qué SQL sale). Contra PostgreSQL
 * real, `createTestHousehold()` de `@/core/testing/integration`.
 */
export function makeLoadedContext(
  descriptors: readonly ModuleDescriptor[],
  options: {
    source?: Partial<HouseholdContextSource>;
    actor?: Actor;
    db?: unknown;
    disabledModules?: readonly ModuleId[];
  } = {},
): LoadedHouseholdContext {
  const source = makeHouseholdSource(options.source);
  const ctx = buildHouseholdContext(source, {
    actor: options.actor ?? makeActor(),
    db: (options.db ?? {}) as TenantDb,
    now: TEST_NOW,
    descriptors,
    disabledModules: options.disabledModules ?? [],
  });
  return { ctx, source };
}

export { createRecordingDb, type RecordedQuery, type RecordingDb } from "./recording-db";
