import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { createTestHousehold, integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase } from "@/core/testing/integration";

// `core/0023`: cuándo estuvo archivado cada hogar, que antes se deducía de la actividad.
describe.skipIf(!integrationDatabaseAvailable())("última pausa por archivado (PostgreSQL)", () => {
  let database: FreshDatabase;
  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_pauses");
  });
  afterAll(async () => database?.drop());

  it("RF-NUC-114 (migración): los hogares existentes quedan con la misma pausa que se deducía de la actividad", async () => {
    type Status = "ACTIVE" | "SETTLING" | "ARCHIVED";
    /** La regla que aplicaba `reminderPauses`: de los 20 últimos cambios, la última reapertura y el archivado anterior a ella. */
    const old = (history: ReadonlyArray<{ at: Date; from: Status; to: Status }>) => {
      const changes = [...history].reverse().slice(0, 20);
      const reopened = changes.findIndex((item) => item.from === "ARCHIVED");
      const archived = reopened < 0 ? undefined : changes.slice(reopened + 1).find((item) => item.to === "ARCHIVED");
      return archived ? [archived.at.toISOString(), (changes[reopened] as { at: Date }).at.toISOString()] : null;
    };
    const until = (...states: Status[]) => states.slice(1).map((to, index) => ({ at: new Date(Date.UTC(2028, 0, index + 1)), from: states[index] as Status, to }));
    const many: Status[] = Array.from({ length: 20 }, (_, index) => (index % 2 === 0 ? "ACTIVE" : "SETTLING"));
    const histories = [
      [],
      until("ACTIVE", "SETTLING", "ACTIVE"),
      until("ACTIVE", "ARCHIVED"),
      until("ACTIVE", "ARCHIVED", "ACTIVE"),
      until("ACTIVE", "ARCHIVED", "ACTIVE", "ARCHIVED"),
      until("ACTIVE", "ARCHIVED", "ACTIVE", "ARCHIVED", "SETTLING", "ACTIVE"),
      // El archivado queda justo fuera de los 20 últimos, y justo dentro.
      until("ACTIVE", "ARCHIVED", ...many),
      until("ACTIVE", "ARCHIVED", ...many.slice(1)),
      // Sin su archivado (un hogar importado).
      until("ARCHIVED", "ACTIVE"),
    ];
    const homes: string[] = [];
    for (const history of histories) {
      const { householdId } = await createTestHousehold({ modules: [] });
      homes.push(householdId);
      const status = (value: Status) => ({ i18n: `core.activity.status.${value}` });
      const rows = history.map((item) => ({
        id: createId(),
        householdId,
        actorKind: "user",
        event: "core.household.statusChanged",
        summaryKey: "core.activity.household.statusChanged",
        summaryParams: JSON.stringify({ from: status(item.from), to: status(item.to) }),
        createdAt: item.at,
      }));
      if (rows.length > 0) await integrationDb().insertInto("core_activity").values(rows).execute();
    }
    const migration = readFileSync(path.resolve(import.meta.dirname, "../../../migrations/core/0023_household_last_archive.sql"), "utf8");
    const backfill = migration.slice(migration.indexOf('WITH "change" AS'));
    expect(backfill).toMatch(/^WITH "change" AS/);
    await sql.raw(backfill).execute(integrationDb());
    for (const [index, id] of homes.entries()) {
      const row = await integrationDb().selectFrom("core_household").select(["lastArchivedAt", "lastReopenedAt"]).where("id", "=", id).executeTakeFirstOrThrow();
      const pause = row.lastArchivedAt && row.lastReopenedAt ? [row.lastArchivedAt.toISOString(), row.lastReopenedAt.toISOString()] : null;
      expect(pause, `historia ${index}`).toEqual(old(histories[index] as ReturnType<typeof until>));
    }
    expect(histories.map((history) => old(history) !== null)).toEqual([false, false, false, true, true, true, false, true, false]);
  });
});
