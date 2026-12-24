// `fogarr verify-ledger`: regenera el libro mayor de Gastos desde las partes de los gastos, lo
// cargado o traspasado a los tutores y las liquidaciones y lo compara con el guardado, SIN escribir nada (docs/spec/02-gastos.md,
// §4.4; docs/cambios/2026-12-11-invariantes-contables-en-la-base-de-datos.md). Los
// disparadores de la migración `expenses/0010` impiden descuadrar el libro desde entonces;
// esta orden revisa también lo escrito antes, o lo que se haya tocado a mano.
//
// Recorre los hogares de uno en uno, cada uno en una transacción REPEATABLE READ de solo
// lectura (una instantánea coherente sin cargar toda la instancia en memoria). La salida
// solo lleva identificadores, claves de asiento y céntimos: nunca nombres ni descripciones.
// Código de salida: 0 si todo cuadra, 1 si hay alguna diferencia, 3 si la orden está mal.
import { effectiveGuardians } from "@fogarr/module-expenses/domain/guardians";
import type { Kysely } from "kysely";
import { getRootDb, disconnectRootDb } from "@/core/db/root";
import type { DB } from "@/core/db/schema";
import { compareLedger, type LedgerDifference, type LedgerTransaction } from "./compare";

const USAGE = `Uso: fogarr verify-ledger [--household <id>]…

  Regenera el libro mayor de Gastos de cada hogar desde las partes de sus gastos, sus
  liquidaciones y la deuda asumida por los tutores, y lo compara con el guardado. No escribe nada.

  --household <id>   Solo ese hogar (se puede repetir). Por defecto, todos.

  Diferencias: SPLIT_SUM (las partes no suman el importe), CHARGE_INVALID (lo cargado a los
  tutores de un miembro no es su parte), UNBALANCED (un asiento no suma cero o no tiene entradas), MISSING (falta un asiento), UNEXPECTED (sobra un asiento),
  MISMATCH (tipo, importe, fecha, origen o entradas distintos), GUARDED_DEBT (un miembro con
  tutores debe más de lo que ha declarado pagar) y TRANSFER_NEGATIVE (a un tutor se le ha
  devuelto más de lo que asumió).
  Sale con 0 si todo cuadra y con 1 si hay alguna diferencia.`;

export interface HouseholdLedgerReport {
  householdId: string;
  differences: LedgerDifference[];
}

/** Agrupa filas por clave sin copiar la lista en cada fila (un hogar puede tener miles). */
function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
}

/** Lee y compara el libro de un hogar en una sola instantánea de solo lectura. */
export async function verifyHouseholdLedger(db: Kysely<DB>, householdId: string): Promise<LedgerDifference[]> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .setAccessMode("read only")
    .execute(async (trx) => {
      const expenses = await trx.selectFrom("expenses_expense").select(["id", "amountCents", "date", "paidByMemberId"]).where("householdId", "=", householdId).execute();
      const splits = await trx.selectFrom("expenses_split").select(["expenseId", "memberId", "amountCents"]).where("householdId", "=", householdId).execute();
      const charges = await trx.selectFrom("expenses_split_charge").select(["expenseId", "dependentMemberId", "guardianMemberId", "amountCents"]).where("householdId", "=", householdId).execute();
      const settlements = await trx.selectFrom("expenses_settlement").select(["id", "fromMemberId", "toMemberId", "amountCents", "date", "status", "origin"]).where("householdId", "=", householdId).execute();
      const transfers = await trx.selectFrom("expenses_guardian_transfer").select(["id", "debtId", "dependentMemberId", "guardianMemberId", "amountCents", "date"]).where("householdId", "=", householdId).execute();
      const members = await trx.selectFrom("core_member").select(["id", "userId", "status"]).where("householdId", "=", householdId).execute();
      const guardians = effectiveGuardians(
        members.map((member) => ({ id: member.id, hasAccount: member.userId !== null, active: member.status === "ACTIVE" })),
        await trx.selectFrom("expenses_member_guardian").select(["dependentMemberId", "guardianMemberId"]).where("householdId", "=", householdId).execute(),
      );
      const transactions = await trx
        .selectFrom("expenses_ledger_transaction")
        .select(["id", "kind", "dedupeKey", "amountCents", "postedDate", "expenseId", "settlementId", "guardianTransferId"])
        .where("householdId", "=", householdId)
        .execute();
      const entries = await trx
        .selectFrom("expenses_ledger_entry as e")
        .innerJoin("expenses_ledger_account as a", (join) => join.onRef("a.householdId", "=", "e.householdId").onRef("a.id", "=", "e.accountId"))
        .select(["e.transactionId", "a.memberId", "e.amountCents"])
        .where("e.householdId", "=", householdId)
        .execute();

      const splitsOf = groupBy(splits, (split) => split.expenseId);
      const chargesOf = groupBy(charges, (charge) => charge.expenseId);
      const entriesOf = groupBy(entries, (entry) => entry.transactionId);

      return compareLedger({
        expenses: expenses.map((expense) => ({ ...expense, splits: splitsOf.get(expense.id) ?? [], charges: chargesOf.get(expense.id) ?? [] })),
        settlements,
        transfers,
        guardedMemberIds: [...guardians.keys()],
        transactions: transactions.map((transaction): LedgerTransaction => ({ ...transaction, entries: entriesOf.get(transaction.id) ?? [] })),
      });
    });
}

/** Hogares que revisar: los pedidos, o todos los que tengan algo de Gastos. */
async function householdsToVerify(db: Kysely<DB>, requested: readonly string[]): Promise<string[]> {
  if (requested.length > 0) return [...new Set(requested)].sort();
  const rows = await db
    .selectFrom("expenses_expense")
    .select("householdId")
    .union(db.selectFrom("expenses_settlement").select("householdId"))
    .union(db.selectFrom("expenses_guardian_transfer").select("householdId"))
    .union(db.selectFrom("expenses_ledger_transaction").select("householdId"))
    .orderBy("householdId")
    .execute();
  return rows.map((row) => row.householdId);
}

/** Revisa los hogares indicados (o todos) y devuelve solo los que tienen diferencias. */
export async function verifyLedger(db: Kysely<DB>, options: { households?: readonly string[] } = {}): Promise<{ checked: number; reports: HouseholdLedgerReport[] }> {
  const households = await householdsToVerify(db, options.households ?? []);
  const reports: HouseholdLedgerReport[] = [];
  for (const householdId of households) {
    const differences = await verifyHouseholdLedger(db, householdId);
    if (differences.length > 0) reports.push({ householdId, differences });
  }
  return { checked: households.length, reports };
}

export function parseVerifyLedgerArgs(argv: readonly string[]): { households: string[] } | { help: true } | { error: string } {
  const households: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h" || arg === "help") return { help: true };
    if (arg === "--household") {
      const value = argv[index + 1];
      if (!value || value.startsWith("-")) return { error: "--household necesita el id de un hogar" };
      households.push(value);
      index += 1;
      continue;
    }
    return { error: `opción desconocida «${arg}»` };
  }
  return { households };
}

export async function verifyLedgerCommand(argv: string[]): Promise<number> {
  const parsed = parseVerifyLedgerArgs(argv);
  if ("help" in parsed) {
    console.log(USAGE);
    return 0;
  }
  if ("error" in parsed) {
    console.error(`verify-ledger: ${parsed.error}\n\n${USAGE}`);
    return 3;
  }
  try {
    const { checked, reports } = await verifyLedger(getRootDb(), parsed);
    for (const report of reports) {
      console.log(`Hogar ${report.householdId}: ${report.differences.length} diferencia(s)`);
      for (const difference of report.differences) console.log(`  ${difference.code} ${difference.key}: ${difference.detail}`);
    }
    if (reports.length === 0) {
      console.log(`Libro mayor correcto en ${checked} hogar(es).`);
      return 0;
    }
    const total = reports.reduce((sum, report) => sum + report.differences.length, 0);
    console.log(`\n${total} diferencia(s) en ${reports.length} de ${checked} hogar(es). No se ha cambiado nada.`);
    return 1;
  } finally {
    await disconnectRootDb();
  }
}
