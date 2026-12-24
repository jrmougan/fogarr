import type { Selectable } from "kysely";
import type { ListItem, ListSection, ListSummary } from "@fogarr/module-lists/domain/types";
import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import { quantityFromDb } from "@fogarr/module-lists/domain/quantity";
import { instantFromDb, type DB, type TenantDb } from "@/core/db";
import { whereListVisible } from "./access";

// Consultas del módulo (Kysely). Siempre con `ctx.db` o con la transacción que sale de él
// (acotados al hogar), nunca con el cliente sin acotar.

export type ListRow = Selectable<DB["lists_list"]>;
export type ItemRow = Selectable<DB["lists_item"]>;
export type SectionRow = Selectable<DB["lists_section"]>;
export type AisleRow = Selectable<DB["lists_aisle"]>;
export type TemplateRow = Selectable<DB["lists_template"]>;
export type TemplateItemRow = Selectable<DB["lists_template_item"]>;
export type RecurrenceRow = Selectable<DB["lists_recurrence"]>;
export type HistoryRow = Selectable<DB["lists_item_history"]>;

/** Listas del hogar que ve el miembro, activas o archivadas, en su orden (RF-LIS-05 CA2). */
export async function findVisibleLists(db: TenantDb, memberId: string, filter: { archived: boolean; type?: string | undefined }): Promise<ListRow[]> {
  let query = db
    .selectFrom("lists_list")
    .selectAll()
    // `canAccessList` se vuelve a aplicar sobre cada fila: aquí solo evita leer de más.
    .where((eb) => whereListVisible(eb, memberId))
    .where("archivedAt", filter.archived ? "is not" : "is", null);
  if (filter.type !== undefined) query = query.where("type", "=", filter.type as ListRow["type"]);
  const rows = await query.orderBy("sortOrder", "asc").orderBy("createdAt", "asc").orderBy("id", "asc").execute();
  return rows.filter((row) => canAccessList(memberId, row));
}

export interface ListCounts {
  itemCount: number;
  checkedCount: number;
  myPendingCount: number;
  pendingAssigneeIds: string[];
}

/** Recuentos por lista (RF-LIS-05 CA1), calculados en el servidor. */
export async function countItems(db: TenantDb, listIds: readonly string[], memberId: string): Promise<Map<string, ListCounts>> {
  const counts = new Map<string, ListCounts>(listIds.map((id) => [id, { itemCount: 0, checkedCount: 0, myPendingCount: 0, pendingAssigneeIds: [] }]));
  if (listIds.length === 0) return counts;
  const totals = await db
    .selectFrom("lists_item")
    .select((eb) => [
      "listId",
      eb.cast<number>(eb.fn.countAll(), "int4").as("itemCount"),
      eb.cast<number>(eb.fn.countAll().filterWhere("isChecked", "=", true), "int4").as("checkedCount"),
      eb.cast<number>(eb.fn.countAll().filterWhere((inner) => inner.and([inner("isChecked", "=", false), inner("assignedToMemberId", "=", memberId)])), "int4").as("myPendingCount"),
    ])
    .where("listId", "in", [...listIds])
    .groupBy("listId")
    .execute();
  for (const row of totals) {
    const entry = counts.get(row.listId);
    if (entry) Object.assign(entry, { itemCount: Number(row.itemCount), checkedCount: Number(row.checkedCount), myPendingCount: Number(row.myPendingCount) });
  }
  const assignees = await db
    .selectFrom("lists_item")
    .select(["listId", "assignedToMemberId"])
    .distinct()
    .where("listId", "in", [...listIds])
    .where("isChecked", "=", false)
    .where("assignedToMemberId", "is not", null)
    .orderBy("listId")
    .orderBy("assignedToMemberId")
    .execute();
  for (const row of assignees) if (row.assignedToMemberId) counts.get(row.listId)?.pendingAssigneeIds.push(row.assignedToMemberId);
  return counts;
}

export function toListSummary(row: ListRow, counts: ListCounts | undefined): ListSummary {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    description: row.description,
    icon: row.icon,
    color: row.color,
    visibility: row.visibility,
    ownerMemberId: row.ownerMemberId,
    createdByMemberId: row.createdByMemberId,
    sortOrder: row.sortOrder,
    revision: row.revision,
    archivedAt: instantFromDb(row.archivedAt),
    itemCount: counts?.itemCount ?? 0,
    checkedCount: counts?.checkedCount ?? 0,
    myPendingCount: counts?.myPendingCount ?? 0,
    pendingAssigneeIds: counts?.pendingAssigneeIds ?? [],
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
    sharedWithMemberIds: row.sharedWithMemberIds,
  };
}

export function toListItem(row: ItemRow): ListItem {
  return {
    id: row.id,
    listId: row.listId,
    name: row.name,
    quantity: quantityFromDb(row.quantity),
    unit: row.unit,
    note: row.note,
    aisleKey: row.aisleKey,
    isChecked: row.isChecked,
    checkedByMemberId: row.checkedByMemberId,
    checkedAt: instantFromDb(row.checkedAt),
    assignedToMemberId: row.assignedToMemberId,
    sortOrder: row.sortOrder,
    createdByMemberId: row.createdByMemberId,
    createdAt: instantFromDb(row.createdAt),
    updatedAt: instantFromDb(row.updatedAt),
    sectionId: row.sectionId,
    url: row.url,
    estimatedPriceCents: row.estimatedPriceCents,
    photoAttachmentId: row.photoAttachmentId,
    dueDate: row.dueDate,
  };
}

export const toSection = ({ id, name, sortOrder }: SectionRow): ListSection => ({ id, name, sortOrder });

export function findSections(db: TenantDb, listId: string): Promise<SectionRow[]> {
  return db.selectFrom("lists_section").selectAll().where("listId", "=", listId).orderBy("sortOrder", "asc").orderBy("createdAt", "asc").orderBy("id", "asc").execute();
}

export function findItems(db: TenantDb, listId: string): Promise<ItemRow[]> {
  return db.selectFrom("lists_item").selectAll().where("listId", "=", listId).orderBy("sortOrder", "asc").orderBy("createdAt", "asc").orderBy("id", "asc").execute();
}

export function findItem(db: TenantDb, listId: string, itemId: string): Promise<ItemRow | undefined> {
  return db.selectFrom("lists_item").selectAll().where("id", "=", itemId).where("listId", "=", listId).executeTakeFirst();
}

/** Incrementa la revisión de la lista en la transacción de la escritura y la devuelve (apartado 5.2, regla 1). */
export async function bumpRevision(tx: TenantDb, listId: string): Promise<number> {
  const row = await tx
    .updateTable("lists_list")
    .set((eb) => ({ revision: eb("revision", "+", 1) }))
    .where("id", "=", listId)
    .returning("revision")
    .executeTakeFirstOrThrow();
  return row.revision;
}

/** Siguiente `sortOrder` (máximo + 1) de las listas del hogar o de los elementos de una lista. */
export async function nextListSortOrder(tx: TenantDb): Promise<number> {
  const row = await tx.selectFrom("lists_list").select((eb) => eb.fn.max("sortOrder").as("max")).executeTakeFirst();
  return Number(row?.max ?? 0) + 1;
}

export async function nextItemSortOrder(tx: TenantDb, listId: string): Promise<number> {
  const row = await tx.selectFrom("lists_item").select((eb) => eb.fn.max("sortOrder").as("max")).where("listId", "=", listId).executeTakeFirst();
  return Number(row?.max ?? 0) + 1;
}
