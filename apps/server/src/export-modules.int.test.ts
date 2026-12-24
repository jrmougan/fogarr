import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { canAccessList } from "@fogarr/module-lists/domain/visibility";
import { tenantDb } from "@/core/db";
import type { ExportSink } from "@/core/kernel";
import { createTestHousehold, integrationDatabaseAvailable, integrationDb, removeTestHouseholds, type TestHousehold } from "@/core/testing/integration";
import { seedExpenses, systemCategoryId } from "@/modules/expenses/seed";
import { registry } from "@/modules/registry";

// `providers.export` de cada módulo contra PostgreSQL REAL (RF-NUC-134, RF-GAS-61, RF-LIS-34),
// con un destino falso: aquí se prueba QUÉ sale; el ZIP y `core.json` son del núcleo.

type Row = Record<string, unknown>;

interface Exported {
  collections: Record<string, Row[]>;
  entities: Record<string, string[]>;
  /** Todo lo que el módulo ha entregado, tal como llegaría al fichero. */
  text: string;
}

const HASH = "a".repeat(64);
const FINGERPRINT = "b".repeat(64);
const TOMBSTONE = "c".repeat(64);

describe.skipIf(!integrationDatabaseAvailable())("exportación de los módulos de un hogar (PostgreSQL)", () => {
  let home: TestHousehold;
  let other: TestHousehold;
  /** Otro miembro del mismo hogar que `home.memberId`, que es OWNER. */
  let mateId = "";

  async function runExport(moduleId: string, household: TestHousehold, memberId = household.memberId): Promise<Exported> {
    const exporter = await registry.manifests.find((manifest) => manifest.descriptor.id === moduleId)?.providers?.export?.();
    if (!exporter) throw new Error(`sin exportador: ${moduleId}`);
    const collections: Exported["collections"] = {};
    const entities: Exported["entities"] = {};
    const sink: ExportSink = {
      async collection(name, rows) {
        expect(collections, name).not.toHaveProperty(name);
        const target: Row[] = (collections[name] = []);
        for await (const row of rows) target.push(row as Row);
      },
      entities: (type, ids) => void (entities[type] ??= []).push(...ids),
    };
    await tenantDb(integrationDb(), household.householdId).transaction(
      async (db) => {
        const row = await db.selectFrom("core_household").select(["id", "type", "status", "timezone", "currency"]).executeTakeFirstOrThrow();
        await exporter.export({ householdId: household.householdId, household: row, memberId, db, now: new Date() }, sink);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    return { collections, entities, text: JSON.stringify({ collections, entities }) };
  }

  const ids = (rows: Row[] | undefined) => (rows ?? []).map((row) => row["id"] as string).sort();

  interface ExpenseIds {
    expenseId: string;
    categoryId: string;
    settlementId: string;
    seriesId: string;
    budgetId: string;
    scanId: string;
  }

  /** Un gasto de 10,01 € con todo lo que puede colgar de él, y el resto de entidades de Gastos. */
  async function seedExpense(household: TestHousehold, payer: string, partner: string, label: string): Promise<ExpenseIds> {
    const { householdId } = household;
    const made: ExpenseIds = { expenseId: createId(), categoryId: createId(), settlementId: createId(), seriesId: createId(), budgetId: createId(), scanId: createId() };
    const { expenseId, categoryId, settlementId, seriesId } = made;
    const [tagId, lineId, transactionId, accountA, accountB, attachmentId] = [createId(), createId(), createId(), createId(), createId(), createId()];
    await integrationDb()
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto("expenses_category").values({ id: categoryId, householdId, key: `propia_${label}`, name: `Categoría ${label}`, emoji: "x", icon: "Tag", hex: "#112233" }).execute();
        await trx.insertInto("expenses_tag").values({ id: tagId, householdId, name: `Etiqueta ${label}`, nameNormalized: `normalizada ${label}` }).execute();
        await trx.insertInto("expenses_member_profile").values({ id: createId(), householdId, memberId: payer, includeInDefaultSplit: true, defaultShares: 2 }).execute();
        await trx
          .insertInto("expenses_recurring_series")
          .values({ id: seriesId, householdId, amountCents: 1001, anchorDay: 5, categoryId, description: `Serie ${label}`, nextRunDate: "2030-02-05", startDate: "2030-01-05", unit: "MONTH", splitStrategy: "EQUAL", paidByMemberId: payer, tagIds: [tagId] })
          .execute();
        await trx.insertInto("expenses_recurring_split").values({ id: createId(), householdId, seriesId, memberId: payer }).execute();
        await trx
          .insertInto("expenses_expense")
          .values({
            id: expenseId, householdId, amountCents: 1001, currency: "EUR", date: "2030-01-05", description: `Gasto ${label}`, descriptionSearch: `buscable ${label}`,
            categoryId, paidByMemberId: payer, createdByMemberId: payer, splitStrategy: "EQUAL", clientInputHash: HASH, importFingerprint: FINGERPRINT,
          })
          .execute();
        await trx
          .insertInto("expenses_split")
          .values([
            { id: createId(), householdId, expenseId, memberId: payer, amountCents: 501 },
            { id: createId(), householdId, expenseId, memberId: partner, amountCents: 500 },
          ])
          .execute();
        await trx.insertInto("expenses_expense_tag").values({ id: createId(), householdId, expenseId, tagId }).execute();
        await trx.insertInto("expenses_receipt_line_item").values({ id: lineId, householdId, expenseId, position: 0, description: `Línea ${label}`, quantity: "1.5", unitPriceCents: 667, totalCents: 1001 }).execute();
        await trx.insertInto("expenses_receipt_line_assignee").values({ id: createId(), householdId, lineItemId: lineId, memberId: partner }).execute();
        await trx.insertInto("expenses_ledger_account").values([{ id: accountA, householdId, memberId: payer }, { id: accountB, householdId, memberId: partner }]).execute();
        await trx.insertInto("expenses_ledger_transaction").values({ id: transactionId, householdId, kind: "EXPENSE", dedupeKey: `expense:${expenseId}`, amountCents: 1001, postedDate: "2030-01-05", expenseId }).execute();
        await trx
          .insertInto("expenses_ledger_entry")
          .values([
            { id: createId(), householdId, transactionId, accountId: accountA, amountCents: 500 },
            { id: createId(), householdId, transactionId, accountId: accountB, amountCents: -500 },
          ])
          .execute();
        await trx.insertInto("expenses_settlement").values({ id: settlementId, householdId, fromMemberId: partner, toMemberId: payer, amountCents: 500, currency: "EUR", date: "2030-01-06" }).execute();
        await trx.insertInto("expenses_budget").values({ id: made.budgetId, householdId, categoryId, amountCents: 30000, validFrom: "2030-01-01" }).execute();
        await trx
          .insertInto("core_attachment")
          .values({ id: attachmentId, householdId, storageKey: `${attachmentId}.webp`, originalName: "ticket.webp", mimeType: "image/webp", sizeBytes: 1, sha256: "d".repeat(64) })
          .execute();
        await trx
          .insertInto("expenses_receipt_scan")
          .values({ id: made.scanId, householdId, attachmentId, expenseId, durationMs: 1, provider: "gemini", model: "m", rawResponse: `respuesta cruda ${label}`, status: "SUCCEEDED" })
          .execute();
        await trx.insertInto("expenses_receipt_scan_request").values({ id: createId(), householdId, attachmentId, expenseId, requestedByMemberId: payer }).execute();
        await trx.insertInto("expenses_import_tombstone").values({ id: createId(), householdId, importFingerprint: TOMBSTONE }).execute();
      });
    return made;
  }

  async function addList(household: TestHousehold, name: string, facts: { visibility: "HOUSEHOLD" | "PRIVATE" | "RESTRICTED"; by: string; archived?: boolean }, items = 1) {
    const id = createId();
    const { householdId } = household;
    await integrationDb()
      .insertInto("lists_list")
      .values({
        id, householdId, name, visibility: facts.visibility, createdByMemberId: facts.by,
        ownerMemberId: facts.visibility === "PRIVATE" ? facts.by : null, archivedAt: facts.archived ? new Date() : null,
      })
      .execute();
    const rows = Array.from({ length: items }, (_, index) => ({ id: createId(), householdId, listId: id, name: `${name} / ${index}`, sortOrder: index }));
    await integrationDb().insertInto("lists_item").values(rows).execute();
    return { id, name, itemIds: rows.map((row) => row.id).sort() };
  }

  beforeAll(async () => {
    home = await createTestHousehold();
    other = await createTestHousehold();
    mateId = createId();
    await integrationDb().insertInto("core_member").values({ id: mateId, householdId: home.householdId, displayName: "Otra persona", role: "MEMBER" }).execute();
    await seedExpenses({ db: integrationDb() } as Parameters<typeof seedExpenses>[0]);
  });

  afterAll(async () => {
    await removeTestHouseholds([home, other].filter(Boolean));
    await integrationDb().destroy();
  });

  it("RF-GAS-61: salen los gastos con sus partes y el resto de entidades, en céntimos, sin hashes ni lecturas, y nada de otro hogar", async () => {
    const otherMate = createId();
    await integrationDb().insertInto("core_member").values({ id: otherMate, householdId: other.householdId, displayName: "Ajena", role: "MEMBER" }).execute();
    const mine = await seedExpense(home, home.memberId, mateId, "propio");
    const foreign = await seedExpense(other, other.memberId, otherMate, "ajeno");

    const { collections, entities, text } = await runExport("expenses", home);

    expect(collections["expenses"]).toHaveLength(1);
    expect(collections["expenses"]?.[0]).toMatchObject({ id: mine.expenseId, amountCents: 1001, currency: "EUR", date: "2030-01-05", description: "Gasto propio", categoryId: mine.categoryId });
    const splits = collections["splits"] ?? [];
    expect(splits.map((row) => [row["expenseId"], row["memberId"], row["amountCents"]]).sort()).toEqual([[mine.expenseId, home.memberId, 501], [mine.expenseId, mateId, 500]].sort());
    expect((collections["ledgerEntries"] ?? []).map((row) => row["amountCents"]).sort()).toEqual([-500, 500]);
    for (const name of ["tags", "memberProfiles", "recurringSeries", "recurringSplits", "expenseTags", "receiptLineItems", "receiptLineAssignees", "settlements", "ledgerTransactions", "budgets"]) {
      expect(collections[name], name).toHaveLength(1);
    }
    expect(collections["ledgerAccounts"]).toHaveLength(2);

    // Las de sistema también: los gastos las referencian.
    expect(ids(collections["categories"])).toEqual(expect.arrayContaining([mine.categoryId, systemCategoryId("food")]));
    expect(entities).toMatchObject({ expense: [mine.expenseId], settlement: [mine.settlementId], recurringSeries: [mine.seriesId], budget: [mine.budgetId] });
    expect([...(entities["category"] ?? [])].sort()).toEqual(ids(collections["categories"]));

    for (const secret of [HASH, FINGERPRINT, TOMBSTONE, mine.scanId, "respuesta cruda", "buscable", "normalizada", `expense:${mine.expenseId}`, "clientInputHash", "importFingerprint", "dedupeKey", "householdId"]) {
      expect(text, secret).not.toContain(secret);
    }
    for (const leak of [other.householdId, other.memberId, otherMate, "ajeno", ...Object.values(foreign)]) expect(text, leak).not.toContain(leak);
  });

  it("RF-LIS-34: salen las listas que ve quien exporta, también las archivadas; de una privada o restringida ajena no queda rastro, ni para el OWNER", async () => {
    const me = home.memberId;
    const visible = [
      await addList(home, "Compra común", { visibility: "HOUSEHOLD", by: mateId }),
      await addList(home, "Archivada común", { visibility: "HOUSEHOLD", by: mateId, archived: true }),
      await addList(home, "Privada propia", { visibility: "PRIVATE", by: me }),
      await addList(home, "Restringida propia", { visibility: "RESTRICTED", by: me }),
    ];
    const hidden = [
      await addList(home, "Regalo sorpresa", { visibility: "PRIVATE", by: mateId }),
      await addList(home, "Regalo archivado", { visibility: "PRIVATE", by: mateId, archived: true }),
      await addList(home, "Restringida ajena", { visibility: "RESTRICTED", by: mateId }),
      await addList(other, "De otro hogar", { visibility: "HOUSEHOLD", by: other.memberId }),
    ];

    const { collections, entities, text } = await runExport("lists", home);
    expect(ids(collections["lists"])).toEqual(visible.map((list) => list.id).sort());
    expect(ids(collections["items"])).toEqual(visible.flatMap((list) => list.itemIds).sort());
    expect([...(entities["list"] ?? [])].sort()).toEqual(ids(collections["lists"]));
    expect([...(entities["listItem"] ?? [])].sort()).toEqual(ids(collections["items"]));
    for (const list of hidden) for (const trace of [list.id, list.name, ...list.itemIds]) expect(text, list.name).not.toContain(trace);

    // La condición SQL y la regla del dominio dicen lo mismo, para los dos miembros.
    const all = await integrationDb().selectFrom("lists_list").select(["id", "visibility", "ownerMemberId", "createdByMemberId", "sharedWithMemberIds"]).where("householdId", "=", home.householdId).execute();
    for (const memberId of [me, mateId]) {
      const exported = await runExport("lists", home, memberId);
      expect(ids(exported.collections["lists"])).toEqual(all.filter((row) => canAccessList(memberId, row)).map((row) => row.id).sort());
    }
  });

  it("RF-LIS-34, RF-LIS-20, RF-LIS-24, RF-LIS-27, RF-LIS-28: salen las secciones y la foto de lo que ve quien exporta, y los pasillos y artículos frecuentes del hogar, sin decir en qué listas se aprendieron", async () => {
    const [shared, hidden, foreign] = [
      await addList(home, "Maleta común", { visibility: "HOUSEHOLD", by: mateId }),
      await addList(home, "Escapada secreta", { visibility: "PRIVATE", by: mateId }),
      await addList(other, "Maleta ajena", { visibility: "HOUSEHOLD", by: other.memberId }),
    ];
    const sectionIds: string[] = [];
    for (const [household, list, name] of [[home, shared, "Aseo personal"], [home, hidden, "Regalo escondido"], [other, foreign, "Sección ajena"]] as const) {
      const section = { id: createId(), householdId: household.householdId, listId: list.id, name, sortOrder: 1 };
      await integrationDb().insertInto("lists_section").values(section).execute();
      await integrationDb().updateTable("lists_item").set({ sectionId: section.id }).where("listId", "=", list.id).execute();
      sectionIds.push(section.id);
    }
    const attachmentId = createId();
    await integrationDb().updateTable("lists_item").set({ photoAttachmentId: attachmentId, url: "https://tienda.example/bici", estimatedPriceCents: 1250 }).where("listId", "=", shared.id).execute();
    for (const [household, label] of [[home, "A granel"], [other, "Pasillo ajeno"]] as const) {
      const { householdId } = household;
      await integrationDb().insertInto("lists_aisle").values({ id: createId(), householdId, key: "c_granel0000", label, sortOrder: 1, keywords: ["nueces"] }).execute();
      await integrationDb()
        .insertInto("lists_item_history")
        .values({ id: createId(), householdId, type: "SHOPPING", normalizedName: `leche ${label}`, displayName: `Leche ${label}`, useCount: 3, lastUsedAt: new Date(), sourceListIds: ["lista-de-la-que-se-aprendio"] })
        .execute();
    }

    const { collections, entities, text } = await runExport("lists", home);
    expect(collections["sections"]).toEqual([expect.objectContaining({ id: sectionIds[0], listId: shared.id, name: "Aseo personal" })]);
    expect((collections["items"] ?? []).find((row) => row["listId"] === shared.id)).toMatchObject({ sectionId: sectionIds[0], photoAttachmentId: attachmentId, url: "https://tienda.example/bici", estimatedPriceCents: 1250 });
    expect(collections["aisles"]).toEqual([expect.objectContaining({ key: "c_granel0000", label: "A granel", keywords: ["nueces"] })]);
    expect(collections["itemHistory"]).toEqual([expect.objectContaining({ displayName: "Leche A granel", useCount: 3 })]);
    expect(entities["listItem"]).toEqual(expect.arrayContaining(shared.itemIds));
    for (const secret of [hidden.id, "Escapada", "Regalo escondido", sectionIds[1], "Sección ajena", sectionIds[2], "Pasillo ajeno", "sourceListIds", "lista-de-la-que-se-aprendio"]) expect(text, secret).not.toContain(secret);
    // Para quien es suya, sí.
    expect((await runExport("lists", home, mateId)).text).toContain("Regalo escondido");
  });

  it("RF-LIS-34 (más de una página): con más de 500 elementos salen todos, una sola vez, y ninguno de una lista oculta", async () => {
    const long = await addList(home, "Larga", { visibility: "HOUSEHOLD", by: mateId }, 1201);
    const hidden = await addList(home, "Larga oculta", { visibility: "PRIVATE", by: mateId }, 600);
    const { collections, text } = await runExport("lists", home);
    const items = (collections["items"] ?? []).filter((row) => row["listId"] === long.id);
    expect(ids(items)).toEqual(long.itemIds);
    expect(new Set(ids(collections["items"])).size).toBe(collections["items"]?.length);
    expect(text).not.toContain(hidden.id);
    expect(text).not.toContain("Larga oculta");
  });

  it("RF-NUC-134 (mascotas, vehículos y mantenimiento): cada módulo exporta lo del hogar y declara sus entidades", async () => {
    const created: Record<string, string> = {};
    for (const household of [home, other]) {
      const { householdId } = household;
      const [pet, vehicle, property] = [createId(), createId(), createId()];
      await integrationDb().insertInto("pets_pet").values({ id: pet, householdId, name: "Nube", speciesKey: "cat" }).execute();
      await integrationDb().insertInto("vehicles_vehicle").values({ id: vehicle, householdId, name: "Furgoneta", type: "CAR" }).execute();
      await integrationDb().insertInto("maintenance_property").values({ id: property, householdId, name: "Piso" }).execute();
      if (household === home) Object.assign(created, { pet, vehicle, property });
    }
    for (const [moduleId, collection, entity] of [["pets", "pets", "pet"], ["vehicles", "vehicles", "vehicle"], ["maintenance", "properties", "property"]] as const) {
      const { collections, entities } = await runExport(moduleId, home);
      expect(ids(collections[collection]), moduleId).toEqual([created[entity]]);
      expect(entities, moduleId).toEqual({ [entity]: [created[entity]] });
    }
  });
});
