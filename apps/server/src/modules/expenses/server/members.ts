import { effectiveGuardians } from "@fogarr/module-expenses/domain/guardians";
import { DEFAULT_SHARES, defaultIncludeInSplit } from "@fogarr/module-expenses/domain/policy";
import { canonicalMemberOrder, type SplitProfile } from "@fogarr/module-expenses/domain/splits";
import type { TenantDb } from "@/core/db";

/** Lo que Gastos necesita saber de un miembro del hogar. */
export interface HouseholdMember {
  id: string;
  displayName: string;
  hasAccount: boolean;
  /** `false` si salió o fue expulsado: conserva sus partes y su saldo, pero no entra en repartos nuevos. */
  active: boolean;
  joinedAt: Date;
}

/**
 * TODOS los miembros del hogar, activos o no, en ORDEN CANÓNICO (`joinedAt` y, a igualdad,
 * `id` ascendentes; RF-GAS-16). `core_member` es una de las dos tablas del núcleo que un
 * módulo puede leer (02-arquitectura-modular.md, apartado 7).
 */
export async function loadMembers(db: TenantDb): Promise<HouseholdMember[]> {
  const rows = await db.selectFrom("core_member").select(["id", "displayName", "userId", "status", "joinedAt"]).execute();
  return canonicalMemberOrder(
    rows.map((row) => ({ id: row.id, displayName: row.displayName, hasAccount: row.userId !== null, active: row.status === "ACTIVE", joinedAt: row.joinedAt })),
  );
}

/**
 * Tutores que cuentan HOY, por miembro y en orden canónico (RF-GAS-19); quien no tiene no aparece. Quien
 * escriba un gasto con ellos los lee después de `lockActiveMembers`: `setGuardians` espera a que acabe.
 */
export async function loadGuardians(db: TenantDb, members: readonly HouseholdMember[]): Promise<Map<string, string[]>> {
  return effectiveGuardians(members, await db.selectFrom("expenses_member_guardian").select(["dependentMemberId", "guardianMemberId"]).execute());
}

/**
 * Perfil de reparto de cada miembro ACTIVO, en orden canónico (RF-GAS-18). Sin fila propia
 * valen los valores por defecto del dominio.
 */
export async function loadProfiles(db: TenantDb, members: readonly HouseholdMember[]): Promise<SplitProfile[]> {
  const rows = await db.selectFrom("expenses_member_profile").select(["memberId", "includeInDefaultSplit", "defaultShares"]).execute();
  const stored = new Map(rows.map((row) => [row.memberId, row]));
  return members
    .filter((member) => member.active)
    .map((member) => {
      const row = stored.get(member.id);
      return {
        memberId: member.id,
        includeInDefaultSplit: row ? row.includeInDefaultSplit : defaultIncludeInSplit(member),
        defaultShares: row ? row.defaultShares : DEFAULT_SHARES,
      };
    });
}
