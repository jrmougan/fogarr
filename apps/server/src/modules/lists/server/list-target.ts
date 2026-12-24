import { ValidationError } from "@fogarr/core/kernel";
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import { LIST_TYPE_CAPABILITIES } from "@fogarr/module-lists/domain/list-types";
import { splitProposedQuantity } from "@fogarr/module-lists/domain/quantity";
import { ITEM_NOTE_MAX, ITEM_UNIT_MAX } from "@fogarr/module-lists/domain/types";
import { canAccessList, isVisibleToHousehold } from "@fogarr/module-lists/domain/visibility";
import type { HouseholdContext, ListTargetProvider } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { loadListForWrite, whereListVisible } from "./access";
import { listNotFound } from "./errors";
import { createItemInTransaction } from "./items.service";
import { findVisibleLists, type ListRow } from "./lists.repo";

// Listas como destino de las propuestas de otros módulos (docs/spec/03-listas.md, RF-LIS-36 y
// apartado 8.6; RF-NUC-170 y 171). El núcleo guarda las propuestas; aquí solo se dice a qué
// listas puede ir una y se añade el elemento cuando alguien la confirma.

const READ = "lists.list.read";
const CREATE = "lists.item.create";

const itemHref = listsDescriptor.entities.find((entity) => entity.type === "listItem")?.href ?? ((id: string) => `/lists/items/${id}`);

/** RF-LIS-36 CA2: las listas de la compra activas que el miembro ve, en el orden del índice. */
async function targetLists(ctx: HouseholdContext): Promise<ListRow[]> {
  if (!ctx.can(CREATE)) return [];
  return findVisibleLists(ctx.db, ctx.member.id, { archived: false, type: "SHOPPING" });
}

/** La predeterminada: la primera que ve todo el hogar o, si no hay, la primera. */
const defaultOf = (lists: readonly ListRow[]): ListRow | undefined => lists.find((list) => isVisibleToHousehold(list)) ?? lists[0];

const isTarget = (ctx: HouseholdContext, list: ListRow) => list.type === "SHOPPING" && list.archivedAt === null && canAccessList(ctx.member.id, list);

export const listsListTarget: ListTargetProvider = {
  readPermission: READ,
  decidePermission: CREATE,

  async listTargets(ctx) {
    const lists = await targetLists(ctx);
    const fallback = defaultOf(lists);
    return lists.map((list) => ({ listId: list.id, name: list.name, isDefault: list.id === fallback?.id }));
  },

  /**
   * RF-LIS-36 CA3 y CA4: el alta de `createItem`, en la transacción del núcleo (`ctx.db`). Una
   * lista que no es un destino (también archivada o de otro tipo) responde el 404 de siempre.
   */
  async addItem(ctx, input) {
    // Sin permiso, 403 antes de mirar ninguna lista.
    requirePermission(ctx, CREATE);
    const listId = input.listId ?? defaultOf(await targetLists(ctx))?.id;
    if (listId === undefined) throw listNotFound();
    const list = await loadListForWrite(ctx, ctx.db, listId, { allowArchived: true });
    if (!isTarget(ctx, list)) throw listNotFound();
    // La cantidad de una propuesta es texto libre: número, número y unidad, o a la nota.
    const caps = LIST_TYPE_CAPABILITIES[list.type];
    const split = splitProposedQuantity(input.quantity, input.note, { quantity: caps.quantity, unit: caps.unit, unitMax: ITEM_UNIT_MAX, noteMax: ITEM_NOTE_MAX });
    if (split === null) throw new ValidationError("La cantidad no cabe junto a la nota", { field: "quantity" });
    const { item } = await createItemInTransaction(ctx, ctx.db, list, { name: input.text, ...split });
    return { itemRef: { moduleId: "lists", entityType: "listItem", entityId: item.id }, href: itemHref(item.id) };
  },

  async lockTargets(ctx, listIds) {
    requirePermission(ctx, CREATE);
    const fallback = listIds.includes(undefined) ? defaultOf(await targetLists(ctx))?.id : undefined;
    const wanted = new Set(listIds.map((id) => id ?? fallback));
    for (const id of [...wanted].map((id) => { if (id === undefined) throw listNotFound(); return id; }).sort()) {
      if (!isTarget(ctx, await loadListForWrite(ctx, ctx.db, id, { allowArchived: true }))) throw listNotFound();
    }
  },

  async visibleItems(ctx, itemIds) {
    if (itemIds.length === 0) return new Set();
    const rows = await ctx.db
      .selectFrom("lists_item")
      .innerJoin("lists_list", "lists_list.id", "lists_item.listId")
      .select(["lists_item.id", "lists_list.visibility", "lists_list.ownerMemberId", "lists_list.createdByMemberId", "lists_list.sharedWithMemberIds"])
      .where("lists_item.id", "in", [...itemIds])
      .where((eb) => whereListVisible(eb as never, ctx.member.id))
      .execute();
    return new Set(rows.filter((row) => canAccessList(ctx.member.id, row)).map((row) => row.id));
  },
};
