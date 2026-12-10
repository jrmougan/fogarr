import { NotFoundError } from "@fogarr/core/kernel";
import { todayIn } from "@fogarr/core/lib/dates";
import {
  ANALYTICS_TOP_EXPENSES,
  analyticsRange,
  averageCents,
  balanceSeries,
  monthsBetween,
  summarizeMonth,
  summarizeSpending,
  TOP_PRODUCTS_DEFAULT_MONTHS,
  topProducts,
} from "@fogarr/module-expenses/domain/analytics";
import { addMonths, monthDates, monthOf, monthStart } from "@fogarr/module-expenses/domain/budgets";
import { formatQuantity } from "@fogarr/module-expenses/domain/receipt";
import type { AnalyticsSummary, AnalyticsSummaryInput, AnalyticsTopProducts, AnalyticsTopProductsInput } from "@fogarr/module-expenses/domain/types";
import { sumInt, type TenantDb } from "@/core/db";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { ExpenseInputError } from "./errors";

// Analítica (docs/spec/02-gastos.md, RF-GAS-55): solo lectura. La base de datos agrega por DÍA
// y categoría con `sumInt` (céntimos enteros) y el dominio lo pliega a meses. «Gasto de un
// mes» es lo mismo que en el listado y en los presupuestos: los gastos cuya FECHA CIVIL cae en
// ese mes; el mes en curso se calcula en la zona horaria del hogar. Todas las consultas
// entran por `(householdId, date)`.

/** Productos distintos que se traen como mucho para agruparlos por nombre normalizado. */
const PRODUCT_ROWS = 2000;

/** Importe total y número de gastos por día y categoría. Es la misma suma que el resumen del listado. */
function dailyTotals(db: TenantDb, from: string, to: string) {
  return db
    .selectFrom("expenses_expense")
    .select((eb) => ["expenses_expense.date", "expenses_expense.categoryId", sumInt(eb, "expenses_expense.amountCents").as("totalCents"), eb.cast<number>(eb.fn.countAll(), "int4").as("count")])
    .where("expenses_expense.date", ">=", from)
    .where("expenses_expense.date", "<=", to)
    .groupBy(["expenses_expense.date", "expenses_expense.categoryId"])
    .execute();
}

/** La parte de un miembro por día y categoría: solo suma donde tiene parte (CA1). */
function dailyShares(db: TenantDb, memberId: string, from: string, to: string) {
  return db
    .selectFrom("expenses_split")
    .innerJoin("expenses_expense", "expenses_expense.id", "expenses_split.expenseId")
    .select((eb) => ["expenses_expense.date", "expenses_expense.categoryId", sumInt(eb, "expenses_split.amountCents").as("shareCents")])
    .where("expenses_split.memberId", "=", memberId)
    .where("expenses_expense.date", ">=", from)
    .where("expenses_expense.date", "<=", to)
    .groupBy(["expenses_expense.date", "expenses_expense.categoryId"])
    .execute();
}

function memberEntries(db: TenantDb, memberId: string) {
  return db
    .selectFrom("expenses_ledger_entry")
    .innerJoin("expenses_ledger_account", "expenses_ledger_account.id", "expenses_ledger_entry.accountId")
    .innerJoin("expenses_ledger_transaction", "expenses_ledger_transaction.id", "expenses_ledger_entry.transactionId")
    .where("expenses_ledger_account.memberId", "=", memberId);
}

/**
 * Saldo del miembro al cierre de cada mes (CA3): el saldo de apertura (todo lo anterior al
 * rango, en una suma) y las entradas del libro del rango agrupadas por fecha, que el dominio
 * acumula. En el hogar personal no hay libro: lista vacía.
 */
async function balanceByMonth(ctx: HouseholdContext, memberId: string, months: readonly string[], from: string, to: string) {
  if (ctx.household.type === "PERSONAL" || !ctx.can("expenses.balance.read")) return [];
  const [opening, entries] = await Promise.all([
    memberEntries(ctx.db, memberId)
      .select((eb) => sumInt(eb, "expenses_ledger_entry.amountCents").as("balanceCents"))
      .where("expenses_ledger_transaction.postedDate", "<", from)
      .executeTakeFirstOrThrow(),
    memberEntries(ctx.db, memberId)
      .select((eb) => ["expenses_ledger_transaction.postedDate", sumInt(eb, "expenses_ledger_entry.amountCents").as("amountCents")])
      .where("expenses_ledger_transaction.postedDate", ">=", from)
      .where("expenses_ledger_transaction.postedDate", "<=", to)
      .groupBy("expenses_ledger_transaction.postedDate")
      .execute(),
  ]);
  return balanceSeries(
    months,
    opening.balanceCents,
    entries.map((entry) => ({ date: entry.postedDate, amountCents: entry.amountCents })),
  );
}

/**
 * Resumen de la analítica (`contract.expenses.analytics.summary`): gasto por mes (total y la
 * parte del miembro), por categoría, tarjetas, saldo por mes y los gastos mayores. Sin fechas,
 * los seis meses que acaban en el mes en curso. `memberId` es por defecto quien consulta;
 * otro miembro del hogar vale (sus partes ya se ven en el listado), uno ajeno responde 404.
 */
export async function getAnalyticsSummary(ctx: HouseholdContext, input: AnalyticsSummaryInput): Promise<AnalyticsSummary> {
  requirePermission(ctx, "expenses.analytics.read");
  const currentMonth = monthOf(todayIn(ctx.household.timezone, ctx.now));
  const range = analyticsRange(currentMonth, input.from, input.to);
  if (!range) throw new ExpenseInputError("INVALID_MONTH", "El rango de meses no es válido");
  const memberId = input.memberId ?? ctx.member.id;
  if (memberId !== ctx.member.id) {
    const member = await ctx.db.selectFrom("core_member").select("id").where("id", "=", memberId).executeTakeFirst();
    if (!member) throw new NotFoundError("Miembro no encontrado");
  }

  const months = monthsBetween(range.from, range.to);
  const from = monthStart(range.from);
  const to = monthDates(range.to).to;
  // Un mes de más por delante: el total del mes anterior al último, aunque el rango sea de un mes.
  const fromWithPrevious = monthStart(addMonths(range.from, -1));
  const [totals, shares, topExpenses, balance] = await Promise.all([
    dailyTotals(ctx.db, fromWithPrevious, to),
    dailyShares(ctx.db, memberId, from, to),
    ctx.db
      .selectFrom("expenses_expense")
      .select(["id", "description", "date", "amountCents", "categoryId"])
      .where("date", ">=", from)
      .where("date", "<=", to)
      .orderBy("amountCents", "desc")
      .orderBy("date", "desc")
      .orderBy("id", "desc")
      .limit(ANALYTICS_TOP_EXPENSES)
      .execute(),
    balanceByMonth(ctx, memberId, months, from, to),
  ]);

  const summary = summarizeSpending(months, totals, shares);
  return {
    currency: ctx.household.currency,
    from: range.from,
    to: range.to,
    currentMonth,
    memberId,
    months: summary.months,
    categories: summary.categories,
    totalCents: summary.totalCents,
    shareCents: summary.shareCents,
    count: summary.count,
    monthlyAverageCents: averageCents(summary.totalCents, months.length),
    month: summarizeMonth(range.to, totals, shares),
    balance,
    topExpenses,
  };
}

/** `NUMERIC(10,3)` sumado, como texto («12.500») → milésimas enteras, sin coma flotante. */
function milli(text: string): number {
  const [whole = "0", fraction = ""] = text.split(".");
  return Number(whole) * 1000 + Number(fraction.slice(0, 3).padEnd(3, "0"));
}

/**
 * Productos de los tickets en los que más se ha gastado (`contract.expenses.analytics.topProducts`):
 * las líneas de los gastos del mes en curso y los `months − 1` anteriores, agrupadas por
 * descripción normalizada, con total, unidades y precio medio. Los descuentos (líneas de
 * importe negativo o cero) no cuentan.
 */
export async function getTopProducts(ctx: HouseholdContext, input: AnalyticsTopProductsInput): Promise<AnalyticsTopProducts> {
  requirePermission(ctx, "expenses.analytics.read");
  const today = todayIn(ctx.household.timezone, ctx.now);
  const from = monthStart(addMonths(monthOf(today), -((input.months ?? TOP_PRODUCTS_DEFAULT_MONTHS) - 1)));
  const rows = await ctx.db
    .selectFrom("expenses_receipt_line_item")
    .innerJoin("expenses_expense", "expenses_expense.id", "expenses_receipt_line_item.expenseId")
    .select((eb) => [
      "expenses_receipt_line_item.description",
      sumInt(eb, "expenses_receipt_line_item.totalCents").as("totalCents"),
      eb.cast<string>(eb.fn.sum("expenses_receipt_line_item.quantity"), "text").as("quantity"),
      eb.cast<number>(eb.fn.countAll(), "int4").as("count"),
    ])
    .where("expenses_expense.date", ">=", from)
    .where("expenses_expense.date", "<=", today)
    .where("expenses_receipt_line_item.totalCents", ">", 0)
    .groupBy("expenses_receipt_line_item.description")
    .orderBy("totalCents", "desc")
    .limit(PRODUCT_ROWS)
    .execute();
  const items = topProducts(rows.map((row) => ({ description: row.description, totalCents: row.totalCents, quantityMilli: milli(row.quantity), count: row.count })));
  return {
    currency: ctx.household.currency,
    from,
    to: today,
    items: items.map((item) => ({ description: item.description, totalCents: item.totalCents, quantity: formatQuantity(item.quantityMilli), averagePriceCents: item.averagePriceCents, count: item.count })),
    nextCursor: null,
  };
}
