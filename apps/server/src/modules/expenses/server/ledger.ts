import { createId } from "@fogarr/core/lib/ids";
import { expenseDedupeKey, expenseLedgerEntries, type LedgerEntry } from "@fogarr/module-expenses/domain/ledger";
import { guardianTransferDedupeKey, guardianTransferEntries, type GuardianTransfer, type StoredTransfer } from "@fogarr/module-expenses/domain/guardians";
import { settlementDedupeKey, settlementLedgerEntries } from "@fogarr/module-expenses/domain/settlements";
import { sumInt, type TenantDb } from "@/core/db";
import type { ExpenseShares } from "./expenses.repo";

// Libro mayor de partida doble (docs/spec/02-gastos.md, RF-GAS-34). Se escribe SIEMPRE en
// la transacción del hecho que lo origina: si el asiento no cuadra, se revierte todo.

/**
 * Cuenta de cada miembro en el libro del hogar, creándola si falta (una por miembro). Siempre en el
 * mismo orden: los dos primeros gastos de un hogar, a la vez y con distinto pagador, se interbloquearían.
 */
export async function accountIds(tx: TenantDb, memberIds: readonly string[], now: Date): Promise<Map<string, string>> {
  await tx
    .insertInto("expenses_ledger_account")
    .values([...new Set(memberIds)].sort().map((memberId) => ({ id: createId(), memberId, createdAt: now, updatedAt: now })))
    .onConflict((conflict) => conflict.columns(["householdId", "memberId"]).doNothing())
    .execute();
  const rows = await tx.selectFrom("expenses_ledger_account").select(["id", "memberId"]).where("memberId", "in", [...memberIds]).execute();
  return new Map(rows.map((row) => [row.memberId, row.id]));
}

/** Un gasto tal como lo necesita el libro. `shares` trae partes y cargos: los de un menor salen a nombre de sus tutores. */
export interface PostableExpense {
  id: string;
  amountCents: number;
  date: string;
  paidByMemberId: string;
  shares: ExpenseShares;
}

const entriesOf = (expense: PostableExpense): LedgerEntry[] =>
  expenseLedgerEntries({ amountCents: expense.amountCents, paidByMemberId: expense.paidByMemberId, splits: expense.shares.parts, charges: expense.shares.charges });

/**
 * Publica (o vuelve a publicar) el asiento de un gasto. Idempotente por `dedupeKey`
 * (`expense:<id>`): sustituye las entradas anteriores. Si todas las entradas serían cero
 * (gasto personal, o quien paga se queda con todo) no deja transacción (invariante 3 del
 * apartado 4.4). `expenseLedgerEntries` lanza si las partes no suman el importe
 * o los cargos a los tutores no suman la parte.
 */
export async function publishExpenseLedger(tx: TenantDb, expense: PostableExpense, now: Date): Promise<void> {
  const entries = entriesOf(expense);
  const dedupeKey = expenseDedupeKey(expense.id);
  await tx.deleteFrom("expenses_ledger_transaction").where("dedupeKey", "=", dedupeKey).execute();
  if (entries.length === 0) return;

  await insertTransaction(tx, { kind: "EXPENSE", dedupeKey, amountCents: expense.amountCents, postedDate: expense.date, expenseId: expense.id }, entries, now);
}

/** Filas por sentencia en las escrituras en bloque: muy por debajo del tope de parámetros de PostgreSQL. */
const BULK_CHUNK = 500;

/**
 * Publica de una vez los asientos de muchos gastos RECIÉN CREADOS (la importación de CSV):
 * mismas reglas que `publishExpenseLedger`, pero con las cuentas resueltas una sola vez y las
 * transacciones y entradas insertadas en bloque. No sustituye asientos anteriores.
 */
export async function publishNewExpenseLedgers(tx: TenantDb, expenses: readonly PostableExpense[], now: Date): Promise<void> {
  const prepared = expenses.map((expense) => ({ expense, entries: entriesOf(expense), transactionId: createId() })).filter((item) => item.entries.length > 0);
  if (prepared.length === 0) return;
  const accounts = await accountIds(tx, [...new Set(prepared.flatMap((item) => item.entries.map((entry) => entry.memberId)))], now);
  for (let start = 0; start < prepared.length; start += BULK_CHUNK) {
    const chunk = prepared.slice(start, start + BULK_CHUNK);
    await tx
      .insertInto("expenses_ledger_transaction")
      .values(
        chunk.map(({ expense, transactionId }) => ({
          id: transactionId,
          kind: "EXPENSE" as const,
          dedupeKey: expenseDedupeKey(expense.id),
          amountCents: expense.amountCents,
          postedDate: expense.date,
          expenseId: expense.id,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .execute();
    await tx
      .insertInto("expenses_ledger_entry")
      .values(
        chunk.flatMap(({ entries, transactionId }) =>
          entries.map((entry) => {
            const accountId = accounts.get(entry.memberId);
            if (!accountId) throw new Error("Falta la cuenta del libro de un miembro del asiento");
            return { id: createId(), transactionId, accountId, amountCents: entry.amountCents, createdAt: now };
          }),
        ),
      )
      .execute();
  }
}

async function insertTransaction(
  tx: TenantDb,
  transaction: { kind: "EXPENSE" | "SETTLEMENT" | "SETTLEMENT_VOID" | "GUARDIAN_TRANSFER"; dedupeKey: string; amountCents: number; postedDate: string; expenseId?: string; settlementId?: string; guardianTransferId?: string },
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

/** Lo que un traspaso lleva de la deuda de la que forma parte (`StoredTransfer`), igual en toda ella, y si la abre. */
export type TransferOrigin = Omit<StoredTransfer, "guardianMemberId" | "amountCents">;

/**
 * Escribe un traspaso de deuda entre un miembro y uno de sus tutores (RF-GAS-19 CA4): la fila y su asiento,
 * `guardian-transfer:<id>`. ÚNICO sitio que los escribe; ni se editan ni se borran.
 */
export async function publishGuardianTransfer(tx: TenantDb, transfer: GuardianTransfer & TransferOrigin & { date: string }, now: Date): Promise<void> {
  const { dependentMemberId, guardianMemberId, amountCents, date, debtId, opens, supportId, supportCents, triggerId, triggerCents } = transfer;
  const entries = guardianTransferEntries(transfer);
  const id = createId();
  await tx.insertInto("expenses_guardian_transfer").values({ id, dependentMemberId, guardianMemberId, amountCents, date, debtId, opens, supportId, supportCents, triggerId, triggerCents, createdAt: now }).execute();
  await insertTransaction(tx, { kind: "GUARDIAN_TRANSFER", dedupeKey: guardianTransferDedupeKey(id), amountCents: Math.abs(amountCents), postedDate: date, guardianTransferId: id }, entries, now);
}

/**
 * Lo que cada gasto y cada pago confirmado que ha cobrado aportan hoy al saldo de un miembro, sin traspasos, del
 * más reciente al más antiguo. Los gastos que no le aportan nada no salen.
 */
export async function contributionsOf(db: TenantDb, memberId: string): Promise<Map<string, number>> {
  const expenses = await db
    .selectFrom("expenses_ledger_entry")
    .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
    .innerJoin("expenses_ledger_transaction", "expenses_ledger_transaction.id", "expenses_ledger_entry.transactionId")
    .innerJoin("expenses_expense", "expenses_expense.id", "expenses_ledger_transaction.expenseId")
    .select(["expenses_expense.id", "expenses_expense.date", "expenses_expense.createdAt", "expenses_ledger_entry.amountCents"])
    .where("expenses_ledger_account.memberId", "=", memberId)
    .execute();
  const received = await db.selectFrom("expenses_settlement").select(["id", "date", "createdAt", "amountCents"]).where("toMemberId", "=", memberId).where("status", "=", "CONFIRMED").execute();
  const order = (left: string, right: string) => (left < right ? 1 : left > right ? -1 : 0);
  return new Map(
    [...expenses, ...received.map((payment) => ({ ...payment, amountCents: -payment.amountCents }))]
      .sort((left, right) => order(left.date, right.date) || right.createdAt.getTime() - left.createdAt.getTime() || order(left.id, right.id))
      .map(({ id, amountCents }) => [id, amountCents]),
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
