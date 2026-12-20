import type { SyncPage, SyncPullInput } from "@fogarr/core/contract";
import { SYNC_PAGE_MAX } from "@fogarr/core/contract";
import { isModuleId, NotFoundError } from "@fogarr/core/kernel";
import { sql } from "kysely";
import type { HouseholdContext, SyncEntity, SyncProvider } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { isScopeDisabled, SyncError, syncProviderOf } from "./config";
import { decodeSnapshotCursor, encodeSnapshotCursor, invalidCursor, type SnapshotCursor } from "./cursor";

const keyOf = (entityType: string, id: string) => `${entityType}\u0000${id}`;

const upsertOf = (entity: SyncEntity): SyncPage["changes"][number] => ({ entityType: entity.entityType, id: entity.id, op: "UPSERT", data: entity.data });

/**
 * `GET …/sync` (RF-NUC-161): lo que ha cambiado en un ámbito desde una revisión, tal como lo ve
 * ESTE miembro ahora. Cada página se lee en una sola instantánea de la base de datos: la
 * revisión que se devuelve y las entidades que la acompañan son del mismo instante.
 *
 *  - El registro solo dice QUÉ ha cambiado. El contenido se carga en el momento con la
 *    visibilidad del módulo: lo que el miembro no ve, o ya no existe, llega como `DELETE` sin
 *    datos. Nunca se sirve una versión antigua.
 *  - Sin cursor, o con uno que el registro no puede poner al día (por debajo de lo conservado o
 *    de cuando entró el miembro, o por encima de la revisión actual), responde una instantánea completa (`reset: true`).
 */
export async function pullChanges(ctx: HouseholdContext, input: SyncPullInput): Promise<SyncPage> {
  requirePermission(ctx, "core.household.read");
  const { scope } = input;
  const provider = isScopeDisabled(scope) ? undefined : await syncProviderOf(scope);
  // Un ámbito que no existe, retirado, sin activar en el hogar o sin acceso: el mismo 404.
  if (!provider || !isModuleId(scope) || !ctx.canAccessModule(scope)) throw new NotFoundError("Ámbito de sincronización no encontrado");
  requirePermission(ctx, provider.permission);
  const limit = input.limit ?? SYNC_PAGE_MAX;
  const cursor = input.cursor === undefined ? null : decodeSnapshotCursor(scope, input.cursor);

  return ctx.db.transaction(
    async (tx) => {
      const view: HouseholdContext = { ...ctx, db: tx };
      const { syncRevision: current, syncFloorRevision: floor } = await tx
        .selectFrom("core_household")
        .select(["syncRevision", "syncFloorRevision"])
        .executeTakeFirstOrThrow();
      if (cursor) {
        if (cursor.revision > current) throw invalidCursor();
        return snapshotPage(view, provider, cursor, limit);
      }
      const { since } = input;
      const { syncFloorRevision: joined } = await tx.selectFrom("core_member").select("syncFloorRevision").where("id", "=", ctx.member.id).executeTakeFirstOrThrow();
      if (since === undefined || since < Math.max(floor, joined) || since > current) return snapshotPage(view, provider, { revision: current, position: null }, limit);
      return incrementalPage(view, provider, { since, current }, limit);
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/**
 * La instantánea completa se sirve en varias peticiones, cada una con los datos de su momento,
 * y todas devuelven la revisión en la que EMPEZÓ. Lo que cambie mientras se descarga tiene una
 * revisión posterior, así que la primera sincronización incremental lo corrige.
 */
async function snapshotPage(
  ctx: HouseholdContext,
  provider: SyncProvider,
  from: SnapshotCursor | { revision: number; position: null },
  limit: number,
): Promise<SyncPage> {
  const { entities, nextCursor } = await provider.snapshot(ctx, { cursor: from.position, limit });
  return {
    revision: from.revision,
    changes: entities.map(upsertOf),
    hasMore: nextCursor !== null,
    reset: true,
    nextCursor: nextCursor === null ? null : encodeSnapshotCursor(provider.scope, { revision: from.revision, position: nextCursor }),
  };
}

async function incrementalPage(ctx: HouseholdContext, provider: SyncProvider, range: { since: number; current: number }, limit: number): Promise<SyncPage> {
  const rows = await ctx.db
    .selectFrom("core_sync_change")
    .select(["revision", "entityType", "entityId", "op"])
    .where("scope", "=", provider.scope)
    // Un tipo que esta versión no conoce (tras volver a una anterior) no se sirve: entregarlo como
    // retirada borraría de la réplica algo que sigue existiendo.
    .where("entityType", "in", Object.keys(provider.entities))
    .where("revision", ">", range.since)
    .where("revision", "<=", range.current)
    .where((eb) => eb.or([eb("audience", "is", null), sql<boolean>`${ctx.member.id} = any(${sql.ref("audience")})`]))
    .orderBy("revision", "asc")
    .limit(limit + 1)
    .execute();
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  // La última página avanza hasta la revisión ACTUAL, no hasta el último cambio visible: las
  // revisiones de otros ámbitos y las que no son para este miembro no se vuelven a mirar.
  const revision = hasMore ? (page.at(-1)?.revision ?? range.since) : range.current;

  // De cada entidad, solo su último cambio de la página.
  const latest = new Map<string, (typeof page)[number]>();
  for (const row of page) {
    const key = keyOf(row.entityType, row.entityId);
    latest.delete(key);
    latest.set(key, row);
  }
  const wanted = new Map<string, string[]>();
  for (const row of latest.values()) {
    if (row.op !== "UPSERT") continue;
    wanted.set(row.entityType, [...(wanted.get(row.entityType) ?? []), row.entityId]);
  }
  const loaded = new Map<string, SyncEntity>();
  for (const [entityType, ids] of wanted) {
    const requested = new Set(ids);
    for (const entity of await provider.load(ctx, entityType, ids)) {
      if (entity.entityType !== entityType || !requested.has(entity.id)) throw new SyncError(`${provider.scope}: load ha devuelto una entidad que no se le pidió`);
      loaded.set(keyOf(entityType, entity.id), entity);
    }
  }
  return {
    revision,
    changes: [...latest.values()].map((row) => {
      const entity = loaded.get(keyOf(row.entityType, row.entityId));
      return entity ? upsertOf(entity) : { entityType: row.entityType, id: row.entityId, op: "DELETE" as const };
    }),
    hasMore,
    reset: false,
    nextCursor: null,
  };
}
