import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createId } from "@fogarr/core/lib/ids";
import { createTestHousehold, integrationDatabaseAvailable, integrationDb, removeTestHouseholds, withTriggersDisabled, type TestHousehold } from "@/core/testing/integration";
import { verifyHouseholdLedger, verifyLedgerCommand } from "../scripts/verify-ledger";

// Invariantes contables de Gastos respaldadas por PostgreSQL (docs/spec/02-gastos.md §4.4;
// migración `expenses/0010_ledger_invariants`; docs/cambios/2026-12-11-invariantes-contables-
// en-la-base-de-datos.md) y la orden `fogarr verify-ledger`. Se escribe con el Kysely sin
// acotar, como lo haría una edición a mano o un camino futuro que se saltase el servicio: la
// base de datos es la última barrera. Las sumas se comprueban AL COMMIT (disparadores
// diferidos), así que dentro de la transacción las sentencias sueltas sí se aceptan.

type Db = ReturnType<typeof integrationDb>;

describe.skipIf(!integrationDatabaseAvailable())("gastos: invariantes contables en la base de datos (PostgreSQL)", () => {
  const households: TestHousehold[] = [];
  let home: TestHousehold;
  let other: string;
  let categoryId: string;

  beforeAll(async () => {
    home = await createTestHousehold({ name: "Invariantes" });
    households.push(home);
    other = createId();
    await integrationDb().insertInto("core_member").values({ id: other, householdId: home.householdId, displayName: "Otra", role: "MEMBER" }).execute();
    categoryId = createId();
    await integrationDb()
      .insertInto("expenses_category")
      .values({ id: categoryId, householdId: home.householdId, key: "pruebas", name: "Pruebas", emoji: "x", icon: "x", hex: "#333333" })
      .execute();
  });

  afterAll(async () => {
    await removeTestHouseholds(households);
  });

  const now = new Date();
  const db = () => integrationDb();

  async function insertExpense(trx: Db, amountCents: number, splits: ReadonlyArray<[string, number]>, id = createId()): Promise<string> {
    await trx
      .insertInto("expenses_expense")
      .values({ id, householdId: home.householdId, description: "Cena", descriptionSearch: "cena", amountCents, currency: "EUR", date: "2026-03-01", categoryId, paidByMemberId: home.memberId, splitStrategy: "CUSTOM", createdAt: now, updatedAt: now })
      .execute();
    if (splits.length > 0) {
      await trx
        .insertInto("expenses_split")
        .values(splits.map(([memberId, cents]) => ({ id: createId(), householdId: home.householdId, expenseId: id, memberId, amountCents: cents, createdAt: now, updatedAt: now })))
        .execute();
    }
    return id;
  }

  async function account(trx: Db, memberId: string): Promise<string> {
    const found = await trx.selectFrom("expenses_ledger_account").select("id").where("householdId", "=", home.householdId).where("memberId", "=", memberId).executeTakeFirst();
    if (found) return found.id;
    const id = createId();
    await trx.insertInto("expenses_ledger_account").values({ id, householdId: home.householdId, memberId, createdAt: now, updatedAt: now }).execute();
    return id;
  }

  /** Asiento de un gasto pagado por el miembro principal con las entradas dadas. */
  async function insertTransaction(trx: Db, expenseId: string, amountCents: number, entries: ReadonlyArray<[string, number]>): Promise<string> {
    const id = createId();
    await trx
      .insertInto("expenses_ledger_transaction")
      .values({ id, householdId: home.householdId, kind: "EXPENSE", dedupeKey: `expense:${expenseId}`, amountCents, postedDate: "2026-03-01", expenseId, createdAt: now, updatedAt: now })
      .execute();
    for (const [memberId, cents] of entries) {
      await trx.insertInto("expenses_ledger_entry").values({ id: createId(), householdId: home.householdId, transactionId: id, accountId: await account(trx, memberId), amountCents: cents, createdAt: now }).execute();
    }
    return id;
  }

  /** Un gasto correcto de 1000 (400 / 600) con su asiento, ya confirmado. */
  async function balancedExpense(): Promise<{ expenseId: string; transactionId: string }> {
    return db()
      .transaction()
      .execute(async (trx) => {
        const expenseId = await insertExpense(trx, 1000, [[home.memberId, 400], [other, 600]]);
        const transactionId = await insertTransaction(trx, expenseId, 1000, [[home.memberId, 600], [other, -600]]);
        return { expenseId, transactionId };
      });
  }

  const rejectedAtCommit = (constraint: string) => expect.objectContaining({ code: "23514", constraint });

  it("RF-GAS-34 CA7 (§4.4, invariante 1): un gasto cuyas partes no suman el importe se rechaza al COMMIT y no queda nada", async () => {
    const id = createId();
    let statementsAccepted = false;
    await expect(
      db()
        .transaction()
        .execute(async (trx) => {
          await insertExpense(trx, 1000, [[home.memberId, 400], [other, 500]], id);
          statementsAccepted = true;
        }),
    ).rejects.toMatchObject(rejectedAtCommit("expenses_split_sum_check"));
    expect(statementsAccepted).toBe(true);
    expect(await db().selectFrom("expenses_expense").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();

    // Sin partes tampoco: la suma vacía es 0 y el importe siempre es > 0.
    await expect(db().transaction().execute((trx) => insertExpense(trx, 1000, []))).rejects.toMatchObject(rejectedAtCommit("expenses_split_sum_check"));
  });

  it("RF-GAS-34 CA7 (§4.4, invariante 1): cambiar el importe sin las partes, o quitar una parte, se rechaza; rehacer las partes en la misma transacción o borrar el gasto, no", async () => {
    const { expenseId } = await balancedExpense();
    await expect(db().updateTable("expenses_expense").set({ amountCents: 1200 }).where("id", "=", expenseId).execute()).rejects.toMatchObject(rejectedAtCommit("expenses_split_sum_check"));
    await expect(db().deleteFrom("expenses_split").where("expenseId", "=", expenseId).where("memberId", "=", other).execute()).rejects.toMatchObject(rejectedAtCommit("expenses_split_sum_check"));
    await expect(db().updateTable("expenses_split").set({ amountCents: 1 }).where("expenseId", "=", expenseId).where("memberId", "=", other).execute()).rejects.toMatchObject(
      rejectedAtCommit("expenses_split_sum_check"),
    );

    // Lo que hace el servicio al editar: borra y vuelve a escribir partes y asiento, todo junto.
    await db()
      .transaction()
      .execute(async (trx) => {
        await trx.updateTable("expenses_expense").set({ amountCents: 1200 }).where("id", "=", expenseId).execute();
        await trx.deleteFrom("expenses_split").where("expenseId", "=", expenseId).execute();
        await trx
          .insertInto("expenses_split")
          .values([
            { id: createId(), householdId: home.householdId, expenseId, memberId: home.memberId, amountCents: 600 },
            { id: createId(), householdId: home.householdId, expenseId, memberId: other, amountCents: 600 },
          ])
          .execute();
        await trx.deleteFrom("expenses_ledger_transaction").where("dedupeKey", "=", `expense:${expenseId}`).execute();
        await insertTransaction(trx, expenseId, 1200, [[home.memberId, 600], [other, -600]]);
      });
    // Un cambio que no toca el importe (la categoría, la nota) no vuelve a sumar nada.
    await db().updateTable("expenses_expense").set({ notes: "sin cambios de importe" }).where("id", "=", expenseId).execute();
    // Borrar el gasto se lleva partes y asiento en cascada.
    await db().deleteFrom("expenses_expense").where("id", "=", expenseId).execute();
    expect(await db().selectFrom("expenses_ledger_transaction").select("id").where("expenseId", "=", expenseId).execute()).toEqual([]);
  });

  it("RF-GAS-34 CA7 (§4.4, invariante 2): un asiento descuadrado o sin entradas se rechaza al COMMIT; volver a publicarlo en la misma transacción, no", async () => {
    const expenseId = await db()
      .transaction()
      .execute((trx) => insertExpense(trx, 1000, [[home.memberId, 400], [other, 600]]));
    let statementsAccepted = false;
    await expect(
      db()
        .transaction()
        .execute(async (trx) => {
          await insertTransaction(trx, expenseId, 1000, [[home.memberId, 600], [other, -500]]);
          statementsAccepted = true;
        }),
    ).rejects.toMatchObject(rejectedAtCommit("expenses_ledger_transaction_balanced_check"));
    expect(statementsAccepted).toBe(true);
    await expect(db().transaction().execute((trx) => insertTransaction(trx, expenseId, 1000, []))).rejects.toMatchObject(rejectedAtCommit("expenses_ledger_transaction_balanced_check"));
    expect(await db().selectFrom("expenses_ledger_transaction").select("id").where("expenseId", "=", expenseId).execute()).toEqual([]);

    const transactionId = await db()
      .transaction()
      .execute((trx) => insertTransaction(trx, expenseId, 1000, [[home.memberId, 600], [other, -600]]));
    const payerAccount = await account(db(), home.memberId);
    await expect(db().updateTable("expenses_ledger_entry").set({ amountCents: 601 }).where("transactionId", "=", transactionId).where("accountId", "=", payerAccount).execute()).rejects.toMatchObject(rejectedAtCommit("expenses_ledger_transaction_balanced_check"));
    await expect(db().deleteFrom("expenses_ledger_entry").where("transactionId", "=", transactionId).where("amountCents", "<", 0).execute()).rejects.toMatchObject(
      rejectedAtCommit("expenses_ledger_transaction_balanced_check"),
    );
    // Quitar el asiento entero sí se puede (lo hace el servicio al republicar o si el gasto deja de tener asiento).
    await db().deleteFrom("expenses_ledger_transaction").where("id", "=", transactionId).execute();
  });

  it("RF-GAS-34 CA7: el origen del asiento es exacto (EXPENSE ⇔ gasto; SETTLEMENT y SETTLEMENT_VOID ⇔ liquidación) y una liquidación resuelta lleva `resolvedAt`", async () => {
    const values = { householdId: home.householdId, amountCents: 1, postedDate: "2026-03-01" };
    await expect(db().insertInto("expenses_ledger_transaction").values({ id: createId(), ...values, kind: "EXPENSE", dedupeKey: `x:${createId()}` }).execute()).rejects.toMatchObject({
      code: "23514",
      constraint: "expenses_ledger_transaction_expense_origin_check",
    });
    const { expenseId } = await balancedExpense();
    await expect(db().insertInto("expenses_ledger_transaction").values({ id: createId(), ...values, kind: "SETTLEMENT_VOID", dedupeKey: `x:${createId()}`, expenseId }).execute()).rejects.toMatchObject({
      code: "23514",
      constraint: "expenses_ledger_transaction_expense_origin_check",
    });
    // Sin origen, ninguno vale; con el de un traspaso a un tutor (RF-GAS-19 CA4), tampoco el de una liquidación.
    for (const kind of ["SETTLEMENT", "GUARDIAN_TRANSFER"] as const) {
      await expect(db().insertInto("expenses_ledger_transaction").values({ id: createId(), ...values, kind, dedupeKey: `x:${createId()}` }).execute(), kind).rejects.toMatchObject({ code: "23514", constraint: "expenses_ledger_transaction_one_origin_check" });
    }
    const transferId = createId();
    await db().insertInto("expenses_guardian_transfer").values({ id: transferId, householdId: home.householdId, dependentMemberId: other, guardianMemberId: home.memberId, amountCents: 1, date: "2026-03-01", debtId: transferId, opens: true, supportId: "x", supportCents: -1, triggerCents: 0 }).execute();
    await expect(db().insertInto("expenses_ledger_transaction").values({ id: createId(), ...values, kind: "SETTLEMENT", dedupeKey: `x:${createId()}`, guardianTransferId: transferId }).execute()).rejects.toMatchObject({
      code: "23514",
      constraint: "expenses_ledger_transaction_settlement_origin_check",
    });
    await db().deleteFrom("expenses_guardian_transfer").where("id", "=", transferId).execute();

    const settlement = { householdId: home.householdId, fromMemberId: other, toMemberId: home.memberId, amountCents: 100, currency: "EUR", date: "2026-03-02" };
    for (const status of ["CONFIRMED", "REJECTED", "CANCELLED", "VOIDED"] as const) {
      await expect(db().insertInto("expenses_settlement").values({ id: createId(), ...settlement, status }).execute(), status).rejects.toMatchObject({ code: "23514", constraint: "expenses_settlement_resolved_check" });
    }
    await db().insertInto("expenses_settlement").values({ id: createId(), ...settlement, status: "PENDING" }).execute();
    await db().insertInto("expenses_settlement").values({ id: createId(), ...settlement, status: "REJECTED", resolvedAt: now }).execute();
  });

  it("RF-GAS-34 CA7: una cuenta con entradas no se borra (RESTRICT), pero borrar el hogar entero sigue llevándose cuentas, asientos y gastos", async () => {
    const { transactionId } = await balancedExpense();
    const accountId = await account(db(), other);
    await expect(db().deleteFrom("expenses_ledger_account").where("id", "=", accountId).execute()).rejects.toMatchObject({ code: "23001", constraint: "expenses_ledger_entry_accountId_fkey" });
    expect(await db().selectFrom("expenses_ledger_entry").select("id").where("transactionId", "=", transactionId).execute()).toHaveLength(2);

    const doomed = await createTestHousehold({ name: "Se borra" });
    const doomedOther = createId();
    await db().insertInto("core_member").values({ id: doomedOther, householdId: doomed.householdId, displayName: "Otra", role: "MEMBER" }).execute();
    await db()
      .transaction()
      .execute(async (trx) => {
        const expenseId = createId();
        await trx
          .insertInto("expenses_expense")
          .values({ id: expenseId, householdId: doomed.householdId, description: "Cena", descriptionSearch: "cena", amountCents: 1000, currency: "EUR", date: "2026-03-01", categoryId, paidByMemberId: doomed.memberId, splitStrategy: "EQUAL" })
          .execute();
        await trx
          .insertInto("expenses_split")
          .values([
            { id: createId(), householdId: doomed.householdId, expenseId, memberId: doomed.memberId, amountCents: 500 },
            { id: createId(), householdId: doomed.householdId, expenseId, memberId: doomedOther, amountCents: 500 },
          ])
          .execute();
        const accounts = [createId(), createId()] as const;
        await trx
          .insertInto("expenses_ledger_account")
          .values([
            { id: accounts[0], householdId: doomed.householdId, memberId: doomed.memberId },
            { id: accounts[1], householdId: doomed.householdId, memberId: doomedOther },
          ])
          .execute();
        const txId = createId();
        await trx.insertInto("expenses_ledger_transaction").values({ id: txId, householdId: doomed.householdId, kind: "EXPENSE", dedupeKey: `expense:${expenseId}`, amountCents: 1000, postedDate: "2026-03-01", expenseId }).execute();
        await trx
          .insertInto("expenses_ledger_entry")
          .values([
            { id: createId(), householdId: doomed.householdId, transactionId: txId, accountId: accounts[0], amountCents: 500 },
            { id: createId(), householdId: doomed.householdId, transactionId: txId, accountId: accounts[1], amountCents: -500 },
          ])
          .execute();
      });
    await removeTestHouseholds([doomed]);
    expect(await db().selectFrom("expenses_ledger_account").select("id").where("householdId", "=", doomed.householdId).execute()).toEqual([]);
    expect(await db().selectFrom("expenses_expense").select("id").where("householdId", "=", doomed.householdId).execute()).toEqual([]);
  });

  describe("fogarr verify-ledger", () => {
    it("RF-GAS-34 CA7: `fogarr verify-ledger` regenera el libro desde partes y liquidaciones, sin escribir, y señala cada diferencia de un libro anterior a las restricciones", async () => {
      const audited = await createTestHousehold({ name: "Auditoría" });
      households.push(audited);
      const second = createId();
      await db().insertInto("core_member").values({ id: second, householdId: audited.householdId, displayName: "Otra", role: "MEMBER" }).execute();
      const saved = { home, other };
      home = audited;
      other = second;
      try {
        const { expenseId, transactionId } = await balancedExpense();
        expect(await verifyHouseholdLedger(db(), audited.householdId)).toEqual([]);

        // Lo que solo puede dejar un libro escrito antes de `expenses/0010` (o con los disparadores desactivados).
        await withTriggersDisabled("expenses_ledger_entry", ["expenses_ledger_entry_balanced"], async (trx) => {
          await trx.updateTable("expenses_ledger_entry").set({ amountCents: 700 }).where("transactionId", "=", transactionId).where("amountCents", ">", 0).execute();
        });
        const settlementId = createId();
        await db()
          .insertInto("expenses_settlement")
          .values({ id: settlementId, householdId: audited.householdId, fromMemberId: second, toMemberId: audited.memberId, amountCents: 300, currency: "EUR", date: "2026-03-02", status: "CONFIRMED", resolvedAt: now })
          .execute();
        const before = await db().selectFrom("expenses_ledger_entry").select(["id", "amountCents"]).where("householdId", "=", audited.householdId).orderBy("id").execute();

        expect((await verifyHouseholdLedger(db(), audited.householdId)).map((difference) => [difference.code, difference.key])).toEqual([
          ["MISMATCH", `expense:${expenseId}`],
          ["UNBALANCED", `expense:${expenseId}`],
          ["MISSING", `settlement:${settlementId}:confirm`],
        ]);
        // No ha escrito nada.
        expect(await db().selectFrom("expenses_ledger_entry").select(["id", "amountCents"]).where("householdId", "=", audited.householdId).orderBy("id").execute()).toEqual(before);

        // La orden sale con 1 y solo nombra ids, claves y céntimos; con un hogar correcto, 0.
        const lines: string[] = [];
        const log = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
        try {
          expect(await verifyLedgerCommand(["--household", audited.householdId])).toBe(1);
          expect(lines.join("\n")).toContain(`UNBALANCED expense:${expenseId}: las entradas suman 100`);
          expect(lines.join("\n")).not.toMatch(/Cena|Otra|Prueba/);
          lines.length = 0;
          const empty = await createTestHousehold({ name: "Vacío" });
          households.push(empty);
          expect(await verifyLedgerCommand(["--household", empty.householdId])).toBe(0);
          expect(lines.join("\n")).toContain("Libro mayor correcto en 1 hogar(es).");
        } finally {
          log.mockRestore();
        }
      } finally {
        ({ home, other } = saved);
      }
    });
  });
});
