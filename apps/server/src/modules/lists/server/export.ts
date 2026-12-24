import { exportTable, tableExporter } from "@/core/export";
import { visibleListIds, whereListVisible } from "./access";

// Exportación de Listas (RF-LIS-34, RF-NUC-134): `lists.json`. Solo salen las listas que ve quien
// la pide, también las archivadas, y sus elementos; de las demás no queda ni el identificador.
// La regla es la de `access.ts`.

export const listsExporter = tableExporter({
  formatVersion: 1,
  tables: [
    exportTable({
      table: "lists_list",
      as: "lists",
      entity: "list",
      columns: [
        "id", "type", "name", "description", "icon", "color", "visibility", "ownerMemberId", "sharedWithMemberIds", "dueDate", "sortOrder", "archivedAt",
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
        "sectionId", "photoAttachmentId", "isChecked", "checkedAt", "checkedByMemberId", "sortOrder", "createdByMemberId", "createdAt", "updatedAt",
      ],
      where: (eb, scope) => eb("listId", "in", visibleListIds(eb, scope.memberId)),
    }),
    exportTable({
      table: "lists_section",
      as: "sections",
      columns: ["id", "listId", "name", "sortOrder", "createdAt", "updatedAt"],
      where: (eb, scope) => eb("listId", "in", visibleListIds(eb as never, scope.memberId)),
    }),
    // Del hogar entero: los ve cualquiera de sus miembros.
    exportTable({ table: "lists_aisle", as: "aisles", columns: ["id", "key", "label", "emoji", "sortOrder", "isHidden", "keywords", "createdAt", "updatedAt"] }),
    exportTable({
      table: "lists_item_history",
      as: "itemHistory",
      columns: ["id", "type", "normalizedName", "displayName", "aisleKey", "isAisleManual", "unit", "lastQuantity", "useCount", "lastUsedAt", "isHidden", "createdAt", "updatedAt"],
      omit: { sourceListIds: "uso interno: en qué listas se ha usado" },
    }),
  ],
});
