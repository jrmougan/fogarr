import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { deleteHousehold } from "@/core/household-removal";
import { cascadingTables, dumpDatabase, emptyTablesOf, fillHousehold, householdTables, type FilledIds, type RowOverrides } from "@/core/testing/fill-household";
import { createTestHousehold, integrationDatabaseAvailable, integrationDb, useFreshDatabase, type FreshDatabase, type TestHousehold } from "@/core/testing/integration";

// RF-NUC-28 contra el esquema ENTERO: una tabla de hogar nueva entra sola en estas pruebas, y si el
// borrado no la alcanza, fallan.

const DAY = "2030-01-05";
const HEX = () => [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Lo que piden los CHECK y los disparadores diferidos de cada tabla. */
const overrides: RowOverrides = {
  core_member: () => [{ userId: null }, { userId: null, status: "LEFT", role: "OWNER", leftAt: new Date() }],
  core_attachment_link: () => ({ role: "receipt" }),
  core_contact: () => ({ kinds: ["other"] }),
  core_document: () => ({ kind: "other", subjectModule: null }),
  core_household_export: () => ({ status: "PENDING" }),
  core_household_invite: () => ({ role: "MEMBER" }),
  core_idempotency_key: () => ({ responseStatus: 200, lockedUntil: null }),
  core_reminder: () => ({ dueDate: DAY, title: "Tarea" }),
  core_sync_change: () => ({ audience: ["x"] }),
  expenses_budget: () => ({ validFrom: "2030-01-01" }),
  expenses_budget_alert: () => ({ month: "2030-01-01" }),
  expenses_category: () => ({ isSystem: false }),
  expenses_import_tombstone: () => ({ importFingerprint: HEX() }),
  expenses_guardian_transfer: (ids) => ({ guardianMemberId: ids["core_member"]?.[1], supportCents: -1, triggerCents: 0 }),
  expenses_ledger_account: (ids) => [{}, { memberId: ids["core_member"]?.[1] }],
  expenses_ledger_entry: (ids) => [{ amountCents: 1 }, { amountCents: -1, accountId: ids["expenses_ledger_account"]?.[1] }],
  expenses_ledger_transaction: () => ({ kind: "EXPENSE", settlementId: null, guardianTransferId: null }),
  expenses_member_guardian: (ids) => ({ guardianMemberId: ids["core_member"]?.[1] }),
  expenses_receipt_scan: () => ({ status: "SUCCEEDED", provider: "gemini" }),
  expenses_receipt_scan_request: () => ({ status: "PENDING" }),
  expenses_recurring_series: () => ({ unit: "MONTH", anchorDay: 5, splitStrategy: "EQUAL" }),
  expenses_settlement: (ids) => ({ toMemberId: ids["core_member"]?.[1], status: "PENDING", resolvedByMemberId: null }),
  expenses_split_charge: (ids) => ({ guardianMemberId: ids["core_member"]?.[1] }),
  lists_item: () => ({ isChecked: true }),
  lists_list: () => ({ visibility: "PRIVATE" }),
  // Con su plantilla y sin pausar: al caer la plantilla, la regla no puede impedir el borrado.
  lists_recurrence: () => ({ mode: "APPEND_TEMPLATE" }),
  maintenance_task: () => ({ nextDueDate: DAY, anchorDate: DAY, seriesDate: DAY }),
  maintenance_task_template: () => ({ isSystem: false, title: "Plantilla" }),
  pets_care_log: () => ({ slot: "08:00" }),
  pets_care_task: () => ({ daysOfWeek: [1], timesOfDay: ["08:00"] }),
  pets_medication: () => ({ schedule: "DAILY_TIMES", timesOfDay: ["08:00"] }),
  pets_supply: () => ({ packageQuantity: 1, dailyConsumption: 1 }),
  vehicles_insurance_policy: () => ({ startDate: DAY, endDate: "2031-01-05" }),
  vehicles_service_plan: () => ({ intervalMonths: 12 }),
};

describe.skipIf(!integrationDatabaseAvailable())("borrar un hogar: todas las tablas (PostgreSQL)", () => {
  let database: FreshDatabase;
  let home: TestHousehold;
  let other: TestHousehold;
  let filled: FilledIds;
  let tables: string[];

  const remove = (householdId: string) =>
    integrationDb()
      .transaction()
      .execute(async (trx) => {
        await trx.selectFrom("core_household").select("id").where("id", "=", householdId).forUpdate().executeTakeFirstOrThrow();
        await deleteHousehold(trx, householdId, { now: new Date() });
      });

  beforeAll(async () => {
    database = await useFreshDatabase("fogarr_removal");
    home = await createTestHousehold({ modules: [] });
    other = await createTestHousehold({ modules: [] });
    tables = await householdTables();
    filled = await fillHousehold(home, overrides);
    await fillHousehold(other, overrides);
    for (const { userId, householdId } of [home, other]) {
      await integrationDb()
        .insertInto("core_api_key")
        .values({ id: createId(), userId, name: "Guion", keyHash: HEX(), prefix: "fgr_abcd", scopeHouseholdId: householdId, expiresAt: new Date("2031-01-01") })
        .execute();
      await integrationDb().insertInto("core_rate_limit").values({ key: `household-export:${householdId}`, count: 1, windowStart: new Date() }).execute();
    }
  });

  afterAll(async () => {
    await database?.drop();
  });

  it("RF-NUC-28 (estructura): toda tabla con householdId cae en cascada al borrar su hogar", async () => {
    expect(tables.length).toBeGreaterThan(80);
    expect(await cascadingTables()).toEqual(tables);
  });

  it("RF-NUC-28 (datos): con datos en TODAS las tablas de hogar no queda ni rastro, y otro hogar igual no cambia en nada", async () => {
    // Antes: ninguna tabla vacía, o la prueba no diría nada de ella.
    for (const { householdId } of [home, other]) expect(await emptyTablesOf(householdId, tables)).toEqual([]);
    const traces = [home.householdId, home.memberId, ...Object.values(filled).flat()];
    const before = await dumpDatabase(traces);
    expect(Object.keys(before.named)).toEqual(expect.arrayContaining(tables));

    await remove(home.householdId);

    const after = await dumpDatabase(traces);
    // Solo la anotación de sus ficheros, que quita `core.household.purgeFiles`.
    expect(Object.keys(after.named)).toEqual(["core_household_removal"]);
    const { core_security_event: events = [], ...rest } = after.rest;
    const { core_security_event: previous = [], ...untouched } = before.rest;
    expect(rest).toEqual(untouched);
    // La clave de API limitada al hogar deja dicho en el historial de su dueño por qué ya no vale.
    const added = events.filter((line) => !previous.includes(line)).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(added).toEqual([expect.objectContaining({ userId: home.userId, kind: "apiKey.revoked", detail: { apiKeyId: expect.any(String), reason: "HOUSEHOLD_DELETED" } })]);
  });

  it("RF-NUC-28 (atómico): si la transacción se deshace, el hogar queda entero y sin apuntar sus ficheros", async () => {
    const before = await dumpDatabase([]);
    await expect(
      integrationDb()
        .transaction()
        .execute(async (trx) => {
          await deleteHousehold(trx, other.householdId, { now: new Date() });
          throw new Error("se deshace");
        }),
    ).rejects.toThrow("se deshace");
    expect(await dumpDatabase([])).toEqual(before);
    await expect(integrationDb().transaction().execute((trx) => deleteHousehold(trx, createId(), { now: new Date() }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await dumpDatabase([])).toEqual(before);
  });
});
