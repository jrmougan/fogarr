import { isPlainDate, todayIn } from "@fogarr/core/lib/dates";
import { CSV_BOM, EXPORT_MAX_EXPENSES, exportExpenseLine, exportHeader, exportSettlementLine, shareColumns, type ExportLayout } from "@fogarr/module-expenses/domain/csv-export";
import { EXPORT_CSV_MIME, type ExportCsvInput } from "@fogarr/module-expenses/domain/types";
import { contentDisposition } from "@/core/attachments";
import type { Translate } from "@/core/i18n";
import type { HouseholdContext } from "@/core/kernel";
import { requirePermission } from "@/core/permissions";
import { categoryName, loadEffectiveCategories } from "./categories.service";
import { ExpenseInputError } from "./errors";
import { findExpenses, summarizeExpenses, type ExpenseFilters } from "./expenses.repo";
import { loadMembers } from "./members";

// Exportación CSV (docs/spec/02-gastos.md, RF-GAS-54). Solo gastos del hogar del contexto
// (`ctx.db`), con el formato y la protección contra fórmulas del dominio (`csv-export.ts`).
// Es una lectura: vale también con el hogar archivado o cerrado para liquidar.

const PAGE = 500;

function plainDate(value: string | undefined): string | undefined {
  if (value !== undefined && !isPlainDate(value)) throw new ExpenseInputError("INVALID_DATE", "La fecha debe ser una fecha civil YYYY-MM-DD");
  return value;
}

/**
 * Los gastos del hogar en CSV (`contract.expenses.exports.csv`), por fecha descendente como el
 * listado, con filtro de fechas. Columnas: las de `EXPORT_BASE_COLUMNS` y una `parte_<miembro>`
 * por cada miembro con parte en algún gasto exportado. `mi_parte` es la de quien exporta.
 * Con `includeSettlements` se añaden detrás los pagos CONFIRMADOS (los únicos que mueven el
 * saldo) y la columna `tipo`. Acotado: con más de `EXPORT_MAX_EXPENSES` gastos responde 422 y
 * hay que estrechar las fechas. El nombre del fichero no lleva nada escrito por un usuario.
 */
export async function exportCsv(ctx: HouseholdContext, input: ExportCsvInput, t: Translate) {
  // Exportar vale con el hogar archivado (CA4): la ruta lleva el permiso de lectura.
  requirePermission(ctx, "expenses.export.run", { evenArchived: true });
  const filters: ExpenseFilters = { from: plainDate(input.from), to: plainDate(input.to) };
  if (filters.from !== undefined && filters.to !== undefined && filters.from > filters.to) throw new ExpenseInputError("INVALID_DATE", "El rango de fechas está al revés");
  const includeSettlements = input.includeSettlements === "true" && ctx.can("expenses.settlement.read");

  const { count } = await summarizeExpenses(ctx.db, filters);
  if (count > EXPORT_MAX_EXPENSES) throw new ExpenseInputError("EXPORT_TOO_LARGE", "Demasiados gastos para una sola exportación", { max: EXPORT_MAX_EXPENSES });

  const [members, categories] = await Promise.all([loadMembers(ctx.db), loadEffectiveCategories(ctx.db)]);
  // Las categorías de un gasto pueden estar archivadas o sustituidas: se buscan todas las visibles.
  const categoryNames = new Map(categories.map((category) => [category.id, categoryName(category, t)]));
  const memberNames = new Map(members.map((member) => [member.id, member.displayName]));
  const nameOf = (memberId: string) => memberNames.get(memberId) ?? "";

  // Quién tiene parte en algún gasto del rango: de ahí salen las columnas `parte_<miembro>`.
  let participants = ctx.db.selectFrom("expenses_split").innerJoin("expenses_expense", "expenses_expense.id", "expenses_split.expenseId").select("expenses_split.memberId").distinct();
  if (filters.from) participants = participants.where("expenses_expense.date", ">=", filters.from);
  if (filters.to) participants = participants.where("expenses_expense.date", "<=", filters.to);
  const withShare = new Set((await participants.execute()).map((row) => row.memberId));
  const layout: ExportLayout = {
    viewerMemberId: ctx.member.id,
    // `members` va en orden canónico: las columnas salen siempre en el mismo orden.
    shares: shareColumns(members.filter((member) => withShare.has(member.id))),
    includeKind: includeSettlements,
  };

  const chunks: string[] = [input.bom === "true" ? CSV_BOM : "", exportHeader(layout)];
  let cursor: string | undefined;
  for (;;) {
    const rows = await findExpenses(ctx.db, filters, { cursor, limit: PAGE });
    const page = rows.slice(0, PAGE);
    for (const row of page) {
      chunks.push(
        exportExpenseLine(
          {
            date: row.date,
            description: row.description,
            amountCents: row.amountCents,
            category: categoryNames.get(row.categoryId) ?? "",
            paidBy: nameOf(row.paidByMemberId),
            notes: row.notes,
            tags: row.tags.map((tag) => tag.name),
            splits: row.splits,
            purchase: row,
          },
          layout,
        ),
      );
    }
    if (rows.length <= PAGE) break;
    cursor = page.at(-1)?.id;
  }

  if (includeSettlements) {
    let settlements = ctx.db.selectFrom("expenses_settlement").select(["id", "fromMemberId", "toMemberId", "amountCents", "date", "note"]).where("status", "=", "CONFIRMED");
    if (filters.from) settlements = settlements.where("date", ">=", filters.from);
    if (filters.to) settlements = settlements.where("date", "<=", filters.to);
    const category = t("expenses.export.settlementCategory");
    for (const row of await settlements.orderBy("date", "desc").orderBy("id", "desc").limit(EXPORT_MAX_EXPENSES).execute()) {
      const description = t("expenses.export.settlementDescription", { from: nameOf(row.fromMemberId), to: nameOf(row.toMemberId) });
      chunks.push(exportSettlementLine({ date: row.date, description, amountCents: row.amountCents, category, paidBy: nameOf(row.fromMemberId), notes: row.note }, layout));
    }
  }

  // Nombre fijo más la fecha de hoy en la zona del hogar: nada que venga de un usuario.
  const fileName = `fogarr-gastos-${todayIn(ctx.household.timezone, ctx.now)}.csv`;
  return {
    headers: { "content-disposition": contentDisposition("attachment", fileName), "cache-control": "no-store" as const, "x-content-type-options": "nosniff" as const },
    body: new File(chunks, fileName, { type: EXPORT_CSV_MIME }),
  };
}
