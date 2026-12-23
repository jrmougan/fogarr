import { ForbiddenError, NotFoundError, ValidationError } from "@fogarr/core/kernel";
import { tenantDb } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import type { Actor, HouseholdContext } from "@/core/kernel";
import type { LoadedHouseholdContext } from "./context";

// Operaciones que tocan DOS hogares del mismo actor (docs/spec/02-gastos.md, RF-GAS-08): un módulo
// recibe un `HouseholdContext` por hogar, cada uno con su pertenencia y sus permisos, y los dos
// escriben en UNA transacción. Es el único sitio que abre una que cruza hogares.

type LoadContext = (actor: Actor, householdId: string, now: Date) => Promise<LoadedHouseholdContext>;

let loadContext: LoadContext | null = null;

/** La conecta el arranque: la MISMA carga de contexto que usan la API y MCP. */
export function configureCrossHousehold(load: LoadContext): void {
  loadContext = load;
}

/**
 * Contexto de OTRO hogar de quien hace la petición. Un hogar ajeno, inexistente o fuera del alcance de
 * su clave de API responde 404, igual que si lo hubiera pedido por la URL.
 */
export async function loadOwnHousehold(ctx: HouseholdContext, householdId: string): Promise<HouseholdContext> {
  if (!loadContext) throw new Error("configureCrossHousehold no se ha llamado");
  return (await loadContext(ctx.actor, householdId, ctx.now)).ctx;
}

/**
 * Ejecuta `run` con los dos contextos dentro de una única transacción: o se confirma todo en los dos
 * hogares o nada. Cada `db` sigue acotada a SU hogar. Exige el mismo usuario y dos hogares distintos; no
 * comprueba permisos (los pide el servicio en cada contexto). No se anida en otra transacción.
 */
export async function inBothHouseholds<T>(source: HouseholdContext, target: HouseholdContext, run: (source: HouseholdContext, target: HouseholdContext) => Promise<T>): Promise<T> {
  if (!source.actor.userId || source.actor.kind !== target.actor.kind || source.actor.userId !== target.actor.userId) {
    throw new ForbiddenError("Los dos hogares deben ser del mismo actor");
  }
  if (source.member.userId !== source.actor.userId || target.member.userId !== target.actor.userId) throw new NotFoundError("Hogar no encontrado");
  if (source.householdId === target.householdId) throw new ValidationError("Los dos hogares son el mismo");
  return getRootDb()
    .transaction()
    .execute((trx) => run({ ...source, db: tenantDb(trx, source.householdId) }, { ...target, db: tenantDb(trx, target.householdId) }));
}
