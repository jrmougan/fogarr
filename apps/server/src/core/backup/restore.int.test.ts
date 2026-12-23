import { sql } from "kysely";
import { expect, it } from "vitest";
import { getRootDb } from "@/core/db/root";
import { readInstanceSetting, writeInstanceSetting } from "@/core/instance";
import { integrationDatabaseAvailable, useFreshDatabase } from "@/core/testing/integration";
import { RESET_SYNC_AFTER_RESTORE } from "./restore";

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
