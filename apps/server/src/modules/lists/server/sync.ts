import { ValidationError } from "@fogarr/core/kernel";
import { syncListSchema } from "@fogarr/module-lists/domain/types";
import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import type { TenantDb } from "@/core/db";
import type { HouseholdContext, SyncEntity, SyncProvider } from "@/core/kernel";
import { loadProposalsForSync, proposalsSnapshotPage } from "@/core/list-proposals";
import { toListItem, toListSummary, type ItemRow, type ListRow } from "./lists.repo";

// Listas en la réplica de la aplicación (docs/spec/03-listas.md, apartado 6.6; RF-NUC-161,
// RF-LIS-17): las listas que el miembro VE, también las archivadas, sus elementos y las propuestas
// pendientes de otros módulos (RF-LIS-36), con el esquema del contrato. La visibilidad la decide
// `canAccessList` sobre cada fila leída: una lista privada ajena y sus elementos no salen de aquí,
// y el núcleo los entrega como retirada a quien los tuviera.

/** El esquema quita los recuentos: la aplicación los calcula sobre los elementos replicados. */
const listEntity = (row: ListRow): SyncEntity => ({ entityType: "list", id: row.id, data: syncListSchema.parse(toListSummary(row, undefined)) });
const itemEntity = (row: ItemRow): SyncEntity => ({ entityType: "listItem", id: row.id, data: toListItem(row) });

async function visibleLists(ctx: HouseholdContext, ids?: readonly string[]): Promise<ListRow[]> {
  if (ids?.length === 0) return [];
  let query = ctx.db.selectFrom("lists_list").selectAll();
  if (ids) query = query.where("id", "in", [...ids]);
  return (await query.execute()).filter((row) => canAccessList(ctx.member.id, row));
}

async function loadItems(ctx: HouseholdContext, ids: readonly string[]): Promise<ItemRow[]> {
  if (ids.length === 0) return [];
  const rows = await ctx.db.selectFrom("lists_item").selectAll().where("id", "in", [...ids]).execute();
  const visible = new Set((await visibleLists(ctx, [...new Set(rows.map((row) => row.listId))])).map((list) => list.id));
  return rows.filter((row) => visible.has(row.listId));
}

/** Elementos de esas listas por `id`, a partir de uno. */
function itemsAfter(db: TenantDb, listIds: readonly string[], after: string | null, limit: number): Promise<ItemRow[]> {
  let query = db.selectFrom("lists_item").selectAll().where("listId", "in", [...listIds]);
  if (after !== null) query = query.where("id", ">", after);
  return query.orderBy("id", "asc").limit(limit).execute();
}

/** Fases de la instantánea, en su orden. */
type Phase = "list" | "listItem" | "listProposal";

/**
 * Última entidad entregada: `list:<id>`, `listItem:<id>` o `listProposal:<id>`. Viene del cliente:
 * no se da por bueno.
 */
const CURSOR = /^(list|listItem|listProposal):([A-Za-z0-9_-]{1,64})$/;

function parseCursor(cursor: string | null): { phase: Phase; after: string | null } {
  if (cursor === null) return { phase: "list", after: null };
  const match = CURSOR.exec(cursor);
  const id = match?.[2];
  if (id === undefined) throw new ValidationError("Cursor de sincronización no válido", { field: "cursor" });
  return { phase: match?.[1] as Phase, after: id };
}

export const listsSyncProvider: SyncProvider = {
  scope: "lists",
  permission: "lists.list.read",
  // Las propuestas de otros módulos (RF-LIS-36) son del núcleo, pero se replican con Listas: solo
  // las pendientes, y las ve quien lee Listas (el núcleo exige `lists.list.read` para servirlas).
  entities: { list: "lists_list", listItem: "lists_item", listProposal: "core_list_proposal" },

  async load(ctx, entityType, ids) {
    if (entityType === "list") return (await visibleLists(ctx, ids)).map(listEntity);
    if (entityType === "listItem") return (await loadItems(ctx, ids)).map(itemEntity);
    if (entityType === "listProposal") return loadProposalsForSync(ctx, ids);
    return [];
  },

  /**
   * Primero las listas, después los elementos y al final las propuestas pendientes, cada tipo por
   * `id`. Las listas de un hogar son pocas: se leen todas en cada página para aplicar la regla de
   * visibilidad en un solo sitio, y de ahí salen las listas cuyos elementos se piden. La página que
   * termina una fase se completa con la siguiente, así que solo sale vacía si no queda nada.
   */
  async snapshot(ctx, { cursor, limit }) {
    const { phase, after } = parseCursor(cursor);
    const entities: SyncEntity[] = [];
    let last = cursor;
    if (phase !== "listProposal") {
      const lists = await visibleLists(ctx);
      if (phase === "list") {
        const pending = lists.filter((row) => after === null || row.id > after).sort((a, b) => (a.id < b.id ? -1 : 1));
        const page = pending.slice(0, limit);
        entities.push(...page.map(listEntity));
        const final = page.at(-1);
        if (final) last = `list:${final.id}`;
        if (pending.length > limit) return { entities, nextCursor: last };
      }
      if (lists.length > 0) {
        const room = limit - entities.length;
        // Uno de más, para saber si queda algo. Sin sitio en la página, basta con saberlo.
        const rows = await itemsAfter(ctx.db, lists.map((list) => list.id), phase === "listItem" ? after : null, room + 1);
        const page = rows.slice(0, room);
        entities.push(...page.map(itemEntity));
        const final = page.at(-1);
        if (final) last = `listItem:${final.id}`;
        if (rows.length > room) return { entities, nextCursor: last };
      }
    }
    const room = limit - entities.length;
    const proposals = await proposalsSnapshotPage(ctx, phase === "listProposal" ? after : null, room + 1);
    const page = proposals.slice(0, room);
    entities.push(...page);
    const final = page.at(-1);
    if (final) last = `listProposal:${final.id}`;
    return { entities, nextCursor: proposals.length > room ? last : null };
  },
};
