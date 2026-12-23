import { sql, type Kysely, type Transaction } from "kysely";
import type { InviteClaim, InvitePreview } from "@fogarr/core/contract";
import {
  canRejoin,
  ForbiddenError,
  householdPolicy,
  isClaimableMember,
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
import { emitFrom } from "@/core/events";
import { FIRST_STEPS_OPEN, openedUnlessKnown } from "@/core/first-steps";
import type { Actor } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { clientKey, consumeRateLimit, INVITE_CLAIM_RULE, INVITE_PREVIEW_RULE } from "@/core/rate-limit";
import { inviteStatusOf, type InviteCreator } from "./invites.service";
import { lookupHashOf, sameHash } from "./token";

// Lado público de una invitación (docs/spec/01-nucleo.md, RF-NUC-47 y RF-NUC-48): quien llega
// con el enlace todavía NO es miembro, así que no hay contexto de hogar. Se lee con el Kysely
// sin acotar y cada consulta lleva a mano el hash del token o el `householdId` de la
// invitación ya resuelta; las escrituras del canje van por el cliente acotado a ese hogar.

/**
 * Por qué un enlace no sirve, en el orden de RF-NUC-47; `closed`: el hogar ya no admite miembros;
 * `claimed`: la ficha que vinculaba ya tiene cuenta o su miembro ha salido (RF-NUC-33).
 */
export type ResolvedInviteStatus = "valid" | "revoked" | "expired" | "exhausted" | "closed" | "claimed";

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
  /** La ficha que ocupará quien la canjee (RF-NUC-33); `null` en una invitación normal. */
  claim: { memberId: string; displayName: string } | null;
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
    .select(["id", "householdId", "tokenHash", "kind", "role", "maxUses", "usedCount", "expiresAt", "revokedAt", "createdByMemberId", "createdAt", "claimMemberId"])
    .where("tokenHash", "=", hash)
    .executeTakeFirst();
  if (!row || !sameHash(row.tokenHash, hash) || row.kind !== "MEMBER") return null;

  const household = await db.selectFrom("core_household").select(["id", "name", "type", "status"]).where("id", "=", row.householdId).where("removalDueAt", "is", null).executeTakeFirst();
  // Tampoco si está a la espera de borrarse (RF-NUC-28): para quien tenga el enlace, ya no existe.
  if (!household) return null;
  const creator = row.createdByMemberId
    ? ((await db
        .selectFrom("core_member as m")
        .leftJoin("core_user as u", "u.id", "m.userId")
        .select((eb) => ["m.displayName", "m.role", "m.status", eb("u.disabledAt", "is not", null).$castTo<boolean>().as("accountDisabled")])
        .where("m.householdId", "=", row.householdId)
        .where("m.id", "=", row.createdByMemberId)
        .executeTakeFirst()) ?? null)
    : null;

  let status: ResolvedInviteStatus = STATUS_BY_STATE[inviteStatusOf(row, creator, now)];
  // Un enlace que por sí mismo valdría no sirve si el hogar ya no admite miembros nuevos.
  if (status === "valid" && (household.status !== "ACTIVE" || !householdPolicy(household.type).allowsInvites)) status = "closed";

  let role = row.role;
  let claim: ResolvedInvite["claim"] = null;
  if (row.claimMemberId !== null) {
    const member = await db.selectFrom("core_member").select(["displayName", "role", "status", "userId"]).where("householdId", "=", row.householdId).where("id", "=", row.claimMemberId).executeTakeFirst();
    // El rol que la ficha tiene HOY, no el de cuando se creó el enlace; nunca más que `MEMBER`.
    role = member?.role === "LIMITED" ? "LIMITED" : "MEMBER";
    claim = { memberId: row.claimMemberId, displayName: member?.displayName ?? "" };
    if (status === "valid" && !(member && isClaimableMember({ status: member.status, hasAccount: member.userId !== null }))) status = "claimed";
  }

  const { id, householdId, maxUses, usedCount, expiresAt, revokedAt, createdAt } = row;
  return { status, invite: { id, householdId, role, maxUses, usedCount, expiresAt, revokedAt, createdAt }, household, creator, claim };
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
  // También sin sesión: hay que avisar antes de crear la cuenta. De quién es la ficha, solo con ella.
  if (resolved.claim) preview.claim = true;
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
  if (resolved.claim && resolved.status === "valid") preview.claimMember = { displayName: resolved.claim.displayName };
  return preview;
}

const REJECTIONS: Record<Exclude<ResolvedInviteStatus, "valid">, [code: string, message: string]> = {
  revoked: ["INVITE_REVOKED", "La invitación se ha revocado"],
  expired: ["INVITE_EXPIRED", "La invitación ha caducado"],
  exhausted: ["INVITE_EXHAUSTED", "La invitación ya se ha usado"],
  closed: ["INVITE_CLOSED", "El hogar ya no admite nuevos miembros"],
  claimed: ["MEMBER_ALREADY_CLAIMED", "Ese miembro ya tiene una cuenta"],
};

export interface ClaimInviteOptions extends InviteRequestOptions {
  /** Tope de miembros activos por hogar de la instancia (`FOGARR_MAX_MEMBERS`). */
  maxMembers: number;
}

/** Una invitación abierta para unir a alguien: su hogar está BLOQUEADO en esta transacción. */
export interface InviteAdmission {
  householdId: string;
  resolved: ResolvedInvite;
  /** Cliente acotado al hogar de la invitación, sobre la transacción. */
  db: ReturnType<typeof tenantDb>;
  trx: Transaction<DB>;
  now: Date;
  maxMembers: number;
}

/**
 * Primer paso de TODA unión por invitación (canje y registro): bloquea la fila del hogar,
 * lo que serializa las uniones y las altas de miembros de ese hogar (RF-NUC-31), y vuelve a
 * resolver el token con el hogar ya bloqueado. `null` si el token no existe.
 */
export async function openInviteAdmission(trx: Transaction<DB>, token: string, options: { now: Date; maxMembers: number }): Promise<InviteAdmission | null> {
  const found = await resolveInvite(token, options.now, trx);
  if (!found) return null;
  const householdId = found.household.id;
  // El hogar puede haberse borrado entretanto (RF-NUC-28).
  if (!(await trx.selectFrom("core_household").select("id").where("id", "=", householdId).forUpdate().executeTakeFirst())) return null;
  const resolved = await resolveInvite(token, options.now, trx);
  if (!resolved) return null;
  return { householdId, resolved, db: tenantDb(trx, householdId), trx, now: options.now, maxMembers: options.maxMembers };
}

/** El enlace sirve AHORA (con el hogar bloqueado); si no, 409 con el motivo (RF-NUC-47). */
export function assertInviteUsable(admission: InviteAdmission): void {
  const { status, invite } = admission.resolved;
  if (status !== "valid") {
    const [code, message] = REJECTIONS[status];
    throw new PolicyError(code, message);
  }
  // Defensa en profundidad: la base de datos ya impide `OWNER` (CHECK de la tabla).
  if (!isInviteRole(invite.role)) throw new NotFoundError("Invitación no encontrada");
}

/** Queda sitio para un miembro activo más (RF-NUC-31); si no, 409 `HOUSEHOLD_FULL`. Quien ocupa una ficha no suma. */
export async function assertHouseholdHasRoom(admission: InviteAdmission): Promise<void> {
  if (admission.resolved.claim) return;
  const cap = householdPolicy(admission.resolved.household.type).maxActiveMembers ?? admission.maxMembers;
  const active = await admission.db.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").execute();
  if (active.length >= cap) throw new PolicyError("HOUSEHOLD_FULL", "El hogar ha alcanzado el máximo de miembros");
}

/**
 * Consume un uso y deja al usuario como miembro activo con EXACTAMENTE el rol de la
 * invitación. El uso se consume con un `UPDATE` condicional (`usedCount < maxUses`, sin
 * revocar, sin caducar): de dos uniones simultáneas del último uso gana una y la otra
 * recibe 409 `INVITE_EXHAUSTED`. `formerMemberId`: la fila que recupera quien vuelve (RF-NUC-40).
 * Abre sus primeros pasos (RF-NUC-04), salvo que quien vuelve ya los tuviera, abiertos o cerrados.
 *
 * Si la invitación vincula a un miembro sin cuenta (RF-NUC-33), ocupa su ficha tal como está: mismo
 * `id`, nombre, rol, `joinedAt` y todo lo que ya colgaba de ella.
 */
export async function admitMember(admission: InviteAdmission, member: { userId: string; displayName: string; formerMemberId?: string }): Promise<void> {
  const { db, now, resolved } = admission;
  const { role } = resolved.invite;
  const { claim } = resolved;
  const consumed = await db
    .updateTable("core_household_invite")
    .set((eb) => ({ usedCount: eb("usedCount", "+", 1), updatedAt: now }))
    .where("id", "=", resolved.invite.id)
    .whereRef("usedCount", "<", "maxUses")
    .where("revokedAt", "is", null)
    .where("expiresAt", ">", now)
    .executeTakeFirst();
  if (consumed.numUpdatedRows !== 1n) throw new PolicyError(...REJECTIONS.exhausted);
  const memberId = claim?.memberId ?? member.formerMemberId ?? createId();
  // Con el hogar ya bloqueado, la revisión es exacta: lo anotado antes de entrar no se le entrega
  // (RF-NUC-161), o recibiría identificadores de listas que ya eran privadas.
  const { syncRevision: syncFloorRevision } = await db.selectFrom("core_household").select("syncRevision").where("id", "=", admission.householdId).executeTakeFirstOrThrow();
  if (claim) {
    const linked = await db
      .updateTable("core_member")
      .set((eb) => ({ userId: member.userId, syncFloorRevision, preferences: openedUnlessKnown(sql`${eb.ref("preferences")}`), updatedAt: now }))
      .where("id", "=", memberId)
      .where("userId", "is", null)
      .where("status", "=", "ACTIVE")
      .executeTakeFirst();
    if (linked.numUpdatedRows !== 1n) throw new PolicyError(...REJECTIONS.claimed);
  } else if (member.formerMemberId) {
    await db.updateTable("core_member").set((eb) => ({ status: "ACTIVE", role, leftAt: null, syncFloorRevision, preferences: openedUnlessKnown(sql`${eb.ref("preferences")}`), updatedAt: now })).where("id", "=", memberId).execute();
  } else {
    await db
      .insertInto("core_member")
      .values({ id: memberId, userId: member.userId, displayName: member.displayName, role, syncFloorRevision, preferences: FIRST_STEPS_OPEN, joinedAt: now, createdAt: now, updatedAt: now })
      .execute();
  }
  // En la transacción de la unión (canje y registro): quien se une es su propio actor.
  await emitFrom(
    { householdId: admission.householdId, db, actor: { kind: "user", memberId }, now },
    "core.member.joined",
    { memberId, role, via: claim ? "claim" : "invite" },
    { ref: { moduleId: "core", entityType: "member", entityId: memberId }, summaryParams: { name: { member: memberId } } },
  );
  // Aviso a quienes administran el hogar (RF-NUC-48), en la misma transacción: si la unión
  // se deshace, no hay aviso. Quien se une no recibe el suyo aunque entre como `ADMIN`. El
  // nombre no se guarda: se resuelve al leer la bandeja.
  const admins = await db.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").where("role", "in", ["OWNER", "ADMIN"]).execute();
  await notifyFrom(
    { householdId: admission.householdId, db, actorMemberId: memberId, now },
    {
      type: "core.member.joined",
      recipients: admins.map((admin) => admin.id).filter((id) => id !== memberId),
      titleKey: "core.notifications.memberJoined.title",
      bodyKey: "core.notifications.memberJoined.body",
      params: { name: { member: memberId } },
      ref: { moduleId: "core", entityType: "member", entityId: memberId },
    },
  );
}

/**
 * Canje de una invitación (RF-NUC-48): une al usuario de la sesión al hogar con EXACTAMENTE
 * el rol de la invitación. Todo ocurre en una transacción con la fila del hogar bloqueada
 * (los mismos pasos que usa el registro con invitación, RF-NUC-10):
 *
 *  - quien ya es miembro activo recibe `alreadyMember: true` y no consume ningún uso
 *    (repetir el canje es inocuo, aunque el enlace ya esté agotado);
 *  - el estado del enlace y el tope de miembros (RF-NUC-31) se comprueban dentro, y el uso
 *    se consume con un `UPDATE` condicional (`admitMember`);
 *  - quien salió del hogar recupera su misma fila; quien fue expulsado, solo con una
 *    invitación creada después de su expulsión (RF-NUC-40).
 *
 * `admitMember` emite `core.member.joined` y avisa a `OWNER` y `ADMIN` en la misma transacción.
 */
export async function claimInvite(token: string, actor: Actor, options: ClaimInviteOptions): Promise<InviteClaim> {
  const userId = actor.userId;
  // Solo una persona con cuenta y sesión: ni invitados ni claves de API.
  if (!userId || actor.kind !== "user") throw new ForbiddenError("Hace falta una sesión de usuario");
  await consume("invite-claim", INVITE_CLAIM_RULE, options.clientIp, options.now);

  return getRootDb()
    .transaction()
    .execute(async (trx) => {
      const admission = await openInviteAdmission(trx, token, options);
      if (!admission) throw new NotFoundError("Invitación no encontrada");
      const { householdId, db } = admission;

      const existing = await db.selectFrom("core_member").select(["id", "status", "leftAt"]).where("userId", "=", userId).executeTakeFirst();
      if (existing?.status === "ACTIVE") return { householdId, alreadyMember: true };

      assertInviteUsable(admission);
      // Quien salió ya tiene su ficha y su historial en este hogar: no se funde con la de otra persona.
      if (existing && admission.resolved.claim) throw new PolicyError("CLAIM_HAS_MEMBERSHIP", "Ya tienes una ficha en este hogar");
      if (existing && !canRejoin({ status: existing.status, leftAt: existing.leftAt }, admission.resolved.invite)) {
        throw new PolicyError("MEMBER_REMOVED", "Hace falta una invitación creada después de la expulsión");
      }
      await assertHouseholdHasRoom(admission);

      const user = await trx.selectFrom("core_user").select("name").where("id", "=", userId).executeTakeFirst();
      if (!user) throw new NotFoundError("Usuario no encontrado");
      await admitMember(admission, { userId, displayName: user.name, ...(existing ? { formerMemberId: existing.id } : {}) });
      return { householdId, alreadyMember: false };
    });
}
