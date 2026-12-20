import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import { exportTable, tableExporter } from "@/core/export";
import { visibleListIds, whereListVisible } from "./access";

// Exportación de Listas (RF-LIS-34, RF-NUC-134): `lists.json`. Solo salen las listas que ve quien
// la pide, también las archivadas, y sus elementos; de las demás no queda ni el identificador.
// La regla es la de `access.ts`.

export const listsExporter = tableExporter({
  formatVersion: 1,
  // La actividad de Listas solo se refiere a la lista (`listRef`), nunca a un elemento.
  hidden: async (scope) => {
    const lists = await scope.db.selectFrom("lists_list").select(["id", "visibility", "ownerMemberId", "createdByMemberId"]).execute();
    return { list: lists.filter((list) => !canAccessList(scope.memberId, list)).map((list) => list.id) };
  },
  tables: [
    exportTable({
      table: "lists_list",
      as: "lists",
      entity: "list",
      columns: [
        "id", "type", "name", "description", "icon", "color", "visibility", "ownerMemberId", "dueDate", "sortOrder", "archivedAt",
        "createdByMemberId", "createdAt", "updatedAt",
      ],
      omit: { revision: "contador interno para detectar cambios" },
      where: (eb, scope) => whereListVisible(eb, scope.memberId),
    }),
    exportTable({
      table: "lists_item",
      as: "items",
      entity: "listItem",
      columns: [
        "id", "listId", "name", "quantity", "unit", "note", "url", "aisleKey", "estimatedPriceCents", "dueDate", "assignedToMemberId",
        "isChecked", "checkedAt", "checkedByMemberId", "sortOrder", "createdByMemberId", "createdAt", "updatedAt",
      ],
      where: (eb, scope) => eb("listId", "in", visibleListIds(eb, scope.memberId)),
    }),
  ],
});
