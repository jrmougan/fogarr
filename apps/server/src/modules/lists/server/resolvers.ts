import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import type { EntityResolver } from "@/core/kernel";

// Resolutores de entidades (`core.entities.resolve`, docs/spec/03-listas.md, apartado 8):
// título y subtítulo para pintar una `EntityRef` (el `href` sale del descriptor). Aplican la
// visibilidad con la misma regla que el resto del módulo: una lista privada ajena, y sus
// elementos, NO se resuelven para nadie más, tampoco para el OWNER; la respuesta del núcleo
// no distingue «no existe» de «no la ves».

export const resolveLists: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("lists.list.read")) return [];
  const rows = await ctx.db.selectFrom("lists_list").select(["id", "name", "visibility", "ownerMemberId", "createdByMemberId"]).where("id", "in", ids).execute();
  return rows.filter((row) => canAccessList(ctx.member.id, row)).map((row) => ({ id: row.id, title: row.name }));
};

/** Elementos: su nombre y, de subtítulo, el de su lista. */
export const resolveListItems: EntityResolver = async (ctx, ids) => {
  if (ids.length === 0 || !ctx.can("lists.list.read")) return [];
  const rows = await ctx.db
    .selectFrom("lists_item")
    .innerJoin("lists_list", "lists_list.id", "lists_item.listId")
    .select(["lists_item.id", "lists_item.name", "lists_list.name as listName", "lists_list.visibility", "lists_list.ownerMemberId", "lists_list.createdByMemberId"])
    .where("lists_item.id", "in", ids)
    .execute();
  return rows.filter((row) => canAccessList(ctx.member.id, row)).map((row) => ({ id: row.id, title: row.name, subtitle: row.listName }));
};
