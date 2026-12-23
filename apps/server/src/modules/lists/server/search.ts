import type { ExpressionBuilder } from "kysely";
import { normalizeText } from "@fogarr/core/lib/text";
import type { TenantDatabase } from "@/core/db";
import type { SearchHit, SearchProvider } from "@/core/kernel";
import { matchesSearch, startsWithRank } from "@/core/search";
import { whereListVisible } from "./access";

// Búsqueda del módulo (RF-LIS-30 CA2): listas sin archivar y sus elementos PENDIENTES, por nombre.
// La visibilidad (RF-LIS-02 CA1) va en la consulta, antes del límite: una lista privada ajena no
// sale ni ocupa el sitio de otra, tampoco para el `OWNER`.

export const listsSearch: SearchProvider = {
  entities: { list: "searched", listItem: "searched" },

  async search(ctx, query, limit) {
    if (!ctx.can("lists.list.read")) return [];
    const lists = await ctx.db
      .selectFrom("lists_list")
      .select(["lists_list.id", "lists_list.name"])
      .where("lists_list.archivedAt", "is", null)
      .where((eb) => whereListVisible(eb, ctx.member.id))
      .where((eb) => matchesSearch(eb, { raw: ["lists_list.name"] }, query))
      .orderBy((eb) => startsWithRank(eb, "lists_list.name", query))
      .orderBy("lists_list.sortOrder")
      .orderBy("lists_list.id")
      .limit(limit)
      .execute();
    const items = await ctx.db
      .selectFrom("lists_item")
      .innerJoin("lists_list", "lists_list.id", "lists_item.listId")
      .select(["lists_item.id", "lists_item.name", "lists_list.name as listName"])
      .where("lists_item.isChecked", "=", false)
      .where("lists_list.archivedAt", "is", null)
      .where((eb) => whereListVisible(eb as unknown as ExpressionBuilder<TenantDatabase, "lists_list">, ctx.member.id))
      .where((eb) => matchesSearch(eb, { raw: ["lists_item.name"] }, query))
      .orderBy((eb) => startsWithRank(eb, "lists_item.name", query))
      .orderBy("lists_item.createdAt", "desc")
      .orderBy("lists_item.id")
      .limit(limit)
      .execute();
    const hits: SearchHit[] = [
      ...lists.map((row) => ({ ref: { moduleId: "lists", entityType: "list", entityId: row.id } as const, title: row.name })),
      ...items.map((row) => ({ ref: { moduleId: "lists", entityType: "listItem", entityId: row.id } as const, title: row.name, subtitle: row.listName })),
    ];
    // Lo que empieza por lo buscado, delante, sea lista o elemento (`sort` conserva el resto del orden).
    const rank = (hit: SearchHit) => Number(!normalizeText(hit.title).startsWith(query.text));
    return hits.sort((a, b) => rank(a) - rank(b)).slice(0, limit);
  },
  // Sin `moreHref`: la web no tiene ninguna pantalla que busque en todas las listas.
};
