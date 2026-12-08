import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { PageQuery } from "@fogarr/core/contract";
import { keysetPage, type TenantDb } from "@/core/db";

// Consultas del módulo (Kysely). Siempre con `ctx.db` (acotado al hogar), nunca con el
// cliente sin acotar.
export function findLists(db: TenantDb, query: PageQuery) {
  return keysetPage(
    db
      .selectFrom("lists_list")
      .select([
        "lists_list.id",
        "lists_list.type",
        "lists_list.name",
        "lists_list.icon",
        "lists_list.color",
        "lists_list.visibility",
        "lists_list.sortOrder",
        "lists_list.archivedAt",
      ])
      .select((eb) =>
        jsonArrayFrom(
          eb.selectFrom("lists_item").select("lists_item.isChecked").whereRef("lists_item.listId", "=", "lists_list.id"),
        ).as("items"),
      )
      .where("lists_list.archivedAt", "is", null),
    {
      table: "lists_list",
      orderBy: [
        { column: "sortOrder", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
      query,
    },
  ).execute();
}

export async function findListsByIds(db: TenantDb, ids: string[]) {
  if (ids.length === 0) return [];
  return db.selectFrom("lists_list").select(["id", "name"]).where("id", "in", ids).execute();
}
