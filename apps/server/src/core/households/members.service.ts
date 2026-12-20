import { revokeHouseholdApiKeys } from "@/core/api-keys";
import type { Member, MemberCreateInput, MemberRemoveOutput, MemberUpdateInput, Page } from "@fogarr/core/contract";
import {
  canRemoveMember,
  checkRoleChange,
  ForbiddenError,
  householdPolicy,
  NotFoundError,
  PolicyError,
  type MemberRole,
  type MemberStatus,
} from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { instantFromDb, type TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritable } from "@/core/permissions";
import { leaveRotations, unassignMember } from "@/core/reminders";
import { inHouseholdTransaction } from "./household-row";

// Miembros de un hogar (docs/spec/01-nucleo.md, apartado 3.4). Todo se lee y se escribe con
// el cliente acotado: un `memberId` de otro hogar no encuentra fila y responde 404.

const MEMBER_COLUMNS = ["id", "displayName", "avatar", "color", "role", "status", "userId", "joinedAt", "leftAt"] as const;

interface MemberRow {
  id: string;
  displayName: string;
  avatar: string | null;
  color: string | null;
  role: MemberRole;
  status: MemberStatus;
  userId: string | null;
  joinedAt: Date;
  leftAt: Date | null;
}

const memberRef = (memberId: string) => ({ moduleId: "core", entityType: "member", entityId: memberId }) as const;

/** Nunca sale el `userId`, el correo ni nada de la cuenta: solo si tiene cuenta. */
function toMember(ctx: HouseholdContext, row: MemberRow): Member {
  return {
    id: row.id,
    displayName: row.displayName,
    avatar: row.avatar,
    color: row.color,
    role: row.role,
    status: row.status,
    hasAccount: row.userId !== null,
    isSelf: row.id === ctx.member.id,
    joinedAt: instantFromDb(row.joinedAt),
    leftAt: instantFromDb(row.leftAt),
  };
}

/**
 * Miembros del hogar en orden estable: `joinedAt` ascendente y, a igualdad, `id` (RF-NUC-30).
 * TODO(core/households): el correo de cada miembro para `ADMIN` o superior (RF-NUC-30); hoy
 * no se devuelve a nadie.
 */
export async function listMembers(ctx: HouseholdContext, input: { includeInactive?: boolean | undefined }): Promise<Page<Member>> {
  let query = ctx.db.selectFrom("core_member").select(MEMBER_COLUMNS).orderBy("joinedAt", "asc").orderBy("id", "asc");
  if (!input.includeInactive) query = query.where("status", "=", "ACTIVE");
  const rows = await query.execute();
  return { items: rows.map((row) => toMember(ctx, row)), nextCursor: null };
}

async function activeMember(db: TenantDb, memberId: string): Promise<MemberRow> {
  const row = await db.selectFrom("core_member").select(MEMBER_COLUMNS).where("id", "=", memberId).where("status", "=", "ACTIVE").executeTakeFirst();
  if (!row) throw new NotFoundError("Miembro no encontrado");
  return row;
}

async function countActive(db: TenantDb, role?: MemberRole): Promise<number> {
  let query = db.selectFrom("core_member").select("id").where("status", "=", "ACTIVE");
  if (role) query = query.where("role", "=", role);
  return (await query.execute()).length;
}

/** Siempre queda al menos un `OWNER` activo (RF-NUC-35). Se llama con el hogar bloqueado. */
async function assertNotLastOwner(db: TenantDb, target: MemberRow): Promise<void> {
  if (target.role !== "OWNER") return;
  if ((await countActive(db, "OWNER")) <= 1) throw new PolicyError("LAST_OWNER", "El hogar no puede quedarse sin propietario");
}

export interface MemberLimits {
  /** Tope de miembros activos por hogar de la instancia (`FOGARR_MAX_MEMBERS`). */
  maxMembers: number;
}

/**
 * Añade un miembro sin cuenta (RF-NUC-32): un niño, una persona mayor. Solo `MEMBER` o
 * `LIMITED`. El tope de miembros se comprueba con el hogar bloqueado (RF-NUC-31): dos altas
 * simultáneas en el último hueco dejan entrar a una.
 */
export async function createManagedMember(
  ctx: HouseholdContext,
  input: MemberCreateInput,
  limits: MemberLimits,
): Promise<Member> {
  requirePermission(ctx, "core.member.createManaged");
  const policy = householdPolicy(ctx.household.type);
  if (!policy.allowsManagedMembers) throw new PolicyError("POLICY_NOT_ALLOWED", "Este tipo de hogar no admite miembros sin cuenta");
  const cap = policy.maxActiveMembers ?? limits.maxMembers;
  const row: MemberRow = {
    id: createId(),
    displayName: input.displayName,
    avatar: null,
    color: null,
    role: input.role ?? "MEMBER",
    status: "ACTIVE",
    userId: null,
    joinedAt: ctx.now,
    leftAt: null,
  };
  await inHouseholdTransaction(ctx, async (tx) => {
    await tx.lock();
    if ((await countActive(tx.db)) >= cap) throw new PolicyError("HOUSEHOLD_FULL", "El hogar ha alcanzado el máximo de miembros");
    await tx.db
      .insertInto("core_member")
      .values({ id: row.id, displayName: row.displayName, role: row.role, joinedAt: ctx.now, createdAt: ctx.now, updatedAt: ctx.now })
      .execute();
    await emit(ctx, "core.member.joined", { memberId: row.id, role: row.role, via: "managed" }, { tx: tx.db, ref: memberRef(row.id), summaryParams: { name: { member: row.id } } });
  });
  return toMember(ctx, row);
}

/**
 * Cambia el nombre o el rol de un miembro (RF-NUC-34, RF-NUC-35, RF-NUC-41). El nombre
 * propio lo cambia cualquiera; el de otro miembro y cualquier rol exigen
 * `core.member.manage`, y el rol además pasa por `checkRoleChange`.
 */
export async function updateMember(
  ctx: HouseholdContext,
  input: MemberUpdateInput & { memberId: string },
): Promise<Member> {
  const self = input.memberId === ctx.member.id;
  if (self && input.role === undefined) requireWritable(ctx);
  else requirePermission(ctx, "core.member.manage");

  return inHouseholdTransaction(ctx, async (tx) => {
    await tx.lock();
    const target = await activeMember(tx.db, input.memberId);
    const role = input.role ?? target.role;
    if (role !== target.role) {
      const verdict = checkRoleChange({
        actorRole: ctx.member.role,
        self,
        targetRole: target.role,
        targetHasAccount: target.userId !== null,
        newRole: role,
      });
      if (verdict === "forbidden") throw new ForbiddenError("Sin permiso para ese cambio de rol", { permission: "core.member.manage" });
      if (verdict === "policy") throw new PolicyError("POLICY_NOT_ALLOWED", "Un miembro sin cuenta solo puede ser MEMBER o LIMITED");
      await assertNotLastOwner(tx.db, target);
    }
    const displayName = input.displayName ?? target.displayName;
    await tx.db.updateTable("core_member").set({ displayName, role, updatedAt: ctx.now }).where("id", "=", target.id).execute();
    if (role !== target.role) {
      await emit(
        ctx,
        "core.member.roleChanged",
        { memberId: target.id, from: target.role, to: role },
        {
          tx: tx.db,
          ref: memberRef(target.id),
          summaryParams: { name: { member: target.id }, from: { i18n: `core.member.roles.${target.role}` }, to: { i18n: `core.member.roles.${role}` } },
        },
      );
    }
    if (displayName !== target.displayName) {
      await emit(ctx, "core.member.updated", { memberId: target.id, changes: { displayName: { from: target.displayName, to: displayName } } }, { tx: tx.db });
    }
    return toMember(ctx, { ...target, displayName, role });
  });
}

export interface RemoveMemberOptions {
  /** Nombre con el que queda un miembro anonimizado, ya traducido («Antiguo miembro»). */
  anonymousName: string;
}

/**
 * ÚNICA ruta de baja. Sobre uno mismo es salir del hogar (`LEFT`, RF-NUC-37): vale también en
 * un hogar archivado y no exige permiso. Sobre otro es expulsar (`REMOVED`, RF-NUC-38) y
 * exige `core.member.manage`. La fila nunca se borra.
 */
export async function removeMember(
  ctx: HouseholdContext,
  input: { memberId: string; anonymize?: boolean | undefined },
  options: RemoveMemberOptions,
): Promise<MemberRemoveOutput> {
  const self = input.memberId === ctx.member.id;
  if (self) {
    requirePermission(ctx, "core.household.read");
    if (ctx.household.type === "PERSONAL") throw new PolicyError("POLICY_NOT_ALLOWED", "No se puede salir del hogar personal");
  } else {
    requirePermission(ctx, "core.member.manage");
  }

  return inHouseholdTransaction(ctx, async (tx) => {
    await tx.lock();
    const target = await activeMember(tx.db, input.memberId);
    if (!self && !canRemoveMember(ctx.member.role, target.role)) {
      throw new ForbiddenError("Sin permiso para expulsar a ese miembro", { permission: "core.member.manage" });
    }
    await assertNotLastOwner(tx.db, target);
    const status = self ? "LEFT" : "REMOVED";
    // Solo se anonimiza a quien no tiene cuenta; la respuesta dice si se aplicó DE VERDAD.
    const anonymized = !self && input.anonymize === true && target.userId === null;
    await tx.db
      .updateTable("core_member")
      .set({ status, leftAt: ctx.now, updatedAt: ctx.now, ...(anonymized ? { displayName: options.anonymousName } : {}) })
      .where("id", "=", target.id)
      .execute();
    await emit(
      ctx,
      "core.member.left",
      { memberId: target.id, reason: status },
      { tx: tx.db, ref: memberRef(target.id), summaryParams: { name: { member: target.id }, reason: status } },
    );
    // Efectos de la baja (RF-NUC-39): sus claves de API limitadas a este hogar quedan
    // revocadas en la misma transacción.
    if (target.userId !== null) await revokeHouseholdApiKeys(tx.global, { userId: target.userId, householdId: ctx.householdId }, { now: ctx.now, ip: null });
    // Deja de estar asignado a los recordatorios pendientes.
    await unassignMember(tx.db, target.id);
    // Sale de los turnos (RF-NUC-168 g); si alguno se queda sin nadie, avisa a OWNER y ADMIN.
    await leaveRotations(tx.db, target.id, { now: ctx.now, actorMemberId: ctx.member.id });
    // TODO(core/households): los efectos que dependen de piezas sin construir (RF-NUC-39):
    // borrar sus preferencias y feeds ICS.
    return { id: target.id, status, anonymized };
  });
}
