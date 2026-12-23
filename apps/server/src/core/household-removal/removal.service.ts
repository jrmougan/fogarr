import type { HouseholdRemoveInput } from "@fogarr/core/contract";
import { ConfirmNameMismatchError, ForbiddenError, householdPolicy, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { getRootDb } from "@/core/db/root";
import { confirmIdentity, requireWebActor, type IdentityCall } from "@/core/identity";
import { logger, type HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { lockUser } from "@/core/users";
import { retryOnDeadlock } from "./retry";
import { scheduleRemoval } from "./schedule";

/** Distingue mayúsculas; no, los espacios de los extremos ni cómo codifica las tildes cada teclado. */
function assertName(written: string, name: string): void {
  if (written.trim().normalize() !== name.trim().normalize()) throw new ConfirmNameMismatchError("El nombre escrito no es el del hogar");
}

/**
 * `households.remove` (RF-NUC-28): cierra el hogar en el acto para todos y lo deja a la espera de borrarse,
 * con 7 días para recuperarlo (`schedule.ts`). Vale también archivado o saldando cuentas. Exige `OWNER`, el nombre escrito y demostrar quién eres.
 */
export async function removeHousehold(ctx: HouseholdContext, input: HouseholdRemoveInput, call: IdentityCall): Promise<{ id: string; removed: true; dueAt: string }> {
  requirePermission(ctx, "core.household.delete");
  requireWebActor(call.actor);
  if (!householdPolicy(ctx.household.type).isDeletable) throw new PolicyError("POLICY_NOT_ALLOWED", "El hogar personal no se borra por separado");
  // Antes de la contraseña: equivocarse al escribir el nombre no gasta un intento.
  assertName(input.confirmName, ctx.household.name);
  const identity = await confirmIdentity(call, input.password);
  const { householdId, now } = ctx;

  const dueAt = await retryOnDeadlock(() =>
    getRootDb()
      .transaction()
      .execute(async (trx) => {
        // Hogar → cuenta: el mismo orden que borrar la cuenta (RF-NUC-17) y unirse a un hogar.
        const household = await trx.selectFrom("core_household").select(["name", "timezone"]).where("id", "=", householdId).where("removalDueAt", "is", null).forUpdate().executeTakeFirst();
        if (!household) throw new NotFoundError("Hogar no encontrado");
        await lockUser(trx, identity.userId);
        await identity.recheck(trx);
        const requester = await trx.selectFrom("core_member").select("role").where("householdId", "=", householdId).where("status", "=", "ACTIVE").where("userId", "=", identity.userId).executeTakeFirst();
        if (!requester) throw new NotFoundError("Hogar no encontrado");
        if (requester.role !== "OWNER") throw new ForbiddenError("Sin permiso", { permission: "core.household.delete" });
        assertName(input.confirmName, household.name);

        return scheduleRemoval(trx, { householdId, name: household.name, timezone: household.timezone, userId: identity.userId, clientIp: call.clientIp, now });
      }),
  );
  logger.info({ householdId, userId: identity.userId, dueAt }, "hogar cerrado a la espera de borrarse");
  return { id: householdId, removed: true, dueAt: dueAt.toISOString() };
}
