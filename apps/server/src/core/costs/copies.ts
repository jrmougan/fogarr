import type { EntityRef } from "@fogarr/core/kernel";
import type { TenantDb } from "@/core/db";
import { defineJob, forEachHousehold } from "@/core/jobs";
import { logger, type CostCopies, type EventHandler } from "@/core/kernel";
import { costsConfig } from "./config";

// La copia del importe que cada módulo guarda en su registro (`providers.costCopies`) sigue al coste
// (RF-NUC-128). El coste manda siempre: el módulo cambia los dos en la misma transacción y Gastos solo
// cambia el coste. Tres caminos, con la misma regla:
//
//  - con el módulo activo, el evento `core.cost.updated` (`followCostUpdated`);
//  - al REACTIVARLO en un hogar, que no recibió esos eventos (lo llama `setModuleEnabled`);
//  - cada día (`core.costs.sync`), lo que se perdiera por cualquier otra vía: un módulo que estuvo
//    retirado de la instancia, una entrega que agotó sus reintentos.
//
// El coste se lee con el registro YA BLOQUEADO, y el módulo confirma registro y coste a la vez: así
// nunca se pisa un cambio posterior. No se toca `updatedAt`: nadie ha editado el registro.
// Un gasto borrado no cambia nada: su coste conserva el último importe (`DETACHED`).

const PAGE = 500;

async function copiesOf(moduleId: string): Promise<CostCopies | null> {
  return (await costsConfig().copies(moduleId)?.()) ?? null;
}

/** Iguala un registro con su coste. `false` si ya cuadraba, no existe o el módulo borró su coste. */
async function syncOne(db: TenantDb, copies: CostCopies, source: EntityRef): Promise<boolean> {
  const copy = Object.hasOwn(copies, source.entityType) ? copies[source.entityType] : undefined;
  if (!copy) return false;
  return db.transaction(async (tx) => {
    const [row] = await copy.read(tx, [source.entityId], { lock: true });
    if (!row) return false;
    const cost = await tx
      .selectFrom("core_cost")
      .select("amountCents")
      .where("sourceModule", "=", source.moduleId)
      .where("sourceType", "=", source.entityType)
      .where("sourceId", "=", source.entityId)
      .executeTakeFirst();
    if (!cost || cost.amountCents === row.amountCents) return false;
    await copy.write(tx, row.id, cost.amountCents);
    return true;
  });
}

/** Suscriptor de `core.cost.updated` de un módulo con copias. La entrega no tiene orden: vale el coste de AHORA, no el del evento. */
export const followCostUpdated =
  (moduleId: string): EventHandler =>
  async ({ db, payload }) => {
    const { source } = payload as { source: EntityRef };
    const copies = source.moduleId === moduleId ? await copiesOf(moduleId) : null;
    if (copies) await syncOne(db, copies, source);
  };

/** Iguala en un hogar todos los registros de un módulo con sus costes. Idempotente. Devuelve cuántos ha cambiado. */
export async function syncCostCopies(db: TenantDb, moduleId: string): Promise<number> {
  const copies = await copiesOf(moduleId);
  if (!copies) return 0;
  let changed = 0;
  let after = "";
  for (;;) {
    const costs = await db.selectFrom("core_cost").select(["id", "sourceType", "sourceId", "amountCents"]).where("sourceModule", "=", moduleId).where("id", ">", after).orderBy("id").limit(PAGE).execute();
    for (const [entityType, copy] of Object.entries(copies)) {
      const wanted = new Map(costs.filter((cost) => cost.sourceType === entityType).map((cost) => [cost.sourceId, cost.amountCents]));
      if (wanted.size === 0) continue;
      // Primero sin bloquear: casi siempre cuadra todo.
      for (const row of await copy.read(db, [...wanted.keys()], { lock: false })) {
        if (row.amountCents !== wanted.get(row.id) && (await syncOne(db, copies, { moduleId, entityType, entityId: row.id } as EntityRef))) changed += 1;
      }
    }
    const last = costs.at(-1);
    if (!last || costs.length < PAGE) return changed;
    after = last.id;
  }
}

/** Trabajo `core.costs.sync`: cada día, a las 04:15. Cada módulo falla por separado. */
export const syncCostCopiesJob = defineJob({
  name: "core.costs.sync",
  cron: "15 4 * * *",
  handler: async () => async (_payload, run) => {
    const { descriptors, copies } = costsConfig();
    let changed = 0;
    const failed: unknown[] = [];
    for (const { id } of descriptors) {
      if (!copies(id)) continue;
      try {
        await forEachHousehold(id, { now: run.now, statuses: ["ACTIVE", "SETTLING"], ...(run.signal ? { signal: run.signal } : {}) }, async ({ db }) => {
          changed += await syncCostCopies(db, id);
        });
      } catch (error) {
        failed.push(error);
      }
    }
    if (changed > 0) logger.info({ job: "core.costs.sync", changed }, "importes de registros igualados con sus costes");
    if (failed.length > 0) throw failed[0];
  },
});
