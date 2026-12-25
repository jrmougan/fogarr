// Lo que pinta el detalle y el índice de una lista en la aplicación, calculado sin React: los
// grupos por pasillo con su título, el filtro «Lo mío», el progreso y qué controles se ofrecen.
// Las reglas son las del paquete compartido (`@fogarr/module-lists/domain`); aquí solo se
// juntan para la pantalla. Los permisos solo OCULTAN: el servidor decide siempre.
import { MEMBER_ROLES, type MemberRole } from "@fogarr/core/kernel";
import { capabilitiesOf } from "@fogarr/module-lists/domain/list-types";
import { filterMine, groupItems, type MineFilter } from "@fogarr/module-lists/domain/ordering";
import type { ListItem, ListSummary } from "@fogarr/module-lists/domain/types";
import { canAssignTo, canDeleteList, visibilityChange } from "@fogarr/module-lists/domain/visibility";

/** Lo que hace falta del hogar (`households.get`). */
export interface HouseholdFacts {
  type: string;
  status: string;
  member: { id: string; role: string };
  permissions: readonly string[];
}

export const roleOf = (household: HouseholdFacts): MemberRole => MEMBER_ROLES.find((role) => role === household.member.role) ?? "LIMITED";

/**
 * ¿Se puede escribir en las listas del hogar? (RF-LIS-32.) Solo un hogar ARCHIVADO las deja de
 * solo lectura; un estado desconocido (enumerado abierto), también. Igual que en la web.
 */
export function canWriteHousehold(household: Pick<HouseholdFacts, "status">): boolean {
  return household.status === "ACTIVE" || household.status === "SETTLING";
}

export interface ListPermissions {
  /** Lista editable: hogar escribible, lista activa y de un tipo que esta aplicación conoce. */
  writable: boolean;
  add: boolean;
  check: boolean;
  edit: boolean;
  remove: boolean;
  /** Editar, archivar o restaurar la lista. */
  editList: boolean;
  deleteList: boolean;
  /** Se ofrece el cambio de visibilidad (RF-LIS-02 CA2 y CA4). */
  changeVisibility: boolean;
}

export function listPermissions(household: HouseholdFacts, list: Pick<ListSummary, "type" | "archivedAt" | "visibility" | "ownerMemberId" | "createdByMemberId" | "sharedWithMemberIds">): ListPermissions {
  const can = (permission: string) => household.permissions.includes(permission);
  const householdWritable = canWriteHousehold(household);
  // Un tipo que esta aplicación no conoce se trata como `GENERIC` y de solo lectura (apartado 5.2).
  const writable = householdWritable && list.archivedAt === null && capabilitiesOf(list.type).known;
  const actor = { memberId: household.member.id, role: roleOf(household) };
  const otherVisibility = list.visibility === "PRIVATE" ? "HOUSEHOLD" : "PRIVATE";
  return {
    writable,
    add: writable && can("lists.item.create"),
    check: writable && can("lists.item.check"),
    edit: writable && can("lists.item.update"),
    remove: writable && can("lists.item.delete"),
    editList: householdWritable && can("lists.list.update"),
    deleteList: householdWritable && can("lists.list.delete") && canDeleteList(actor, list),
    changeVisibility: household.type !== "PERSONAL" && can("lists.list.update") && visibilityChange(actor, list, otherVisibility) !== "forbidden",
  };
}

export interface ItemSection {
  /** Clave estable del grupo (`none` = sin pasillo). */
  key: string;
  /** Clave i18n del título, o `null` si no se pintan cabeceras. */
  titleKey: string | null;
  items: ListItem[];
}

export interface ItemSections {
  sections: ItemSection[];
  /** Elementos que se ven tras el filtro. */
  visibleCount: number;
}

/**
 * Grupos del detalle (RF-LIS-14 CA5, RF-LIS-15 CA3): con pasillos, uno por pasillo en el orden
 * del vocabulario y «Sin pasillo» al final; dentro, los pendientes por su orden y después los
 * marcados. Lo oculto (un borrado con «Deshacer» en curso) no se pinta.
 */
export function itemSections(
  items: readonly ListItem[],
  options: { listType: string; memberId: string; filter: MineFilter; hidden?: ReadonlySet<string> },
): ItemSections {
  const shown = filterMine(
    items.filter((item) => !options.hidden?.has(item.id)),
    options.memberId,
    options.filter,
  );
  const { groups, showHeaders } = groupItems(shown, { byAisle: capabilitiesOf(options.listType).aisles });
  return {
    sections: groups.map((group) => ({
      key: group.aisleKey ?? "none",
      titleKey: showHeaders ? (group.aisleKey ? `lists.aisle.${group.aisleKey}` : "lists.aisle.none") : null,
      items: group.items,
    })),
    visibleCount: shown.length,
  };
}

/** El filtro «Lo mío» solo tiene sentido con más gente y algo asignado (RF-LIS-15 CA3). */
export function showMineFilter(householdType: string, items: readonly ListItem[]): boolean {
  return householdType !== "PERSONAL" && items.some((item) => item.assignedToMemberId !== null);
}

/** A quién se puede asignar en esta lista: miembros activos (no invitados) y, en una privada, solo su propietario. */
export function assignableMembers<T extends { id: string; status: string; role: string }>(
  members: readonly T[],
  list: Pick<ListSummary, "visibility" | "ownerMemberId" | "createdByMemberId" | "sharedWithMemberIds">,
): T[] {
  return members.filter((member) => member.status === "ACTIVE" && member.role !== "GUEST" && canAssignTo(list, member.id));
}

/** Tipos de lista con alguna lista, en el orden del filtro del índice (apartado 6.1). */
export function typesInUse(lists: ReadonlyArray<Pick<ListSummary, "type">>): string[] {
  const order = ["SHOPPING", "TODO", "PACKING", "WISHLIST", "GENERIC"];
  const used = new Set(lists.map((list) => (order.includes(list.type) ? list.type : "GENERIC")));
  return order.filter((type) => used.has(type));
}
