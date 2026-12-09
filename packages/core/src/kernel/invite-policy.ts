import { roleAtLeast, type MemberRole } from "./roles";

/**
 * Reglas puras de las invitaciones y del registro (docs/spec/01-nucleo.md, RF-NUC-10 y
 * RF-NUC-45 a RF-NUC-48). Fuente única: el servidor decide con ellas y la web las usa para
 * ocultar opciones. Ninguna lee el reloj: el instante llega como argumento.
 */

/** Roles que puede conceder una invitación `MEMBER`. Nunca `OWNER`; `GUEST` es de la clase aplazada. */
export const INVITE_ROLES = ["MEMBER", "LIMITED", "ADMIN"] as const;
export type InviteRole = (typeof INVITE_ROLES)[number];

export function isInviteRole(role: string): role is InviteRole {
  return (INVITE_ROLES as readonly string[]).includes(role);
}

/** Caducidad: obligatoria, futura y como mucho a 30 días; la interfaz propone 7 (RF-NUC-45). */
export const INVITE_MAX_DAYS = 30;
export const INVITE_DEFAULT_DAYS = 7;
export const INVITE_MAX_USES = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/** ¿Es una caducidad admisible para una invitación creada en `now`? */
export function isValidInviteExpiry(expiresAt: Date, now: Date): boolean {
  const ms = expiresAt.getTime();
  return Number.isFinite(ms) && ms > now.getTime() && ms <= now.getTime() + INVITE_MAX_DAYS * DAY_MS;
}

/**
 * ¿Puede un miembro con `actorRole` crear una invitación que concede `role`? Hace falta
 * `ADMIN` como mínimo, y `ADMIN` solo lo concede un `OWNER`: nadie invita con un rol
 * superior al suyo ni con `OWNER`.
 */
export function canInviteWithRole(actorRole: MemberRole, role: string): boolean {
  if (!isInviteRole(role)) return false;
  if (!roleAtLeast(actorRole, "ADMIN")) return false;
  return role !== "ADMIN" || actorRole === "OWNER";
}

export const INVITE_STATUSES = ["VALID", "REVOKED", "EXPIRED", "EXHAUSTED"] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

export interface InviteState {
  revokedAt: Date | null;
  expiresAt: Date;
  usedCount: number;
  maxUses: number;
}

/** Estado de una invitación, por orden de severidad: revocada → caducada → agotada (RF-NUC-47). */
export function evaluateInvite(invite: InviteState, now: Date): InviteStatus {
  if (invite.revokedAt !== null) return "REVOKED";
  if (invite.expiresAt.getTime() <= now.getTime()) return "EXPIRED";
  if (invite.usedCount >= invite.maxUses) return "EXHAUSTED";
  return "VALID";
}

/** Forma del token: `base64url` de 32 bytes, es decir, 43 caracteres sin relleno (RF-NUC-45). */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const INVITE_TOKEN_PREFIX_LENGTH = 8;

/**
 * Token de un texto pegado por el usuario: el token tal cual o un enlace `…/i/{token}`
 * (RF-NUC-23, «Tengo una invitación»). `null` si no tiene forma de token.
 */
export function parseInviteToken(text: string): string | null {
  const value = text.trim();
  if (INVITE_TOKEN_PATTERN.test(value)) return value;
  const match = /\/i\/([A-Za-z0-9_-]{43})(?:[/?#]|$)/.exec(value);
  return match?.[1] ?? null;
}

/** `FOGARR_REGISTRATION` (RF-NUC-10). */
export const REGISTRATION_POLICIES = ["invite", "open", "closed"] as const;
export type RegistrationPolicy = (typeof REGISTRATION_POLICIES)[number];

/**
 * ¿Se puede crear una cuenta? `open`: siempre. `invite`: solo con una invitación `MEMBER`
 * válida. `closed`: nunca por esta vía (solo el administrador da de alta).
 */
export function canRegister(policy: RegistrationPolicy, hasValidInvite: boolean): boolean {
  if (policy === "open") return true;
  if (policy === "invite") return hasValidInvite;
  return false;
}

/**
 * Reingreso (RF-NUC-40): quien salió vuelve con cualquier invitación válida; quien fue
 * expulsado, solo con una creada DESPUÉS de su expulsión.
 */
export function canRejoin(
  former: { status: "LEFT" | "REMOVED"; leftAt: Date | null },
  invite: { createdAt: Date },
): boolean {
  if (former.status === "LEFT") return true;
  return former.leftAt !== null && invite.createdAt.getTime() > former.leftAt.getTime();
}
