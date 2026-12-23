import type { Transaction } from "kysely";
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
import { instantFromDb, type DB, type TenantDb } from "@/core/db";
import { emit, emitFrom, type EventSource } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission, requireWritable, requirePerson, requireWritingActor } from "@/core/permissions";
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

async function countActive(db: TenantDb): Promise<number> {
  return (await db.selectFrom("core_member").select("id").where("status", "=", "ACTIVE").execute()).length;
}

/** Siempre queda al menos un `OWNER` activo (RF-NUC-35). Se llama con el hogar bloqueado. */
async function assertNotLastOwner(tx: { db: TenantDb; global: Transaction<DB> }, target: MemberRow): Promise<void> {
  if (target.role !== "OWNER") return;
  const others = await tx.db.selectFrom("core_member").select("userId").where("status", "=", "ACTIVE").where("role", "=", "OWNER").where("id", "!=", target.id).execute();
  const userIds = others.flatMap((owner) => owner.userId ?? []);
  // Uno con la cuenta desactivada no puede entrar: el hogar quedaría en manos de nadie. Bloqueadas, por si la desactivan a la vez.
  const enabled = userIds.length === 0 ? [] : await tx.global.selectFrom("core_user").select("id").where("id", "in", userIds).where("disabledAt", "is", null).orderBy("id").forShare().execute();
  if (enabled.length === 0) throw new PolicyError("LAST_OWNER", "El hogar no puede quedarse sin propietario");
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
      if (role === "OWNER") requirePerson(ctx.actor);
      const verdict = checkRoleChange({
        actorRole: ctx.member.role,
        self,
        targetRole: target.role,
        targetHasAccount: target.userId !== null,
        newRole: role,
      });
      if (verdict === "forbidden") throw new ForbiddenError("Sin permiso para ese cambio de rol", { permission: "core.member.manage" });
      if (verdict === "policy") throw new PolicyError("POLICY_NOT_ALLOWED", "Un miembro sin cuenta solo puede ser MEMBER o LIMITED");
      await assertNotLastOwner(tx, target);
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

/** Una baja ya decidida. */
export interface Departure {
  member: { id: string; userId: string | null };
  reason: "LEFT" | "REMOVED" | "ACCOUNT_DELETED";
  /** Nombre con el que queda; sin decirlo, el que tenía. */
  displayName?: string;
  source: Pick<EventSource, "householdId" | "actor" | "now">;
  /** Quien la hace, si es miembro. */
  actorMemberId: string | null;
}

/**
 * Efectos de TODA baja (RF-NUC-39): salir, expulsar y borrar la cuenta (RF-NUC-17). Va en la
 * transacción de quien llama, que ya tiene el hogar bloqueado y ha comprobado que puede irse. La fila
 * se conserva: sus gastos, saldos y registros no cambian.
 */
export async function applyDeparture(tx: { db: TenantDb; global: Transaction<DB> }, departure: Departure): Promise<void> {
  const { member, reason, source } = departure;
  const { now, householdId } = source;
  await tx.db
    .updateTable("core_member")
    .set({
      status: reason === "REMOVED" ? "REMOVED" : "LEFT",
      leftAt: now,
      updatedAt: now,
      ...(departure.displayName === undefined ? {} : { displayName: departure.displayName }),
      // Sin cuenta detrás: nadie puede volver a ocupar esta fila (RF-NUC-17 y RF-NUC-33).
      ...(reason === "ACCOUNT_DELETED" ? { userId: null } : {}),
    })
    .where("id", "=", member.id)
    .execute();
  await emitFrom(
    { ...source, db: tx.db },
    "core.member.left",
    { memberId: member.id, reason },
    { ref: memberRef(member.id), summaryParams: { name: { member: member.id }, reason } },
  );
  // Sus claves de API limitadas a este hogar quedan revocadas en la misma transacción.
  if (member.userId !== null) await revokeHouseholdApiKeys(tx.global, { userId: member.userId, householdId }, { now, ip: null });
  // Deja de estar asignado a los recordatorios pendientes.
  await unassignMember(tx.db, member.id);
  // Sale de los turnos (RF-NUC-168 g); si alguno se queda sin nadie, avisa a OWNER y ADMIN.
  await leaveRotations(tx.db, member.id, { now, actorMemberId: departure.actorMemberId });
  // Si vuelve, empieza con los avisos por defecto.
  if (member.userId !== null) await tx.db.deleteFrom("core_notification_preference").where("userId", "=", member.userId).execute();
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
    // Salir vale también en un hogar archivado, pero no con una clave de solo lectura (RF-NUC-141).
    requireWritingActor(ctx.actor);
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
    await assertNotLastOwner(tx, target);
    const status = self ? "LEFT" : "REMOVED";
    // Solo se anonimiza a quien no tiene cuenta; la respuesta dice si se aplicó DE VERDAD.
    const anonymized = !self && input.anonymize === true && target.userId === null;
    await applyDeparture(tx, {
      member: target,
      reason: status,
      ...(anonymized ? { displayName: options.anonymousName } : {}),
      source: { householdId: ctx.householdId, actor: { kind: ctx.actor.kind, memberId: ctx.member.id }, now: ctx.now },
      actorMemberId: ctx.member.id,
    });
    return { id: target.id, status, anonymized };
  });
}
