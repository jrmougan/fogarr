import { sql } from "kysely";
import { expect, it } from "vitest";
import { getRootDb } from "@/core/db/root";
import { readInstanceSetting, writeInstanceSetting } from "@/core/instance";
import { integrationDatabaseAvailable, useFreshDatabase } from "@/core/testing/integration";
import { BACKUP_FAILURE_NOTICE_SETTING } from "./failure-notice";
import { RESET_SYNC_AFTER_RESTORE } from "./restore";

it.skipIf(!integrationDatabaseAvailable())("RF-NUC-28 (restaurar): un hogar que en la copia estaba a la espera de borrarse vuelve a tener 7 días enteros", async () => {
  const database = await useFreshDatabase("fogarr_restore_removal");
  try {
    const requested = new Date("2026-12-01T10:00:00Z");
    const row = { name: "Casa", type: "HOME" as const, timezone: "Europe/Madrid" };
    await getRootDb().insertInto("core_household").values([{ ...row, id: "h_espera", removalRequestedAt: requested, removalDueAt: new Date("2026-12-08T10:00:00Z") }, { ...row, id: "h_normal" }]).execute();
    const before = Date.now();
    await sql.raw(RESET_SYNC_AFTER_RESTORE).execute(getRootDb());
    const due = new Map((await getRootDb().selectFrom("core_household").select(["id", "removalDueAt"]).execute()).map((item) => [item.id, item.removalDueAt]));
    expect(due.get("h_normal")).toBeNull();
    const days = ((due.get("h_espera")?.getTime() ?? 0) - before) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
  } finally {
    await database.drop();
  }
});

it.skipIf(!integrationDatabaseAvailable())("RF-NUC-130 (restaurar): la copia que cierra una racha lleva dentro la marca de «ya avisado», y al restaurarla se quita", async () => {
  const database = await useFreshDatabase("fogarr_restore_notice");
  try {
    await writeInstanceSetting(getRootDb(), BACKUP_FAILURE_NOTICE_SETTING, { at: "2026-12-01T03:00:00.000Z" }, new Date());
    await sql.raw(RESET_SYNC_AFTER_RESTORE).execute(getRootDb());
    expect(await readInstanceSetting(BACKUP_FAILURE_NOTICE_SETTING)).toBeNull();
  } finally {
    await database.drop();
  }
});

it.skipIf(!integrationDatabaseAvailable())("RF-NUC-133 (restaurar): una copia pedida desde la web lleva su propia marca, y al restaurarla se quita", async () => {
  const database = await useFreshDatabase("fogarr_restore");
  try {
    const now = new Date();
    await writeInstanceSetting(getRootDb(), "backupRequest", { requestedAt: now.toISOString() }, now);
    await writeInstanceSetting(getRootDb(), "householdCreation", "adminOnly", now);
    await sql.raw(RESET_SYNC_AFTER_RESTORE).execute(getRootDb());
    expect(await readInstanceSetting("backupRequest")).toBeNull();
    expect(await readInstanceSetting("householdCreation")).toBe("adminOnly");
  } finally {
    await database.drop();
  }
});
