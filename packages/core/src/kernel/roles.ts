export const HOUSEHOLD_TYPES = ["PERSONAL", "HOME", "GROUP", "EPHEMERAL"] as const;
export type HouseholdType = (typeof HOUSEHOLD_TYPES)[number];

export const HOUSEHOLD_STATUSES = ["ACTIVE", "SETTLING", "ARCHIVED"] as const;
export type HouseholdStatus = (typeof HOUSEHOLD_STATUSES)[number];

/** De mayor a menor: OWNER > ADMIN > MEMBER > LIMITED > GUEST. */
export const MEMBER_ROLES = ["OWNER", "ADMIN", "MEMBER", "LIMITED", "GUEST"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MEMBER_STATUSES = ["ACTIVE", "LEFT", "REMOVED"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

/** Acceso por miembro y módulo (`core_member_module_access`). */
export const MODULE_ACCESS_LEVELS = ["NONE", "READ", "WRITE"] as const;
export type ModuleAccess = (typeof MODULE_ACCESS_LEVELS)[number];

const ROLE_RANK: Record<MemberRole, number> = {
  OWNER: 4,
  ADMIN: 3,
  MEMBER: 2,
  LIMITED: 1,
  GUEST: 0,
};

/** `true` si `role` es igual o superior a `minRole`. */
export function roleAtLeast(role: MemberRole, minRole: MemberRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minRole];
}
