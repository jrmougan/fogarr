// Datos de prueba de Listas para las pruebas de la aplicación (solo los usan los `*.test.ts`).
import type { ListItem, ListSnapshot } from "@fogarr/module-lists/domain/types";

export const T0 = "2026-12-10T09:00:00.000Z";
export const T1 = "2026-12-10T10:00:00.000Z";

export function item(overrides: Partial<ListItem> & { id: string; name: string }): ListItem {
  return {
    listId: "l1",
    quantity: null,
    unit: null,
    note: null,
    aisleKey: null,
    isChecked: false,
    checkedByMemberId: null,
    checkedAt: null,
    assignedToMemberId: null,
    sortOrder: 1,
    createdByMemberId: "m-ana",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function snapshot(items: ListItem[], overrides: { type?: string; listId?: string } = {}): ListSnapshot {
  const id = overrides.listId ?? "l1";
  return {
    list: {
      id,
      type: overrides.type ?? "SHOPPING",
      name: "Compra",
      icon: null,
      color: null,
      visibility: "HOUSEHOLD",
      sharedWithMemberIds: [],
      sortOrder: 1,
      archivedAt: null,
      itemCount: items.length,
      checkedCount: items.filter((entry) => entry.isChecked).length,
      description: null,
      ownerMemberId: null,
      createdByMemberId: "m-ana",
      myPendingCount: 0,
      revision: 3,
      pendingAssigneeIds: [],
      createdAt: T0,
      updatedAt: T0,
    },
    items,
    sections: [],
    revision: 3,
  };
}
