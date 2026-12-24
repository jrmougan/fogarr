// V-4 · Sumas de control (8.6), calculadas en origen y en destino con el mismo criterio.
// El lado de origen toma los IMPORTES de la instantánea de killbill y solo la agrupación
// (hogar, mes, miembro) del plan; el de destino lee las tablas ya cargadas.
import { createHash } from "node:crypto";
import type { Kysely } from "kysely";
import type { DB } from "@/core/db/schema";
import type { ImportPlan } from "./plan";
import type { SourceSnapshot } from "./types";

export interface ChecksumRow {
  name: string;
  /** Resumen legible: grupos, recuento y suma total. */
  source: string;
  target: string;
  ok: boolean;
}

/** Agregado por clave: recuento y suma. */
type Groups = Map<string, { count: number; sum: number }>;

function addTo(groups: Groups, key: string, amount: number): void {
  const current = groups.get(key) ?? { count: 0, sum: 0 };
  current.count += 1;
  current.sum += amount;
  groups.set(key, current);
}

function canonical(groups: Groups): string {
  return JSON.stringify([...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function summary(groups: Groups): string {
  let count = 0;
  let sum = 0;
  for (const value of groups.values()) {
    count += value.count;
    sum += value.sum;
  }
  return `${groups.size} grupos · ${count} filas · Σ ${sum}`;
}

/** Huella de contenido: sha256 de las líneas `id|importe` ordenadas por `id`. */
export function contentHash(rows: ReadonlyArray<{ id: string; amount: number }>): string {
  const lines = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((row) => `${row.id}|${row.amount}`);
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

function compare(name: string, source: Groups, target: Groups): ChecksumRow {
  return { name, source: summary(source), target: summary(target), ok: canonical(source) === canonical(target) };
}

function compareHash(name: string, source: ReadonlyArray<{ id: string; amount: number }>, target: ReadonlyArray<{ id: string; amount: number }>): ChecksumRow {
  const s = contentHash(source);
  const t = contentHash(target);
  return { name, source: `${source.length} filas · ${s.slice(0, 12)}`, target: `${target.length} filas · ${t.slice(0, 12)}`, ok: s === t };
}

async function inChunks<T>(ids: readonly string[], query: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const result: T[] = [];
  for (let start = 0; start < ids.length; start += 500) result.push(...(await query(ids.slice(start, start + 500))));
  return result;
}

/** `ownSeries`: series cuyo importe y reparto son de fogarr (8.3); no cuentan en la suma. */
export async function verifyChecksums(db: Kysely<DB>, snapshot: SourceSnapshot, plan: ImportPlan, lists: { deleted: ReadonlySet<string>; ownCheck: ReadonlySet<string> }, ownSeries: ReadonlySet<string> = new Set()): Promise<ChecksumRow[]> {
  const rows: ChecksumRow[] = [];
  const planned = (table: keyof ImportPlan["tables"]) => new Map(plan.tables[table].map((row) => [row.id, row]));

  // --- Gastos: por hogar y mes civil; total general; huella.
  const plannedExpenses = planned("expenses_expense");
  const sourceExpenses = snapshot.expenses.filter((expense) => plannedExpenses.has(expense.id));
  const expenseIds = [...plannedExpenses.keys()];
  const targetExpenses = await inChunks(expenseIds, (part) => db.selectFrom("expenses_expense").select(["id", "householdId", "date", "amountCents"]).where("id", "in", part).execute());
  const sourceByMonth: Groups = new Map();
  const sourceTotal: Groups = new Map();
  for (const expense of sourceExpenses) {
    const row = plannedExpenses.get(expense.id);
    addTo(sourceByMonth, `${String(row?.["householdId"])}|${String(row?.["date"]).slice(0, 7)}`, expense.amount);
    addTo(sourceTotal, "total", expense.amount);
  }
  const targetByMonth: Groups = new Map();
  const targetTotal: Groups = new Map();
  for (const expense of targetExpenses) {
    addTo(targetByMonth, `${expense.householdId}|${expense.date.slice(0, 7)}`, expense.amountCents);
    addTo(targetTotal, "total", expense.amountCents);
  }
  rows.push(compare("Gastos por hogar y mes", sourceByMonth, targetByMonth));
  rows.push(compare("Gastos: total general", sourceTotal, targetTotal));
  rows.push(compareHash("Gastos: huella id|importe", sourceExpenses.map((row) => ({ id: row.id, amount: row.amount })), targetExpenses.map((row) => ({ id: row.id, amount: row.amountCents }))));

  // --- Partes: por hogar y miembro (las de origen con su importe de killbill); huella de las de origen.
  const plannedSplits = plan.tables.expenses_split;
  const sourceSplitAmount = new Map(snapshot.splits.map((split) => [split.id, split.amount]));
  const sourceSplits: Groups = new Map();
  for (const split of plannedSplits) addTo(sourceSplits, `${String(split["householdId"])}|${String(split["memberId"])}`, sourceSplitAmount.get(split.id) ?? Number(split["amountCents"]));
  const targetSplitRows = await inChunks(expenseIds, (part) => db.selectFrom("expenses_split").select(["id", "householdId", "memberId", "amountCents"]).where("expenseId", "in", part).execute());
  const targetSplits: Groups = new Map();
  for (const split of targetSplitRows) addTo(targetSplits, `${split.householdId}|${split.memberId}`, split.amountCents);
  rows.push(compare("Partes por hogar y miembro", sourceSplits, targetSplits));
  const plannedSplitIds = new Set(plannedSplits.map((row) => row.id));
  const migratedSourceSplits = snapshot.splits.filter((split) => plannedSplitIds.has(split.id));
  rows.push(
    compareHash(
      "Partes de origen: huella id|importe",
      migratedSourceSplits.map((split) => ({ id: split.id, amount: split.amount })),
      targetSplitRows.filter((split) => sourceSplitAmount.has(split.id)).map((split) => ({ id: split.id, amount: split.amountCents })),
    ),
  );

  // --- Liquidaciones: por hogar y estado (las de 0 € se cuentan aparte, omitidas).
  const households = plan.households;
  const sourceSettlements: Groups = new Map();
  for (const settlement of snapshot.settlements) {
    if (!households.has(settlement.coupleId) || settlement.amount === 0) continue;
    addTo(sourceSettlements, `${settlement.coupleId}|${settlement.status}`, settlement.amount);
  }
  const targetSettlementRows = await inChunks(plan.tables.expenses_settlement.map((row) => row.id), (part) => db.selectFrom("expenses_settlement").select(["id", "householdId", "status", "amountCents"]).where("id", "in", part).execute());
  const targetSettlements: Groups = new Map();
  for (const settlement of targetSettlementRows) addTo(targetSettlements, `${settlement.householdId}|${settlement.status}`, settlement.amountCents);
  rows.push(compare("Liquidaciones por hogar y estado", sourceSettlements, targetSettlements));
  rows.push(
    compareHash(
      "Liquidaciones: huella id|importe",
      snapshot.settlements.filter((row) => households.has(row.coupleId) && row.amount !== 0).map((row) => ({ id: row.id, amount: row.amount })),
      targetSettlementRows.map((row) => ({ id: row.id, amount: row.amountCents })),
    ),
  );

  // --- Líneas de ticket: por gasto; asignados = filas + avisos A-LINE-ASSIGNEE.
  const sourceLines: Groups = new Map();
  const migratedLines = snapshot.lineItems.filter((line) => plannedExpenses.has(line.expenseId));
  for (const line of migratedLines) addTo(sourceLines, line.expenseId, line.lineTotal);
  const targetLineRows = await inChunks(expenseIds, (part) => db.selectFrom("expenses_receipt_line_item").select(["id", "expenseId", "totalCents"]).where("expenseId", "in", part).execute());
  const targetLines: Groups = new Map();
  for (const line of targetLineRows) addTo(targetLines, line.expenseId, line.totalCents);
  rows.push(compare("Líneas de ticket por gasto", sourceLines, targetLines));
  rows.push(compareHash("Líneas: huella id|importe", migratedLines.map((line) => ({ id: line.id, amount: line.lineTotal })), targetLineRows.map((line) => ({ id: line.id, amount: line.totalCents }))));
  const assignedInSource = migratedLines.filter((line) => line.assignedToId !== null).length;
  const assignees = (await inChunks(targetLineRows.map((line) => line.id), (part) => db.selectFrom("expenses_receipt_line_assignee").select("id").where("lineItemId", "in", part).execute())).length;
  const assigneeWarnings = plan.anomalies.find((item) => item.code === "A-LINE-ASSIGNEE")?.count ?? 0;
  rows.push({ name: "Líneas con asignado", source: `${assignedInSource}`, target: `${assignees} filas + ${assigneeWarnings} avisos`, ok: assignedInSource === assignees + assigneeWarnings });

  // --- Presupuestos, series y partes de serie: por hogar.
  const plannedBudgets = planned("expenses_budget");
  const sourceBudgets: Groups = new Map();
  for (const budget of snapshot.budgets) {
    const row = plannedBudgets.get(budget.id);
    if (row) addTo(sourceBudgets, String(row["householdId"]), budget.amount);
  }
  const targetBudgets: Groups = new Map();
  for (const budget of await inChunks([...plannedBudgets.keys()], (part) => db.selectFrom("expenses_budget").select(["householdId", "amountCents"]).where("id", "in", part).execute())) addTo(targetBudgets, budget.householdId, budget.amountCents);
  rows.push(compare("Presupuestos por hogar", sourceBudgets, targetBudgets));
  rows.push(
    compareHash(
      "Presupuestos: huella id|importe",
      snapshot.budgets.filter((budget) => plannedBudgets.has(budget.id)).map((budget) => ({ id: budget.id, amount: budget.amount })),
      (await inChunks([...plannedBudgets.keys()], (part) => db.selectFrom("expenses_budget").select(["id", "amountCents"]).where("id", "in", part).execute())).map((row) => ({ id: row.id, amount: row.amountCents })),
    ),
  );

  const plannedSeries = planned("expenses_recurring_series");
  const sourceSeries: Groups = new Map();
  const expenseAmount = new Map(snapshot.expenses.map((expense) => [expense.id, expense.amount]));
  for (const series of snapshot.series) {
    const row = plannedSeries.get(series.id);
    if (!row || ownSeries.has(series.id)) continue;
    // El importe de una serie con plantilla (del mismo hogar) es el del gasto plantilla.
    const template = series.templateId !== null && plannedExpenses.get(series.templateId)?.["householdId"] === row["householdId"] ? expenseAmount.get(series.templateId) : undefined;
    addTo(sourceSeries, String(row["householdId"]), template ?? series.amount);
  }
  const targetSeries: Groups = new Map();
  for (const series of await inChunks([...plannedSeries.keys()].filter((id) => !ownSeries.has(id)), (part) => db.selectFrom("expenses_recurring_series").select(["householdId", "amountCents"]).where("id", "in", part).execute())) addTo(targetSeries, series.householdId, series.amountCents);
  rows.push(compare("Series por hogar", sourceSeries, targetSeries));
  const sourceRecurringSplits: Groups = new Map();
  for (const split of plan.tables.expenses_recurring_split) addTo(sourceRecurringSplits, String(split["householdId"]), 0);
  const targetRecurringSplits: Groups = new Map();
  for (const split of await inChunks([...plannedSeries.keys()], (part) => db.selectFrom("expenses_recurring_split").select("householdId").where("seriesId", "in", part).execute())) addTo(targetRecurringSplits, split.householdId, 0);
  rows.push(compare("Partes de serie por hogar (recuento)", sourceRecurringSplits, targetRecurringSplits));

  // --- Elementos de lista: recuento total y de marcados por lista. Solo lo importado: ni los
  // artículos añadidos en fogarr, ni los que ya no están en killbill (A-STALE), ni los borrados en
  // fogarr. Los marcados, sin aquellos cuya marca es de fogarr (8.3).
  const plannedItems = plan.tables.lists_item.map((row) => row.id).filter((id) => !lists.deleted.has(id));
  const migratedLists = new Set(plan.tables.lists_list.map((row) => row.id));
  const sourceItems: Groups = new Map();
  for (const item of snapshot.listItems) {
    if (!migratedLists.has(item.listId) || lists.deleted.has(item.id)) continue;
    addTo(sourceItems, `${item.listId}|todos`, 0);
    if (item.checked && !lists.ownCheck.has(item.id)) addTo(sourceItems, `${item.listId}|marcados`, 0);
  }
  const targetItems: Groups = new Map();
  for (const item of await inChunks(plannedItems, (part) => db.selectFrom("lists_item").select(["id", "listId", "isChecked"]).where("id", "in", part).execute())) {
    addTo(targetItems, `${item.listId}|todos`, 0);
    if (item.isChecked && !lists.ownCheck.has(item.id)) addTo(targetItems, `${item.listId}|marcados`, 0);
  }
  rows.push(compare("Elementos de lista importados (todos y marcados)", sourceItems, targetItems));

  return rows;
}
