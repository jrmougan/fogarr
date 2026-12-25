import { roleAtLeast, type MemberRole } from "@fogarr/core/kernel";

/**
 * Visibilidad de una lista (docs/spec/03-listas.md, RF-LIS-02 y apartado 7, regla 1). Es el
 * punto ÚNICO que decide quién ve una lista: el servidor lo aplica en todas las rutas, en la
 * resolución de entidades y en la sincronización.
 *
 * Decisión del mantenedor (pregunta 5, resuelta el 2026-12-10): una lista privada no la ve
 * nadie más que su propietario, NI SIQUIERA el OWNER del hogar. Por eso la regla no mira el
 * rol: un rol alto no abre una lista privada ajena.
 */
export interface ListVisibilityFacts {
  visibility: string;
  ownerMemberId: string | null;
  createdByMemberId: string | null;
  /** Con quién se comparte una `RESTRICTED`, además de quien la creó (RF-LIS-26). Vacío en las demás. */
  sharedWithMemberIds: readonly string[];
}

export function canAccessList(memberId: string, list: ListVisibilityFacts): boolean {
  if (list.visibility === "HOUSEHOLD") return true;
  if (list.visibility === "PRIVATE") return list.ownerMemberId === memberId;
  if (list.visibility === "RESTRICTED") return list.createdByMemberId === memberId || list.sharedWithMemberIds.includes(memberId);
  // Cualquier otro valor (un cliente o servidor más nuevo) falla en cerrado.
  return false;
}

/** Destinatario que no es nadie: ningún identificador de miembro tiene esta forma. */
export const NO_MEMBER = "-";

/**
 * Los miembros que VEN la lista, o `null` si la ve todo el hogar: a quién se entregan sus cambios
 * en la sincronización (RF-LIS-17). Dice lo mismo que `canAccessList`, sin conocer a los miembros.
 *
 * Nunca devuelve una lista vacía (la base de datos la rechaza, para que un olvido no pase por
 * «para nadie»). Si nadie ve la lista —una visibilidad desconocida, o sin propietario o autor—,
 * falla en cerrado con `NO_MEMBER`: el cambio queda anotado y no se entrega.
 */
export function listAudience(list: ListVisibilityFacts): readonly string[] | null {
  if (list.visibility === "HOUSEHOLD") return null;
  if (list.visibility === "PRIVATE") return [list.ownerMemberId ?? NO_MEMBER];
  if (list.visibility === "RESTRICTED") {
    const members = new Set([...(list.createdByMemberId === null ? [] : [list.createdByMemberId]), ...list.sharedWithMemberIds]);
    return members.size > 0 ? [...members] : [NO_MEMBER];
  }
  return [NO_MEMBER];
}

/** ¿Ve TODO el hogar esta lista? Solo entonces se anota en la actividad del hogar (apartado 9.1). */
export function isVisibleToHousehold(list: { visibility: string }): boolean {
  return list.visibility === "HOUSEHOLD";
}

/** Visibilidades que se pueden elegir. */
export const SELECTABLE_VISIBILITIES = ["HOUSEHOLD", "RESTRICTED", "PRIVATE"] as const;
export type SelectableVisibility = (typeof SELECTABLE_VISIBILITIES)[number];

/**
 * Cambio de visibilidad (RF-LIS-02 CA2). Devuelve el nuevo propietario o `"forbidden"`:
 *  - a `HOUSEHOLD`: solo el propietario de la lista privada (que es el único que la ve);
 *  - a `PRIVATE`: quien la creó o un ADMIN (u OWNER), y la lista pasa a ser de quien lo hace;
 *  - a `RESTRICTED`, y desde ella a cualquier otra: solo quien la creó (RF-LIS-26). Quien la creó
 *    siempre ve una restringida, así que si lo hiciera otra persona se la volvería a enseñar;
 *  - de `RESTRICTED` a `HOUSEHOLD`, además, quien pueda cambiar sus personas (`canManageMembers`): si
 *    quien la creó ya no está, cualquiera de los que la ven. `isCreatorActive` solo cuenta ahí; quien
 *    no lo sepa no lo pasa y la respuesta es la estricta.
 */
export function visibilityChange(
  actor: { memberId: string; role: MemberRole },
  list: ListVisibilityFacts,
  target: SelectableVisibility,
  isCreatorActive = true,
): { ownerMemberId: string | null } | "forbidden" {
  if (list.visibility === "RESTRICTED" && target === "HOUSEHOLD") return canManageMembers(actor.memberId, list, isCreatorActive) ? { ownerMemberId: null } : "forbidden";
  if (target === "RESTRICTED" || list.visibility === "RESTRICTED") {
    if (list.createdByMemberId !== actor.memberId || !canAccessList(actor.memberId, list)) return "forbidden";
    return { ownerMemberId: target === "PRIVATE" ? actor.memberId : null };
  }
  if (target === "HOUSEHOLD") {
    if (list.visibility === "PRIVATE" && list.ownerMemberId !== actor.memberId) return "forbidden";
    return { ownerMemberId: null };
  }
  if (list.visibility === "PRIVATE") return list.ownerMemberId === actor.memberId ? { ownerMemberId: actor.memberId } : "forbidden";
  if (list.createdByMemberId !== actor.memberId && !roleAtLeast(actor.role, "ADMIN")) return "forbidden";
  return { ownerMemberId: actor.memberId };
}

/**
 * ¿Se puede asignar un elemento a ese miembro? (RF-LIS-15 CA2.) Solo a quien ve la lista: en una
 * privada, su propietario. Que el miembro sea del hogar y esté activo lo comprueba el servidor.
 */
export function canAssignTo(list: ListVisibilityFacts, memberId: string): boolean {
  return canAccessList(memberId, list);
}

/**
 * ¿Puede cambiar con quién se comparte una `RESTRICTED`? (RF-LIS-26 CA2.) Solo quien la creó; si ya no
 * está en el hogar, cualquiera de los que la ven: si no, nadie podría incluir a nadie más.
 */
export function canManageMembers(memberId: string, list: ListVisibilityFacts, isCreatorActive: boolean): boolean {
  if (list.visibility !== "RESTRICTED" || !canAccessList(memberId, list)) return false;
  return list.createdByMemberId === memberId || !isCreatorActive;
}

/** ¿Puede borrar la lista? (RF-LIS-03 CA4, permiso `ownOnly`): MEMBER solo las suyas; ADMIN y OWNER, cualquiera que vean. */
export function canDeleteList(actor: { memberId: string; role: MemberRole }, list: { createdByMemberId: string | null }): boolean {
  return roleAtLeast(actor.role, "ADMIN") || list.createdByMemberId === actor.memberId;
}
