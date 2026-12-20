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
}

export function canAccessList(memberId: string, list: ListVisibilityFacts): boolean {
  if (list.visibility === "HOUSEHOLD") return true;
  if (list.visibility === "PRIVATE") return list.ownerMemberId === memberId;
  // `RESTRICTED` es v1 (RF-LIS-26): sin miembros de lista que consultar, solo quien la creó.
  // Cualquier otro valor (un cliente o servidor más nuevo) falla en cerrado.
  if (list.visibility === "RESTRICTED") return list.createdByMemberId === memberId;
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
  if (list.visibility === "RESTRICTED") return [list.createdByMemberId ?? NO_MEMBER];
  return [NO_MEMBER];
}

/** ¿Ve TODO el hogar esta lista? Solo entonces se anota en la actividad del hogar (apartado 9.1). */
export function isVisibleToHousehold(list: { visibility: string }): boolean {
  return list.visibility === "HOUSEHOLD";
}

/** Visibilidades que se pueden elegir hoy (`RESTRICTED` llega en v1). */
export const SELECTABLE_VISIBILITIES = ["HOUSEHOLD", "PRIVATE"] as const;
export type SelectableVisibility = (typeof SELECTABLE_VISIBILITIES)[number];

/**
 * Cambio de visibilidad (RF-LIS-02 CA2). Devuelve el nuevo propietario o `"forbidden"`:
 *  - a `HOUSEHOLD`: solo el propietario de la lista privada (que es el único que la ve);
 *  - a `PRIVATE`: quien la creó o un ADMIN (u OWNER), y la lista pasa a ser de quien lo hace.
 */
export function visibilityChange(
  actor: { memberId: string; role: MemberRole },
  list: ListVisibilityFacts,
  target: SelectableVisibility,
): { ownerMemberId: string | null } | "forbidden" {
  if (target === "HOUSEHOLD") {
    if (list.visibility === "PRIVATE" && list.ownerMemberId !== actor.memberId) return "forbidden";
    return { ownerMemberId: null };
  }
  if (list.visibility === "PRIVATE") return list.ownerMemberId === actor.memberId ? { ownerMemberId: actor.memberId } : "forbidden";
  if (list.createdByMemberId !== actor.memberId && !roleAtLeast(actor.role, "ADMIN")) return "forbidden";
  return { ownerMemberId: actor.memberId };
}

/**
 * ¿Se puede asignar un elemento a ese miembro? (RF-LIS-15 CA2.) En una lista privada, solo a
 * su propietario. Que el miembro sea del hogar y esté activo lo comprueba el servidor.
 */
export function canAssignTo(list: ListVisibilityFacts, memberId: string): boolean {
  if (list.visibility === "PRIVATE") return list.ownerMemberId === memberId;
  return true;
}

/** ¿Puede borrar la lista? (RF-LIS-03 CA4, permiso `ownOnly`): MEMBER solo las suyas; ADMIN y OWNER, cualquiera que vean. */
export function canDeleteList(actor: { memberId: string; role: MemberRole }, list: { createdByMemberId: string | null }): boolean {
  return roleAtLeast(actor.role, "ADMIN") || list.createdByMemberId === actor.memberId;
}
