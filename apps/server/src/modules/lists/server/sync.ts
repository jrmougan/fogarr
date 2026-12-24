import { ValidationError } from "@fogarr/core/kernel";
import { syncListSchema } from "@fogarr/module-lists/domain/types";
import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import { instantFromDb } from "@/core/db";
import type { HouseholdContext, SyncEntity, SyncProvider } from "@/core/kernel";
import { loadProposalsForSync, proposalsSnapshotPage } from "@/core/list-proposals";
import { toSyncAisle } from "./aisles.service";
import { toItemHistory } from "./history.service";
import { toListItem, toListSummary, toSection, type ItemRow, type ListRow, type SectionRow } from "./lists.repo";

// Listas en la réplica de la aplicación (docs/spec/03-listas.md, apartado 6.6; RF-NUC-161,
// RF-LIS-17): las listas que el miembro VE, también las archivadas, sus secciones y elementos; lo que es
// de todo el hogar (sus pasillos y los artículos frecuentes), y las propuestas pendientes de otros
// módulos (RF-LIS-36), con el esquema del contrato. La visibilidad la decide
// `canAccessList` sobre cada fila leída: una lista privada ajena y sus elementos no salen de aquí,
// y el núcleo los entrega como retirada a quien los tuviera.

/** El esquema quita los recuentos: la aplicación los calcula sobre los elementos replicados. */
const listEntity = (row: ListRow): SyncEntity => ({ entityType: "list", id: row.id, data: syncListSchema.parse(toListSummary(row, undefined)) });
const itemEntity = (row: ItemRow): SyncEntity => ({ entityType: "listItem", id: row.id, data: toListItem(row) });
const sectionEntity = (row: SectionRow): SyncEntity => ({
  entityType: "listSection",
  id: row.id,
  data: { ...toSection(row), listId: row.listId, createdAt: instantFromDb(row.createdAt), updatedAt: instantFromDb(row.updatedAt) },
});

async function visibleLists(ctx: HouseholdContext, ids?: readonly string[]): Promise<ListRow[]> {
  if (ids?.length === 0) return [];
  let query = ctx.db.selectFrom("lists_list").selectAll();
  if (ids) query = query.where("id", "in", [...ids]);
  return (await query.execute()).filter((row) => canAccessList(ctx.member.id, row));
}

/** De estas filas, las de listas que ve el miembro. */
async function ofVisibleLists<T extends { listId: string }>(ctx: HouseholdContext, rows: readonly T[]): Promise<T[]> {
  const visible = new Set((await visibleLists(ctx, [...new Set(rows.map((row) => row.listId))])).map((list) => list.id));
  return rows.filter((row) => visible.has(row.listId));
}

/** Una página de un tipo: por `id`, después de `after`. */
interface PageRequest {
  after: string | null;
  limit: number;
}

/** Fases de la instantánea, en su orden: cada una sabe leer su página, ya filtrada. */
const PHASES = ["list", "listSection", "listItem", "listAisle", "itemHistory", "listProposal"] as const;
type Phase = (typeof PHASES)[number];

/**
 * `lists`: las que ve el miembro, leídas una vez por página para aplicar la regla de visibilidad en un
 * solo sitio (las de un hogar son pocas); de ahí salen las listas cuyos elementos y secciones se piden.
 */
async function phasePage(ctx: HouseholdContext, phase: Phase, lists: readonly ListRow[], { after, limit }: PageRequest): Promise<SyncEntity[]> {
  const listIds = lists.map((list) => list.id);
  const from = after ?? "";
  switch (phase) {
    case "list":
      return lists.filter((row) => row.id > from).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit).map(listEntity);
    case "listSection":
      if (listIds.length === 0) return [];
      return (await ctx.db.selectFrom("lists_section").selectAll().where("listId", "in", listIds).where("id", ">", from).orderBy("id").limit(limit).execute()).map(sectionEntity);
    case "listItem":
      if (listIds.length === 0) return [];
      return (await ctx.db.selectFrom("lists_item").selectAll().where("listId", "in", listIds).where("id", ">", from).orderBy("id").limit(limit).execute()).map(itemEntity);
    case "listAisle":
      return (await ctx.db.selectFrom("lists_aisle").selectAll().where("id", ">", from).orderBy("id").limit(limit).execute()).map((row) => ({ entityType: "listAisle", id: row.id, data: toSyncAisle(row) }));
    case "itemHistory":
      return (await ctx.db.selectFrom("lists_item_history").selectAll().where("id", ">", from).orderBy("id").limit(limit).execute()).map((row) => ({ entityType: "itemHistory", id: row.id, data: toItemHistory(row) }));
    case "listProposal":
      return proposalsSnapshotPage(ctx, after, limit);
  }
}

/** Última entidad entregada, `<tipo>:<id>`. Viene del cliente: no se da por bueno. */
const CURSOR = /^([A-Za-z]{1,32}):([A-Za-z0-9_-]{1,64})$/;

function parseCursor(cursor: string | null): { phase: Phase; after: string | null } {
  if (cursor === null) return { phase: "list", after: null };
  const [, type, after] = CURSOR.exec(cursor) ?? [];
  const phase = PHASES.find((candidate) => candidate === type);
  if (phase === undefined || after === undefined) throw new ValidationError("Cursor de sincronización no válido", { field: "cursor" });
  return { phase, after };
}

export const listsSyncProvider: SyncProvider = {
  scope: "lists",
  permission: "lists.list.read",
  // Las propuestas de otros módulos (RF-LIS-36) son del núcleo, pero se replican con Listas: solo
  // las pendientes, y las ve quien lee Listas (el núcleo exige `lists.list.read` para servirlas).
  entities: { list: "lists_list", listItem: "lists_item", listSection: "lists_section", listAisle: "lists_aisle", itemHistory: "lists_item_history", listProposal: "core_list_proposal" },

  async load(ctx, entityType, ids) {
    if (ids.length === 0) return [];
    switch (entityType) {
      case "list":
        return (await visibleLists(ctx, ids)).map(listEntity);
      case "listItem":
        return (await ofVisibleLists(ctx, await ctx.db.selectFrom("lists_item").selectAll().where("id", "in", [...ids]).execute())).map(itemEntity);
      case "listSection":
        return (await ofVisibleLists(ctx, await ctx.db.selectFrom("lists_section").selectAll().where("id", "in", [...ids]).execute())).map(sectionEntity);
      case "listAisle":
        return (await ctx.db.selectFrom("lists_aisle").selectAll().where("id", "in", [...ids]).execute()).map((row) => ({ entityType, id: row.id, data: toSyncAisle(row) }));
      case "itemHistory":
        return (await ctx.db.selectFrom("lists_item_history").selectAll().where("id", "in", [...ids]).execute()).map((row) => ({ entityType, id: row.id, data: toItemHistory(row) }));
      case "listProposal":
        return loadProposalsForSync(ctx, ids);
      default:
        return [];
    }
  },

  /**
   * Un tipo detrás de otro, cada uno por `id`. La página que termina una fase se completa con la
   * siguiente, así que solo sale vacía si no queda nada. Se pide uno de más para saber si queda algo.
   */
  async snapshot(ctx, { cursor, limit }) {
    const start = parseCursor(cursor);
    const lists = await visibleLists(ctx);
    const entities: SyncEntity[] = [];
    for (const phase of PHASES.slice(PHASES.indexOf(start.phase))) {
      const room = limit - entities.length;
      const rows = await phasePage(ctx, phase, lists, { after: phase === start.phase ? start.after : null, limit: room + 1 });
      entities.push(...rows.slice(0, room));
      if (rows.length > room) {
        const last = entities.at(-1);
        return { entities, nextCursor: last ? `${last.entityType}:${last.id}` : cursor };
      }
    }
    return { entities, nextCursor: null };
  },
};
