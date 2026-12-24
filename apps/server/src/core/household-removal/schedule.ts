import type { Transaction } from "kysely";
import type { HouseholdPendingRemoval } from "@fogarr/core/contract";
import { HOUSEHOLD_REMOVAL_DAYS, NotFoundError } from "@fogarr/core/kernel";
import { createId } from "@fogarr/core/lib/ids";
import { toPlainDate } from "@fogarr/core/lib/dates";
import { instantFromDb, jsonb, tenantDb, type DB } from "@/core/db";
import { getRootDb } from "@/core/db/root";
import { requireWebActor } from "@/core/identity";
import { defineJob } from "@/core/jobs";
import { logger, type Actor } from "@/core/kernel";
import { discardMissedNotices } from "@/core/reminders";
import { deleteHousehold } from "./delete-household";
import { notifyPeople } from "./notify";
import { requestFilePurge } from "./purge-files";
import { retryOnDeadlock } from "./retry";

// Hogares a la espera de borrarse (RF-NUC-28). Con `removalDueAt` el hogar está CERRADO: no lo abre
// `loadHouseholdContext`, no lo visitan los trabajos, sus eventos y sus push esperan y sus invitaciones
// no existen. Aquí, lo único que se puede hacer con él: verlo, recuperarlo y borrarlo al vencer.

export const REMOVAL_DELAY_MS = HOUSEHOLD_REMOVAL_DAYS * 86_400_000;

/** Los enlaces de invitación vivos dejan de valer, y siguen sin valer si el hogar se recupera. */
async function revokeInvites(trx: Transaction<DB>, householdId: string, now: Date): Promise<void> {
  await trx.updateTable("core_household_invite").set({ revokedAt: now, updatedAt: now }).where("householdId", "=", householdId).where("revokedAt", "is", null).execute();
}

/** Las demás personas del hogar con cuenta, para avisarlas. */
async function othersOf(trx: Transaction<DB>, householdId: string, userId: string): Promise<string[]> {
  const rows = await trx.selectFrom("core_member").select("userId").where("householdId", "=", householdId).where("status", "=", "ACTIVE").where("userId", "is not", null).where("userId", "!=", userId).execute();
  return rows.flatMap((row) => (row.userId === null ? [] : [row.userId]));
}

/** Cierra el hogar y pone fecha a su borrado. Quien llama lo tiene bloqueado y ha comprobado que puede. */
export async function scheduleRemoval(trx: Transaction<DB>, target: { householdId: string; name: string; timezone: string; userId: string; clientIp: string | null; now: Date }): Promise<Date> {
  const { householdId, name, userId, now } = target;
  const dueAt = new Date(now.getTime() + REMOVAL_DELAY_MS);
  await trx.updateTable("core_household").set({ removalRequestedAt: now, removalDueAt: dueAt, removalRequestedByUserId: userId, updatedAt: now }).where("id", "=", householdId).execute();
  await revokeInvites(trx, householdId, now);
  await notifyPeople(trx, {
    userIds: await othersOf(trx, householdId, userId),
    notice: "householdRemovalScheduled",
    // El día en la zona del hogar: a medianoche UTC, que es como la escriben los textos con fecha.
    params: { household: name, date: Date.parse(`${toPlainDate(dueAt, target.timezone)}T00:00:00Z`) },
    now,
  });
  await trx
    .insertInto("core_security_event")
    .values({ id: createId(), userId, kind: "household.removalRequested", ip: target.clientIp, detail: jsonb({ household: name }), createdAt: now })
    .execute();
  return dueAt;
}

/** `householdRemovals.list`: los hogares a la espera de borrarse de los que soy `OWNER`. Nadie más los ve. */
export async function listPendingRemovals(actor: Actor): Promise<{ items: HouseholdPendingRemoval[]; nextCursor: null }> {
  const userId = requireWebActor(actor);
  const rows = await getRootDb()
    .selectFrom("core_member as m")
    .innerJoin("core_household as h", "h.id", "m.householdId")
    .where("m.userId", "=", userId)
    .where("m.status", "=", "ACTIVE")
    .where("m.role", "=", "OWNER")
    .where("h.removalDueAt", "is not", null)
    .select(["h.id", "h.name", "h.icon", "h.removalDueAt"])
    .orderBy("h.removalDueAt")
    .orderBy("h.id")
    .execute();
  return { items: rows.map((row) => ({ id: row.id, name: row.name, icon: row.icon, dueAt: instantFromDb(row.removalDueAt as Date) })), nextCursor: null };
}

/**
 * `householdRemovals.restore`: lo recupera cualquiera de sus `OWNER`, mientras no se haya borrado, aunque
 * el plazo haya vencido ya. Vuelve con el estado que tenía. Lo que vencía entretanto se trata como al
 * reabrir un hogar archivado (RF-NUC-86); si ya estaba archivado, eso lo hará quien lo reabra.
 */
export async function restoreHousehold(actor: Actor, householdId: string, options: { clientIp: string | null; now: Date }): Promise<{ id: string; restored: true }> {
  const userId = requireWebActor(actor);
  const { now, clientIp } = options;
  await retryOnDeadlock(() =>
    getRootDb()
      .transaction()
      .execute(async (trx) => {
        const household = await trx.selectFrom("core_household").select(["name", "status", "removalRequestedAt"]).where("id", "=", householdId).where("removalDueAt", "is not", null).forUpdate().executeTakeFirst();
        const owner = await trx.selectFrom("core_member").select("id").where("householdId", "=", householdId).where("userId", "=", userId).where("status", "=", "ACTIVE").where("role", "=", "OWNER").executeTakeFirst();
        // El mismo 404 para quien no es propietario: no se le dice que existe.
        if (!household?.removalRequestedAt || !owner) throw new NotFoundError("Hogar no encontrado");
        const from = household.removalRequestedAt;
        const paused = household.status !== "ARCHIVED";
        await trx
          .updateTable("core_household")
          .set({
            removalRequestedAt: null,
            removalDueAt: null,
            removalRequestedByUserId: null,
            updatedAt: now,
            ...(paused ? { lastArchivedAt: from, lastReopenedAt: now < from ? from : now } : {}),
          })
          .where("id", "=", householdId)
          .execute();
        // Uno creado por una petición que ya estaba en curso al cerrarse.
        await revokeInvites(trx, householdId, now);
        if (paused) await discardMissedNotices(tenantDb(trx, householdId), now);
        await notifyPeople(trx, { userIds: await othersOf(trx, householdId, userId), notice: "householdRestored", params: { household: household.name }, now });
        await trx
          .insertInto("core_security_event")
          .values({ id: createId(), userId, kind: "household.restored", ip: clientIp, detail: jsonb({ household: household.name }), createdAt: now })
          .execute();
      }),
  );
  logger.info({ householdId, userId }, "hogar recuperado antes de borrarse");
  return { id: householdId, restored: true };
}

export const REMOVE_DUE_JOB = "core.household.removeDue";

export interface RemoveDueResult {
  removed: number;
  failed: number;
}

/** Borra los hogares cuyo plazo ha vencido, cada uno en su transacción. Repetirla es inocuo. */
export async function removeDueHouseholds({ now, signal }: { now: Date; signal?: AbortSignal | undefined }): Promise<RemoveDueResult> {
  const result: RemoveDueResult = { removed: 0, failed: 0 };
  const root = getRootDb();
  const due = await root.selectFrom("core_household").select("id").where("removalDueAt", "<=", now).orderBy("removalDueAt").orderBy("id").execute();
  for (const { id } of due) {
    if (signal?.aborted) break;
    try {
      const removed = await retryOnDeadlock(() =>
        root.transaction().execute(async (trx) => {
          // Con el hogar bloqueado se vuelve a mirar: pueden haberlo recuperado.
          const household = await trx.selectFrom("core_household").select(["name", "removalRequestedByUserId as userId"]).where("id", "=", id).where("removalDueAt", "<=", now).forUpdate().executeTakeFirst();
          if (!household) return false;
          if (household.userId !== null) {
            await trx
              .insertInto("core_security_event")
              .values({ id: createId(), userId: household.userId, kind: "household.deleted", detail: jsonb({ household: household.name }), createdAt: now })
              .execute();
          }
          await deleteHousehold(trx, id, { now });
          return true;
        }),
      );
      if (!removed) continue;
      result.removed += 1;
      // El hogar ya no tiene actividad donde anotarlo: queda en el registro de la instancia.
      logger.info({ householdId: id }, "hogar borrado al vencer su plazo");
    } catch (err) {
      result.failed += 1;
      logger.error({ job: REMOVE_DUE_JOB, householdId: id, err }, "no se ha podido borrar un hogar con el plazo vencido");
    }
  }
  if (result.removed > 0) await requestFilePurge();
  return result;
}

/** Cada hora: borra los hogares con el plazo vencido. */
export const householdRemoveDueJob = defineJob({
  name: REMOVE_DUE_JOB,
  cron: "7 * * * *",
  handler: async () => async (_payload, run) => {
    const { failed } = await removeDueHouseholds(run);
    if (failed > 0) throw new Error(`${REMOVE_DUE_JOB}: ${failed} hogares sin borrar`);
  },
});
