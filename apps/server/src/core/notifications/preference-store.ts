import type { Kysely } from "kysely";
import type { DB } from "@/core/db";
import type { PreferenceRow } from "./scope";

interface Owner {
  householdId: string;
  userId: string | null;
}

/** Preferencias de varios usuarios en varios hogares, de una vez. Sin acotar: solo para las entregas y la pantalla de la cuenta. */
export async function loadPreferences(root: Kysely<DB>, owners: readonly Owner[]): Promise<(owner: Owner) => readonly PreferenceRow[]> {
  const userIds = [...new Set(owners.flatMap((owner) => owner.userId ?? []))];
  const householdIds = [...new Set(owners.map((owner) => owner.householdId))];
  const rows =
    userIds.length === 0
      ? []
      : await root
          .selectFrom("core_notification_preference")
          .select(["userId", "householdId", "scope", "channel", "enabled"])
          .where("userId", "in", userIds)
          .where("householdId", "in", householdIds)
          .execute();
  const byOwner = new Map<string, PreferenceRow[]>();
  for (const { userId, householdId, ...row } of rows) {
    const key = `${householdId}:${userId}`;
    byOwner.set(key, [...(byOwner.get(key) ?? []), row]);
  }
  return (owner) => byOwner.get(`${owner.householdId}:${owner.userId}`) ?? [];
}
