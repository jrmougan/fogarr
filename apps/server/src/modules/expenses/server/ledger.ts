import { createId } from "@fogarr/core/lib/ids";
import { expenseDedupeKey, expenseLedgerEntries, type LedgerEntry } from "@fogarr/module-expenses/domain/ledger";
import { settlementDedupeKey, settlementLedgerEntries } from "@fogarr/module-expenses/domain/settlements";
import { sumInt, type TenantDb } from "@/core/db";

// Libro mayor de partida doble (docs/spec/02-gastos.md, RF-GAS-34). Se escribe SIEMPRE en
// la transacción del hecho que lo origina: si el asiento no cuadra, se revierte todo.

/** Cuenta de cada miembro en el libro del hogar, creándola si falta (una por miembro). */
async function accountIds(tx: TenantDb, memberIds: readonly string[], now: Date): Promise<Map<string, string>> {
  await tx
    .insertInto("expenses_ledger_account")
    .values(memberIds.map((memberId) => ({ id: createId(), memberId, createdAt: now, updatedAt: now })))
    .onConflict((conflict) => conflict.columns(["householdId", "memberId"]).doNothing())
    .execute();
  const rows = await tx.selectFrom("expenses_ledger_account").select(["id", "memberId"]).where("memberId", "in", [...memberIds]).execute();
  return new Map(rows.map((row) => [row.memberId, row.id]));
}

/**
 * Publica (o vuelve a publicar) el asiento de un gasto. Idempotente por `dedupeKey`
 * (`expense:<id>`): sustituye las entradas anteriores. Si todas las entradas serían cero
 * (gasto personal, o quien paga se queda con todo) no deja transacción (invariante 3 del
 * apartado 4.4). `expenseLedgerEntries` lanza si las partes no suman el importe.
 */
export async function publishExpenseLedger(
  tx: TenantDb,
  expense: { id: string; amountCents: number; date: string; paidByMemberId: string; splits: ReadonlyArray<{ memberId: string; amountCents: number }> },
  now: Date,
): Promise<void> {
  const entries = expenseLedgerEntries(expense);
  const dedupeKey = expenseDedupeKey(expense.id);
  await tx.deleteFrom("expenses_ledger_transaction").where("dedupeKey", "=", dedupeKey).execute();
  if (entries.length === 0) return;

  await insertTransaction(tx, { kind: "EXPENSE", dedupeKey, amountCents: expense.amountCents, postedDate: expense.date, expenseId: expense.id }, entries, now);
}

async function insertTransaction(
  tx: TenantDb,
  transaction: { kind: "EXPENSE" | "SETTLEMENT" | "SETTLEMENT_VOID"; dedupeKey: string; amountCents: number; postedDate: string; expenseId?: string; settlementId?: string },
  entries: readonly LedgerEntry[],
  now: Date,
): Promise<void> {
  const accounts = await accountIds(tx, entries.map((entry) => entry.memberId), now);
  const transactionId = createId();
  await tx
    .insertInto("expenses_ledger_transaction")
    .values({ id: transactionId, ...transaction, createdAt: now, updatedAt: now })
    .execute();
  await tx
    .insertInto("expenses_ledger_entry")
    .values(
      entries.map((entry) => {
        const accountId = accounts.get(entry.memberId);
        if (!accountId) throw new Error("Falta la cuenta del libro de un miembro del asiento");
        return { id: createId(), transactionId, accountId, amountCents: entry.amountCents, createdAt: now };
      }),
    )
    .execute();
}

/**
 * Publica el asiento de una liquidación: `settlement:<id>:confirm` al confirmarla (deudor
 * `+importe`, receptor `−importe`) o `settlement:<id>:void` al anularla (lo inverso). La
 * clave es única por hogar: publicar dos veces el mismo hecho falla y revierte la escritura
 * (la transición condicional de estado ya impide llegar aquí dos veces).
 */
export async function publishSettlementLedger(
  tx: TenantDb,
  settlement: { id: string; fromMemberId: string; toMemberId: string; amountCents: number; date: string },
  kind: "confirm" | "void",
  now: Date,
): Promise<void> {
  await insertTransaction(
    tx,
    {
      kind: kind === "confirm" ? "SETTLEMENT" : "SETTLEMENT_VOID",
      dedupeKey: settlementDedupeKey(settlement.id, kind),
      amountCents: settlement.amountCents,
      postedDate: settlement.date,
      settlementId: settlement.id,
    },
    settlementLedgerEntries(settlement, kind),
    now,
  );
}

/** Saldo de cada miembro con cuenta en el libro: la suma de sus entradas, agregada en la base de datos. */
export async function ledgerBalances(db: TenantDb): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom("expenses_ledger_entry")
    .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
    .select((eb) => ["expenses_ledger_account.memberId", sumInt(eb, "expenses_ledger_entry.amountCents").as("balanceCents")])
    .groupBy("expenses_ledger_account.memberId")
    .execute();
  return new Map(rows.map((row) => [row.memberId, row.balanceCents]));
}
