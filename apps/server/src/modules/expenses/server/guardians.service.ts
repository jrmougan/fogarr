import { NotFoundError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { canBeGuardian, canHaveGuardians } from "@fogarr/module-expenses/domain/guardians";
import type { MemberGuardiansSetInput, MemberProfile } from "@fogarr/module-expenses/domain/types";
import type { TenantDb } from "@/core/db";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError, requireActiveHousehold } from "./errors";
import { loadGuardians, loadMembers } from "./members";
import { loadMemberProfiles } from "./settings.service";

/**
 * Bloquea el hogar en exclusiva. Todo el que escribe un gasto lo tiene en `FOR KEY SHARE` antes de leer
 * miembros y tutores (`lockActiveMembers`), y toda alta, baja o vinculación de una cuenta, en `FOR UPDATE`:
 * ninguno ve los tutores a medias, y dos cambios van de uno en uno. Es el PRIMER bloqueo de la
 * transacción: no se cruza con nadie.
 */
async function lockHousehold(tx: TenantDb): Promise<void> {
  await tx.selectFrom("core_household").select("id").forUpdate().execute();
}

/**
 * Fija los tutores económicos de un miembro sin cuenta (RF-GAS-19): la lista COMPLETA; vacía, los quita. Solo
 * cuenta para los gastos que se escriban después; los que ya hay conservan a quién se cargaron. Lo que
 * el miembro debiera de antes no cambia en el libro: `getBalances` lo suma a sus tutores mientras los tenga.
 */
export async function setGuardians(ctx: HouseholdContext, input: MemberGuardiansSetInput & { memberId: string }): Promise<MemberProfile> {
  requirePermission(ctx, "expenses.settings.manage");
  requireActiveHousehold(ctx);
  return ctx.db.transaction(async (tx) => {
    await lockHousehold(tx);
    const members = await loadMembers(tx);
    const dependent = members.find((member) => member.id === input.memberId);
    // Un miembro de otro hogar, uno que no existe y uno que ya salió dan la misma respuesta.
    if (!dependent?.active) throw new NotFoundError("Miembro no encontrado");
    if (!canHaveGuardians(dependent)) throw new ExpenseInputError("DEPENDENT_HAS_ACCOUNT", "Solo puede tener tutores un miembro sin cuenta");
    // En orden canónico y sin repetidos.
    const wanted = members.filter((member) => input.guardianMemberIds.includes(member.id));
    if (wanted.length !== new Set(input.guardianMemberIds).size || !wanted.every(canBeGuardian)) {
      throw new ExpenseInputError("GUARDIAN_INVALID", "Un tutor debe ser un miembro activo del hogar con cuenta");
    }

    const before = (await loadGuardians(tx, members)).get(dependent.id) ?? [];
    const after = wanted.map((member) => member.id);
    // Se sustituyen TODAS las filas, también la de un tutor que salió: si volviera, no debe serlo otra vez sin que nadie lo pida.
    await tx.deleteFrom("expenses_member_guardian").where("dependentMemberId", "=", dependent.id).execute();
    if (after.length > 0) {
      await tx
        .insertInto("expenses_member_guardian")
        .values(after.map((guardianMemberId) => ({ id: createId(), dependentMemberId: dependent.id, guardianMemberId, createdAt: ctx.now })))
        .execute();
    }
    if (before.join() !== after.join()) {
      await emit(
        ctx,
        "expenses.memberProfile.guardiansChanged",
        { memberId: dependent.id },
        {
          tx,
          ref: { moduleId: "core", entityType: "member", entityId: dependent.id },
          summaryParams: { member: { member: dependent.id } },
          changes: { guardians: { from: before, to: after } },
        },
      );
    }
    const profile = (await loadMemberProfiles(tx)).find((item) => item.memberId === dependent.id);
    if (!profile) throw new Error("El perfil recién escrito no aparece");
    return profile;
  });
}
