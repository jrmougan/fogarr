import type { Kysely } from "kysely";
import type { InviteClaim, InvitePreview } from "@fogarr/core/contract";
import {
  canRejoin,
  ForbiddenError,
  householdPolicy,
  isInviteRole,
  NotFoundError,
  PolicyError,
  RateLimitedError,
  type HouseholdStatus,
  type HouseholdType,
  type MemberRole,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import type { Actor } from "@/core/kernel";
import { clientKey, consumeRateLimit, INVITE_CLAIM_RULE, INVITE_PREVIEW_RULE } from "@/core/rate-limit";
import { inviteStatusOf, type InviteCreator } from "./invites.service";
import { lookupHashOf, sameHash } from "./token";

// Lado público de una invitación (docs/spec/01-nucleo.md, RF-NUC-47 y RF-NUC-48): quien llega
// con el enlace todavía NO es miembro, así que no hay contexto de hogar. Se lee con el Kysely
// sin acotar y cada consulta lleva a mano el hash del token o el `householdId` de la
// invitación ya resuelta; las escrituras del canje van por el cliente acotado a ese hogar.

/** Por qué un enlace no sirve, en el orden de RF-NUC-47; `closed`: el hogar ya no admite miembros. */
export type ResolvedInviteStatus = "valid" | "revoked" | "expired" | "exhausted" | "closed";

export interface ResolvedInvite {
  status: ResolvedInviteStatus;
  invite: {
    id: string;
    householdId: string;
    role: MemberRole;
    maxUses: number;
    usedCount: number;
    expiresAt: Date;
    revokedAt: Date | null;
    createdAt: Date;
  };
  household: { id: string; name: string; type: HouseholdType; status: HouseholdStatus };
  creator: InviteCreator | null;
}

const STATUS_BY_STATE = { VALID: "valid", REVOKED: "revoked", EXPIRED: "expired", EXHAUSTED: "exhausted" } as const;

/**
 * ÚNICA resolución de un token de invitación: la usan la vista previa, el canje y el
 * registro. Devuelve `null` si el token no existe (o no es de clase `MEMBER`: la clase
 * `GUEST` está aplazada); si existe, dice si sirve y, si no, por qué.
 *
 * `db` es el Kysely sin acotar o una transacción suya (el canje vuelve a resolver con el
 * hogar bloqueado).
 */
export async function resolveInvite(token: string, now: Date, db: Kysely<DB> = getRootDb()): Promise<ResolvedInvite | null> {
  const hash = lookupHashOf(token);
  if (hash === null) return null;
  const row = await db
    .selectFrom("core_household_invite")
    .select(["id", "householdId", "tokenHash", "kind", "role", "maxUses", "usedCount", "expiresAt", "revokedAt", "createdByMemberId", "createdAt"])
    .where("tokenHash", "=", hash)
    .executeTakeFirst();
  if (!row || !sameHash(row.tokenHash, hash) || row.kind !== "MEMBER") return null;

  const household = await db.selectFrom("core_household").select(["id", "name", "type", "status"]).where("id", "=", row.householdId).executeTakeFirst();
  if (!household) return null;
  const creator = row.createdByMemberId
    ? ((await db
        .selectFrom("core_member")
        .select(["displayName", "role", "status"])
        .where("householdId", "=", row.householdId)
        .where("id", "=", row.createdByMemberId)
        .executeTakeFirst()) ?? null)
    : null;

  let status: ResolvedInviteStatus = STATUS_BY_STATE[inviteStatusOf(row, creator, now)];
  // Un enlace que por sí mismo valdría no sirve si el hogar ya no admite miembros nuevos.
  if (status === "valid" && (household.status !== "ACTIVE" || !householdPolicy(household.type).allowsInvites)) status = "closed";

  const { id, householdId, role, maxUses, usedCount, expiresAt, revokedAt, createdAt } = row;
  return { status, invite: { id, householdId, role, maxUses, usedCount, expiresAt, revokedAt, createdAt }, household, creator };
}

async function consume(scope: string, rule: typeof INVITE_CLAIM_RULE, clientIp: string | null, now: Date): Promise<void> {
  const verdict = await consumeRateLimit(`${scope}:${clientKey(clientIp)}`, rule, now);
  if (!verdict.allowed) throw new RateLimitedError("Demasiados intentos", { retryAfterSeconds: verdict.retryAfterSeconds });
}

export interface InviteRequestOptions {
  clientIp: string | null;
  now: Date;
}

/**
 * Vista previa de `/i/{token}` (RF-NUC-47): no consume usos ni une a nadie. Un token
 * desconocido responde 404. SIN sesión solo se devuelve el estado del enlace: el nombre del
 * hogar, quién invita y el rol solo se enseñan a un usuario con sesión, y solo si el enlace
 * sirve o si ya es miembro.
 */
export async function previewInvite(token: string, actor: Actor | null, options: InviteRequestOptions): Promise<InvitePreview> {
  await consume("invite-preview", INVITE_PREVIEW_RULE, options.clientIp, options.now);
  const resolved = await resolveInvite(token, options.now);
  if (!resolved) throw new NotFoundError("Invitación no encontrada");
  const preview: InvitePreview = { status: resolved.status };
  if (!actor?.userId) return preview;

  const membership = await getRootDb()
    .selectFrom("core_member")
    .select("id")
    .where("householdId", "=", resolved.household.id)
    .where("userId", "=", actor.userId)
    .where("status", "=", "ACTIVE")
    .executeTakeFirst();
  preview.alreadyMember = membership !== undefined;
  if (membership) preview.householdId = resolved.household.id;
  if (resolved.status === "valid" || membership) {
    preview.kind = "MEMBER";
    preview.household = { name: resolved.household.name, type: resolved.household.type };
    preview.role = resolved.invite.role;
    if (resolved.creator) preview.invitedBy = resolved.creator.displayName;
  }
  return preview;
}

const REJECTIONS: Record<Exclude<ResolvedInviteStatus, "valid">, [code: string, message: string]> = {
  revoked: ["INVITE_REVOKED", "La invitación se ha revocado"],
  expired: ["INVITE_EXPIRED", "La invitación ha caducado"],
  exhausted: ["INVITE_EXHAUSTED", "La invitación ya se ha usado"],
  closed: ["INVITE_CLOSED", "El hogar ya no admite nuevos miembros"],
};

export interface ClaimInviteOptions extends InviteRequestOptions {
  /** Tope de miembros activos por hogar de la instancia (`FOGARR_MAX_MEMBERS`). */
  maxMembers: number;
}

/**
 * Canje de una invitación (RF-NUC-48): une al usuario de la sesión al hogar con EXACTAMENTE
 * el rol de la invitación. Todo ocurre en una transacción con la fila del hogar bloqueada:
 *
 *  - quien ya es miembro activo recibe `alreadyMember: true` y no consume ningún uso
 *    (repetir el canje es inocuo, aunque el enlace ya esté agotado);
 *  - el uso se consume con un `UPDATE` condicional (`usedCount < maxUses`, sin revocar, sin
 *    caducar): de dos canjes simultáneos del último uso gana uno y el otro recibe 409
 *    `INVITE_EXHAUSTED`;
 *  - el tope de miembros se recomprueba dentro (RF-NUC-31); si no cabe, la transacción se
 *    deshace y el uso no se gasta;
 *  - quien salió del hogar recupera su misma fila; quien fue expulsado, solo con una
 *    invitación creada después de su expulsión (RF-NUC-40).
 *
 * TODO(core/events): emitir `core.member.joined` y notificar a `OWNER` y `ADMIN` cuando
 * existan el bus de eventos y las notificaciones (RF-NUC-48).
 */
export async function claimInvite(token: string, actor: Actor, options: ClaimInviteOptions): Promise<InviteClaim> {
  const userId = actor.userId;
  // Solo una persona con cuenta y sesión: ni invitados ni claves de API.
  if (!userId || actor.kind !== "user") throw new ForbiddenError("Hace falta una sesión de usuario");
  await consume("invite-claim", INVITE_CLAIM_RULE, options.clientIp, options.now);
  const found = await resolveInvite(token, options.now);
  if (!found) throw new NotFoundError("Invitación no encontrada");
  const householdId = found.household.id;
  const { now } = options;

  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      // Serializa los canjes y las altas del mismo hogar (RF-NUC-31) y fija su estado.
      await trx.selectFrom("core_household").select("id").where("id", "=", householdId).forUpdate().executeTakeFirstOrThrow();
      const resolved = await resolveInvite(token, now, trx);
      if (!resolved) throw new NotFoundError("Invitación no encontrada");
      const db = tenantDb(trx, householdId);

      const existing = await db.selectFrom("core_member").select(["id", "status", "leftAt"]).where("userId", "=", userId).executeTakeFirst();
      if (existing?.status === "ACTIVE") return { householdId, alreadyMember: true };

      if (resolved.status !== "valid") {
        const [code, message] = REJECTIONS[resolved.status];
        throw new PolicyError(code, message);
      }
      const { role } = resolved.invite;
      // Defensa en profundidad: la base de datos ya impide `OWNER` (CHECK de la tabla).
      if (!isInviteRole(role)) throw new NotFoundError("Invitación no encontrada");
      if (existing && !canRejoin({ status: existing.status, leftAt: existing.leftAt }, resolved.invite)) {
        throw new PolicyError("MEMBER_REMOVED", "Hace falta una invitación creada después de la expulsión");
      }

      const consumed = await db
        .updateTable("core_household_invite")
        .set((eb) => ({ usedCount: eb("usedCount", "+", 1), updatedAt: now }))
        .where("id", "=", resolved.invite.id)
        .whereRef("usedCount", "<", "maxUses")
        .where("revokedAt", "is", null)
        .where("expiresAt", ">", now)
        .executeTakeFirst();
      if (consumed.numUpdatedRows !== 1n) throw new PolicyError(...REJECTIONS.exhausted);

      const cap = householdPolicy(resolved.household.type).maxActiveMembers ?? options.maxMembers;
      const active = await db.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").execute();
      if (active.length >= cap) throw new PolicyError("HOUSEHOLD_FULL", "El hogar ha alcanzado el máximo de miembros");

      if (existing) {
        await db.updateTable("core_member").set({ status: "ACTIVE", role, leftAt: null, updatedAt: now }).where("id", "=", existing.id).execute();
      } else {
        const user = await trx.selectFrom("core_user").select("name").where("id", "=", userId).executeTakeFirst();
        if (!user) throw new NotFoundError("Usuario no encontrado");
        await db
          .insertInto("core_member")
          .values({ id: createId(), userId, displayName: user.name, role, joinedAt: now, createdAt: now, updatedAt: now })
          .execute();
      }
      return { householdId, alreadyMember: false };
    });
}
