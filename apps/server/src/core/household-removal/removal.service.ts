import type { Transaction } from "kysely";
import type { HouseholdRemoveInput } from "@fogarr/core/contract";
import { ConfirmNameMismatchError, ForbiddenError, householdPolicy, NotFoundError, PolicyError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { jsonb, tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { confirmIdentity, requireWebActor, type IdentityCall } from "@/core/identity";
import { logger, type HouseholdContext } from "@/core/kernel";
import { notifyFrom } from "@/core/notifications";
import { requirePermission } from "@/core/permissions";
import { lockUser } from "@/core/users";
import { deleteHousehold } from "./delete-household";
import { requestFilePurge } from "./purge-files";
import { retryOnDeadlock } from "./retry";

/** Distingue mayúsculas; no, los espacios de los extremos ni cómo codifica las tildes cada teclado. */
function assertName(written: string, name: string): void {
  if (written.trim().normalize() !== name.trim().normalize()) throw new ConfirmNameMismatchError("El nombre escrito no es el del hogar");
}

/**
 * Avisa a los demás miembros con cuenta en su hogar `PERSONAL`: en el que se borra ya no podrían leerlo.
 */
async function notifyFormerMembers(trx: Transaction<DB>, target: { userIds: readonly string[]; householdName: string; now: Date }): Promise<void> {
  if (target.userIds.length === 0) return;
  const personal = await trx
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .select(["m.id as memberId", "m.householdId"])
    .where("m.userId", "in", [...target.userIds])
    .where("m.status", "=", "ACTIVE")
    .where("h.type", "=", "PERSONAL")
    .orderBy("m.householdId")
    .execute();
  for (const { memberId, householdId } of personal) {
    await notifyFrom(
      { householdId, db: tenantDb(trx, householdId), actorMemberId: null, now: target.now, rootDb: trx },
      {
        type: "core.account.householdDeleted",
        recipients: [memberId],
        titleKey: "core.notifications.householdDeleted.title",
        bodyKey: "core.notifications.householdDeleted.body",
        params: { household: target.householdName },
      },
    );
  }
}

/**
 * `households.remove` (RF-NUC-28): borra el hogar con todos sus datos, inmediato y sin vuelta atrás. Vale
 * también archivado o saldando cuentas. Exige `OWNER`, el nombre escrito y demostrar quién eres.
 */
export async function removeHousehold(ctx: HouseholdContext, input: HouseholdRemoveInput, call: IdentityCall): Promise<{ id: string; removed: true }> {
  requirePermission(ctx, "core.household.delete");
  requireWebActor(call.actor);
  if (!householdPolicy(ctx.household.type).isDeletable) throw new PolicyError("POLICY_NOT_ALLOWED", "El hogar personal no se borra por separado");
  // Antes de la contraseña: equivocarse al escribir el nombre no gasta un intento.
  assertName(input.confirmName, ctx.household.name);
  const identity = await confirmIdentity(call, input.password);
  const { householdId, now } = ctx;

  await retryOnDeadlock(() =>
    getRootDb()
      .transaction()
      .execute(async (trx) => {
        // Hogar → cuenta: el mismo orden que borrar la cuenta (RF-NUC-17) y unirse a un hogar.
        const household = await trx.selectFrom("core_household").select(["name"]).where("id", "=", householdId).forUpdate().executeTakeFirst();
        if (!household) throw new NotFoundError("Hogar no encontrado");
        await lockUser(trx, identity.userId);
        await identity.recheck(trx);
        const members = await trx.selectFrom("core_member").select(["userId", "role"]).where("householdId", "=", householdId).where("status", "=", "ACTIVE").where("userId", "is not", null).execute();
        const requester = members.find((member) => member.userId === identity.userId);
        if (!requester) throw new NotFoundError("Hogar no encontrado");
        if (requester.role !== "OWNER") throw new ForbiddenError("Sin permiso", { permission: "core.household.delete" });
        assertName(input.confirmName, household.name);

        const others = members.flatMap(({ userId }) => (userId !== null && userId !== identity.userId ? [userId] : []));
        await notifyFormerMembers(trx, { userIds: others, householdName: household.name, now });
        await trx
          .insertInto("core_security_event")
          .values({ id: createId(), userId: identity.userId, kind: "household.deleted", ip: call.clientIp, detail: jsonb({ household: household.name }), createdAt: now })
          .execute();
        await deleteHousehold(trx, householdId, { now });
      }),
  );
  // El hogar ya no tiene actividad donde anotarlo: queda en el registro de la instancia.
  logger.info({ householdId, userId: identity.userId }, "hogar borrado");
  await requestFilePurge();
  return { id: householdId, removed: true };
}
