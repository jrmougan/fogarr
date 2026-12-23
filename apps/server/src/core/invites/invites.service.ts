import type { Invite, InviteCreated, InviteCreateInput, Page } from "@fogarr/core/contract";
import {
  canInviteWithRole,
  evaluateInvite,
  ForbiddenError,
  householdPolicy,
  isValidInviteExpiry,
  NotFoundError,
  PolicyError,
  ValidationError,
  type InviteStatus,
  type MemberRole,
  type MemberStatus,
} from "@fogarr/core/kernel";
import type { Transaction } from "kysely";
import { createId } from "@fogarr/core/lib/ids";
import { instantFromDb, type DB } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { householdNotWritable, requirePermission } from "@/core/permissions";
import { generateInviteToken } from "./token";

// Invitaciones de un hogar, vistas por quien las gestiona (docs/spec/01-nucleo.md, RF-NUC-45
// y RF-NUC-46). Todo se lee y se escribe con el cliente acotado: un `inviteId` de otro hogar
// no encuentra fila y responde 404. Ninguna función devuelve ni registra el token: solo
// `createInvite`, una vez.

/** Columnas que salen de la tabla. `tokenHash` NO está: nada de este servicio lo necesita. */
const INVITE_COLUMNS = [
  "id",
  "tokenPrefix",
  "kind",
  "role",
  "maxUses",
  "usedCount",
  "expiresAt",
  "revokedAt",
  "createdByMemberId",
  "createdAt",
] as const;

interface InviteRow {
  id: string;
  tokenPrefix: string;
  kind: "MEMBER" | "GUEST";
  role: MemberRole;
  maxUses: number;
  usedCount: number;
  expiresAt: Date;
  revokedAt: Date | null;
  createdByMemberId: string | null;
  createdAt: Date;
}

const inviteRef = (inviteId: string) => ({ moduleId: "core", entityType: "invite", entityId: inviteId }) as const;
const roleParam = (role: MemberRole) => ({ role: { i18n: `core.member.roles.${role}` } });

export interface InviteCreator {
  displayName: string;
  role: MemberRole;
  status: MemberStatus;
  /** Su cuenta está desactivada (RF-NUC-18). Sin decir, no lo está. */
  accountDisabled?: boolean;
}

/**
 * Estado de una invitación (RF-NUC-46). Además de revocada, caducada o agotada, una
 * invitación deja de valer si quien la creó ya no podría crearla (salió, fue expulsado o
 * perdió el rol, o tiene la cuenta desactivada): así nunca concede un rol superior al que tiene HOY su autor. Se muestra
 * como `REVOKED`.
 */
export function inviteStatusOf(
  invite: { revokedAt: Date | null; expiresAt: Date; usedCount: number; maxUses: number; role: MemberRole },
  creator: Pick<InviteCreator, "role" | "status" | "accountDisabled"> | null,
  now: Date,
): InviteStatus {
  const status = evaluateInvite(invite, now);
  if (status !== "VALID") return status;
  const entitled = creator !== null && creator.status === "ACTIVE" && !creator.accountDisabled && canInviteWithRole(creator.role, invite.role);
  return entitled ? "VALID" : "REVOKED";
}

function toInvite(row: InviteRow, creator: InviteCreator | null, now: Date): Invite {
  return {
    id: row.id,
    tokenPrefix: row.tokenPrefix,
    kind: row.kind,
    role: row.role,
    maxUses: row.maxUses,
    usedCount: row.usedCount,
    expiresAt: instantFromDb(row.expiresAt),
    status: inviteStatusOf(row, creator, now),
    createdBy: creator && row.createdByMemberId ? { memberId: row.createdByMemberId, displayName: creator.displayName } : null,
    createdAt: instantFromDb(row.createdAt),
    revokedAt: instantFromDb(row.revokedAt),
    claimMember: null,
  };
}

async function creatorsOf(ctx: HouseholdContext, rows: readonly InviteRow[]): Promise<Map<string, InviteCreator>> {
  const ids = [...new Set(rows.map((row) => row.createdByMemberId).filter((id): id is string => id !== null))];
  if (ids.length === 0) return new Map();
  const members = await ctx.db.selectFrom("core_member").select(["id", "displayName", "role", "status"]).where("id", "in", ids).execute();
  return new Map(members.map((member) => [member.id, member]));
}

/**
 * Invitaciones del hogar, de la más reciente a la más antigua (RF-NUC-46). Vale también con
 * el hogar archivado.
 */
export async function listInvites(ctx: HouseholdContext): Promise<Page<Invite>> {
  requirePermission(ctx, "core.member.invite", { evenArchived: true });
  const rows = await ctx.db.selectFrom("core_household_invite").select(INVITE_COLUMNS).orderBy("createdAt", "desc").orderBy("id", "desc").execute();
  const creators = await creatorsOf(ctx, rows);
  return {
    items: rows.map((row) => toInvite(row, (row.createdByMemberId && creators.get(row.createdByMemberId)) || null, ctx.now)),
    nextCursor: null,
  };
}

/**
 * Crea un enlace de invitación de clase `MEMBER` (RF-NUC-45): exige `core.member.invite`, un
 * hogar `ACTIVE` que admita invitaciones (el personal no: RF-NUC-20) y un rol que quien
 * invita pueda conceder (`ADMIN`, solo un `OWNER`; `OWNER`, nadie). Devuelve el token en
 * claro: es la única vez que existe fuera de quien lo recibe.
 *
 * TODO(core/invites): clase `GUEST` (hogares efímeros, aplazados), `claimMemberId`
 * (RF-NUC-33, v1) y envío por correo con `sentToEmail` (RF-NUC-49, v1).
 * Emite `core.invite.created` (sin el token ni su prefijo) en la misma transacción.
 */
export async function createInvite(ctx: HouseholdContext, input: InviteCreateInput): Promise<InviteCreated> {
  requirePermission(ctx, "core.member.invite");
  if (!householdPolicy(ctx.household.type).allowsInvites || ctx.household.type === "EPHEMERAL") {
    throw new PolicyError("POLICY_NOT_ALLOWED", "Este tipo de hogar no admite invitaciones");
  }
  if (ctx.household.status !== "ACTIVE") throw householdNotWritable();
  const role = input.role ?? "MEMBER";
  if (!canInviteWithRole(ctx.member.role, role)) {
    throw new ForbiddenError("Sin permiso para invitar con ese rol", { permission: "core.member.invite" });
  }
  const expiresAt = new Date(input.expiresAt);
  if (!isValidInviteExpiry(expiresAt, ctx.now)) {
    throw new ValidationError("La caducidad debe ser futura y como mucho a 30 días", { field: "expiresAt" });
  }
  const { token, hash, prefix } = generateInviteToken();
  const row: InviteRow = {
    id: createId(),
    tokenPrefix: prefix,
    kind: "MEMBER",
    role,
    maxUses: input.maxUses ?? 1,
    usedCount: 0,
    expiresAt,
    revokedAt: null,
    createdByMemberId: ctx.member.id,
    createdAt: ctx.now,
  };
  await ctx.db.transaction(async (tx) => {
    await tx
      .insertInto("core_household_invite")
      .values({
        id: row.id,
        tokenHash: hash,
        tokenPrefix: row.tokenPrefix,
        kind: row.kind,
        role: row.role,
        maxUses: row.maxUses,
        expiresAt: row.expiresAt,
        createdByMemberId: row.createdByMemberId,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .execute();
    await emit(ctx, "core.invite.created", { inviteId: row.id, kind: row.kind, role: row.role }, { tx, ref: inviteRef(row.id), summaryParams: roleParam(row.role) });
  });
  const creator: InviteCreator = { displayName: ctx.member.displayName, role: ctx.member.role, status: "ACTIVE" };
  return { ...toInvite(row, creator, ctx.now), token };
}

/**
 * Revoca las invitaciones vivas que creó una cuenta, en todos sus hogares: es parte de desactivarla
 * (RF-NUC-18). Con un enlace suyo guardado, volvería a entrar con otro correo.
 */
export async function revokeUserInvites(trx: Transaction<DB>, userId: string, now: Date): Promise<void> {
  await trx
    .updateTable("core_household_invite")
    .set({ revokedAt: now, updatedAt: now })
    .where("revokedAt", "is", null)
    .where("createdByMemberId", "in", (eb) => eb.selectFrom("core_member").select("id").where("userId", "=", userId))
    .execute();
}

/**
 * Revoca una invitación (RF-NUC-46): es inmediato y vale también con el hogar archivado.
 * Quien no podría crear una invitación con ese rol tampoco la revoca (un `ADMIN` no toca
 * las que conceden `ADMIN`). Revocar dos veces devuelve la misma invitación revocada.
 Emite `core.invite.revoked` solo si la revoca de verdad.
 */
export async function revokeInvite(ctx: HouseholdContext, input: { inviteId: string }): Promise<Invite> {
  requirePermission(ctx, "core.member.invite", { evenArchived: true });
  const row = await ctx.db.selectFrom("core_household_invite").select(INVITE_COLUMNS).where("id", "=", input.inviteId).executeTakeFirst();
  if (!row) throw new NotFoundError("Invitación no encontrada");
  if (!canInviteWithRole(ctx.member.role, row.role)) {
    throw new ForbiddenError("Sin permiso para revocar esa invitación", { permission: "core.member.invite" });
  }
  const creators = await creatorsOf(ctx, [row]);
  const creator = (row.createdByMemberId && creators.get(row.createdByMemberId)) || null;
  if (row.revokedAt !== null) return toInvite(row, creator, ctx.now);
  await ctx.db.transaction(async (tx) => {
    const updated = await tx
      .updateTable("core_household_invite")
      .set({ revokedAt: ctx.now, updatedAt: ctx.now })
      .where("id", "=", row.id)
      .where("revokedAt", "is", null)
      .executeTakeFirst();
    // Dos revocaciones simultáneas: solo la que cambia la fila emite.
    if (updated.numUpdatedRows !== 1n) return;
    await emit(ctx, "core.invite.revoked", { inviteId: row.id, kind: row.kind, role: row.role }, { tx, ref: inviteRef(row.id), summaryParams: roleParam(row.role) });
  });
  return toInvite({ ...row, revokedAt: ctx.now }, creator, ctx.now);
}
