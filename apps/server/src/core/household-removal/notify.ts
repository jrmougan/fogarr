import type { Transaction } from "kysely";
import { tenantDb, type DB } from "@/core/db";
import { notifyFrom } from "@/core/notifications";

/**
 * Avisa a unas personas en su hogar `PERSONAL`: en el que se cierra ya no podrían leerlo. `notice` es la
 * última parte del tipo (`core.account.<notice>`) y de sus textos.
 */
export async function notifyPeople(
  trx: Transaction<DB>,
  target: { userIds: readonly string[]; notice: "householdRemovalScheduled" | "householdRestored"; params: Record<string, string | number>; now: Date },
): Promise<void> {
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
        type: `core.account.${target.notice}`,
        recipients: [memberId],
        titleKey: `core.notifications.${target.notice}.title`,
        bodyKey: `core.notifications.${target.notice}.body`,
        params: target.params,
      },
    );
  }
}
