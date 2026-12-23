import type { HouseholdSetTypeInput, HouseholdTransferInput } from "@fogarr/core/contract";
import { canChangeType, ForbiddenError, NotFoundError, PolicyError, type MemberRole } from "@fogarr/core/kernel";
import { emit } from "@/core/events";
import type { HouseholdContext } from "@/core/kernel";
import { confirmIdentity, requireWebActor, type IdentityCall } from "@/core/identity";
import { requirePermission, requireWritable } from "@/core/permissions";
import { inHouseholdTransaction } from "./household-row";

/**
 * `households.setType` (RF-NUC-26): un grupo pasa a hogar, y nada más. No activa ningún módulo: los de
 * `HOME` quedan disponibles porque `isModuleAllowed` mira el tipo. La transición se valida con la fila
 * bloqueada: de dos conversiones simultáneas, una.
 */
export async function setHouseholdType(ctx: HouseholdContext, input: HouseholdSetTypeInput): Promise<void> {
  requirePermission(ctx, "core.household.archive");
  // Ese permiso vale también archivado, para poder reabrir; cambiar el tipo, no.
  requireWritable(ctx);
  await inHouseholdTransaction(ctx, async (tx) => {
    const current = await tx.lock();
    if (!canChangeType(current.type, input.type)) {
      throw new PolicyError("INVALID_TYPE_CHANGE", "Solo un grupo puede convertirse en hogar", { from: current.type, to: input.type });
    }
    await tx.update({ type: input.type });
    await emit(ctx, "core.household.typeChanged", { from: current.type, to: input.type }, { tx: tx.db, ref: { moduleId: "core", entityType: "household", entityId: ctx.householdId } });
  });
}

const notAllowed = (message: string) => new PolicyError("POLICY_NOT_ALLOWED", message);

/**
 * `households.transferOwnership` (RF-NUC-35): el destino pasa a `OWNER` y quien la cede a `ADMIN`, en la
 * misma transacción. Los demás `OWNER`, si los hay, siguen igual. Todo se comprueba con el hogar
 * bloqueado: las bajas y los cambios de rol también lo bloquean, así que no se cede a quien se acaba de
 * ir ni cede quien ya no es `OWNER`. Quien la recibe puede borrar el hogar, así que pide lo mismo que
 * borrarlo: sesión web y demostrar quién eres.
 */
export async function transferOwnership(ctx: HouseholdContext, input: HouseholdTransferInput, call: IdentityCall): Promise<void> {
  requirePermission(ctx, "core.household.transferOwnership");
  requireWebActor(call.actor);
  if (ctx.household.type === "PERSONAL") throw notAllowed("El hogar personal no cambia de propietario");
  if (input.memberId === ctx.member.id) throw notAllowed("Ya eres quien tiene la propiedad");
  const identity = await confirmIdentity(call, input.password);
  await inHouseholdTransaction(ctx, async (tx) => {
    await tx.lock();
    const members = await tx.db.selectFrom("core_member").select(["id", "role", "userId"]).where("id", "in", [ctx.member.id, input.memberId]).where("status", "=", "ACTIVE").execute();
    const self = members.find((member) => member.id === ctx.member.id);
    if (self?.role !== "OWNER") throw new ForbiddenError("Sin permiso", { permission: "core.household.transferOwnership" });
    const target = members.find((member) => member.id === input.memberId);
    if (!target) throw new NotFoundError("Miembro no encontrado");
    if (target.userId === null) throw notAllowed("La propiedad solo pasa a un miembro con cuenta");
    // Las dos cuentas, siempre en el mismo orden: dos cesiones cruzadas no se bloquean entre sí. Una
    // desactivación simultánea del destino dejaría el hogar en manos de quien no puede entrar.
    const accounts = await tx.global.selectFrom("core_user").select(["id", "disabledAt"]).where("id", "in", [identity.userId, target.userId]).orderBy("id").forNoKeyUpdate().execute();
    await identity.recheck(tx.global);
    const account = accounts.find((user) => user.id === target.userId);
    if (!account || account.disabledAt !== null) throw notAllowed("La cuenta de ese miembro está desactivada");

    const change = async (memberId: string, from: MemberRole, to: MemberRole) => {
      if (from === to) return;
      await tx.db.updateTable("core_member").set({ role: to, updatedAt: ctx.now }).where("id", "=", memberId).execute();
      await emit(
        ctx,
        "core.member.roleChanged",
        { memberId, from, to },
        {
          tx: tx.db,
          ref: { moduleId: "core", entityType: "member", entityId: memberId },
          summaryParams: { name: { member: memberId }, from: { i18n: `core.member.roles.${from}` }, to: { i18n: `core.member.roles.${to}` } },
        },
      );
    };
    await change(target.id, target.role, "OWNER");
    await change(self.id, "OWNER", "ADMIN");
  });
}
