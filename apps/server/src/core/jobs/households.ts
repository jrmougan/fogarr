import type { HouseholdStatus, HouseholdType, ModuleId } from "@fogarr/core/kernel";
import { tenantDb, type TenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { logger } from "@/core/kernel";

// Trabajos de hogar de los módulos (docs/decisiones/0012-trabajos-de-hogar.md). Un trabajo
// con `cron` es de la instancia: para hacer algo en cada hogar llama a `forEachHousehold`,
// que es el ÚNICO sitio que descubre hogares con el Kysely sin acotar y entrega a cada
// vuelta un cliente ya acotado a ese hogar.

/**
 * Lo que un trabajo recibe de cada hogar. NO es un `HouseholdContext`: no hay miembro, ni
 * rol, ni `can()`. El trabajo no pasa por `requirePermission` (nadie lo ha pedido: lo
 * ejecuta la instancia) y por eso solo puede hacer lo que su propio código hace con `db`,
 * que sigue acotado al hogar y falla en cerrado como el de cualquier servicio.
 */
export interface HouseholdJobScope {
  householdId: string;
  household: { id: string; type: HouseholdType; status: HouseholdStatus; timezone: string; currency: string };
  /** Cliente acotado al hogar. */
  db: TenantDb;
  /** Quién firma lo que el trabajo escriba: el sistema, sin miembro. Vale como origen de `emitFrom`. */
  actor: { kind: "system"; memberId: null };
  now: Date;
}

export interface ForEachHouseholdOptions {
  now: Date;
  /** Se comprueba entre hogar y hogar: al apagar, el trabajo deja los que faltan para la siguiente ejecución. */
  signal?: AbortSignal;
  /** Estados del hogar que se visitan. Por defecto, solo `ACTIVE`. */
  statuses?: readonly HouseholdStatus[];
}

export interface ForEachHouseholdResult {
  visited: number;
  failed: number;
}

let disabledModules: readonly ModuleId[] = [];

/** La llama `src/bootstrap.ts` una vez, con los módulos retirados de la instancia. */
export function configureHouseholdJobs(config: { disabledModules: readonly ModuleId[] }): void {
  disabledModules = config.disabledModules;
}

/**
 * Ejecuta `fn` una vez por cada hogar que tiene el módulo ACTIVO (y no retirado de la
 * instancia, RF-NUC-58) y está en uno de los estados pedidos; por defecto solo `ACTIVE`: un
 * hogar archivado o cerrado para liquidar no recibe escrituras de un trabajo. Uno a la espera de
 * borrarse (RF-NUC-28) no se visita nunca, se pida el estado que se pida.
 *
 * Los hogares van de uno en uno y cada uno falla por separado: el error de un hogar se
 * registra (solo su identificador, nunca datos) y no impide atender a los demás. Si alguno
 * falló, al terminar lanza para que la cola lo cuente como fallo y lo reintente: `fn` debe
 * ser idempotente.
 */
export async function forEachHousehold(moduleId: ModuleId, options: ForEachHouseholdOptions, fn: (scope: HouseholdJobScope) => Promise<void>): Promise<ForEachHouseholdResult> {
  const result: ForEachHouseholdResult = { visited: 0, failed: 0 };
  if (disabledModules.includes(moduleId)) return result;
  // Uso del Kysely sin acotar: descubrir en qué hogares hay que trabajar.
  const households = await getRootDb()
    .selectFrom("core_household as h")
    .innerJoin("core_household_module as hm", "hm.householdId", "h.id")
    .where("hm.moduleId", "=", moduleId)
    .where("hm.enabled", "=", true)
    .where("h.status", "in", [...(options.statuses ?? ["ACTIVE"])])
    .where("h.removalDueAt", "is", null)
    .select(["h.id", "h.type", "h.status", "h.timezone", "h.currency"])
    .orderBy("h.id")
    .execute();
  return visitHouseholds(moduleId, households, options, fn);
}

/**
 * Como `forEachHousehold`, para un trabajo del NÚCLEO: visita los hogares de los estados
 * pedidos, sin mirar qué módulos tienen. `label` identifica al trabajo en el registro. Los
 * módulos no la usan.
 */
export async function forEachCoreHousehold(label: string, options: ForEachHouseholdOptions, fn: (scope: HouseholdJobScope) => Promise<void>): Promise<ForEachHouseholdResult> {
  const households = await getRootDb()
    .selectFrom("core_household")
    .where("status", "in", [...(options.statuses ?? ["ACTIVE"])])
    .where("removalDueAt", "is", null)
    .select(["id", "type", "status", "timezone", "currency"])
    .orderBy("id")
    .execute();
  return visitHouseholds(label, households, options, fn);
}

async function visitHouseholds(
  label: string,
  households: readonly HouseholdJobScope["household"][],
  options: ForEachHouseholdOptions,
  fn: (scope: HouseholdJobScope) => Promise<void>,
): Promise<ForEachHouseholdResult> {
  const root = getRootDb();
  const result: ForEachHouseholdResult = { visited: 0, failed: 0 };
  for (const household of households) {
    if (options.signal?.aborted) break;
    try {
      // La lista se leyó al empezar: puede haberse cerrado para borrarse mientras se atendía a otros (RF-NUC-28).
      if (!(await root.selectFrom("core_household").select("id").where("id", "=", household.id).where("removalDueAt", "is", null).executeTakeFirst())) continue;
      result.visited += 1;
      await fn({ householdId: household.id, household, db: tenantDb(root, household.id), actor: { kind: "system", memberId: null }, now: options.now });
    } catch (error) {
      result.failed += 1;
      logger.error({ owner: label, householdId: household.id, err: error }, "trabajo de hogar fallido");
    }
  }
  if (result.failed > 0) throw new Error(`${label}: el trabajo falló en ${result.failed} de ${result.visited} hogares`);
  return result;
}
