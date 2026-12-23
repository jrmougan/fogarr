import { roleAtLeast, type MemberRole, type MemberStatus } from "./roles";

/**
 * Reglas puras de gestión de miembros (docs/spec/01-nucleo.md, RF-NUC-32, RF-NUC-34,
 * RF-NUC-35 y RF-NUC-38). Fuente única: el servidor decide con ellas y los clientes las
 * usan para ocultar opciones. La regla «siempre queda un `OWNER`» necesita contar filas y
 * la aplica el servicio con el hogar bloqueado.
 */

/** Roles que se pueden asignar a mano. `GUEST` solo existe en hogares efímeros (aplazados). */
export const ASSIGNABLE_ROLES = ["OWNER", "ADMIN", "MEMBER", "LIMITED"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

/** Roles que puede tener un miembro sin cuenta (RF-NUC-32). */
export const MANAGED_MEMBER_ROLES = ["MEMBER", "LIMITED"] as const;
export type ManagedMemberRole = (typeof MANAGED_MEMBER_ROLES)[number];

const BASIC_ROLES: readonly MemberRole[] = ["MEMBER", "LIMITED"];

export interface RoleChange {
  actorRole: MemberRole;
  /** El actor cambia su propio rol. */
  self: boolean;
  targetRole: MemberRole;
  targetHasAccount: boolean;
  newRole: MemberRole;
}

/**
 * `forbidden`: el actor no puede hacer ese cambio (403). `policy`: nadie puede (409
 * `POLICY_NOT_ALLOWED`): un miembro sin cuenta solo puede ser `MEMBER` o `LIMITED`.
 */
export type RoleChangeVerdict = "ok" | "forbidden" | "policy";

export function checkRoleChange(change: RoleChange): RoleChangeVerdict {
  const { actorRole, self, targetRole, targetHasAccount, newRole } = change;
  if (!roleAtLeast(actorRole, "ADMIN")) return "forbidden";
  // `GUEST` no se asigna ni se retira a mano.
  if (newRole === "GUEST" || targetRole === "GUEST") return "forbidden";
  // Nadie cambia su propio rol hacia arriba.
  if (self && roleAtLeast(newRole, targetRole) && newRole !== targetRole) return "forbidden";
  // Solo un OWNER concede o retira ADMIN y OWNER; un ADMIN mueve entre MEMBER y LIMITED.
  if (actorRole !== "OWNER" && !(BASIC_ROLES.includes(targetRole) && BASIC_ROLES.includes(newRole))) {
    return "forbidden";
  }
  if (!targetHasAccount && !BASIC_ROLES.includes(newRole)) return "policy";
  return "ok";
}

/** ¿Puede `actorRole` expulsar a un miembro con `targetRole`? (RF-NUC-38). */
export function canRemoveMember(actorRole: MemberRole, targetRole: MemberRole): boolean {
  if (actorRole === "OWNER") return true;
  if (actorRole === "ADMIN") return !roleAtLeast(targetRole, "ADMIN");
  return false;
}

/**
 * ¿Se puede dar cuenta a esta ficha? (RF-NUC-33). Solo a la de un miembro ACTIVO que no la tiene. La de
 * quien borró su cuenta (RF-NUC-17) queda `LEFT`: nadie la ocupa ni se queda con su historial.
 */
export function isClaimableMember(member: { status: MemberStatus; hasAccount: boolean }): boolean {
  return member.status === "ACTIVE" && !member.hasAccount;
}
