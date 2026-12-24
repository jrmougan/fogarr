import { api } from "@/core/http";
import { getAnalyticsSummary, getTopProducts } from "../server/analytics.service";
import { getBalances } from "../server/balances.service";
import { listBudgets, removeBudget, setBudget } from "../server/budgets.service";
import { createCategory, duplicateCategory, listCategories, removeCategory, reorderCategories, updateCategory } from "../server/categories.service";
import { exportCsv } from "../server/exports.service";
import { createExpense, getExpense, getReceiptLines, listExpenses, removeExpense, setExpenseReceipt, updateExpense } from "../server/expenses.service";
import { setGuardians } from "../server/guardians.service";
import { importExpenses, previewImport } from "../server/imports.service";
import { dismissReview } from "../server/receipt-scan-requests.service";
import { getOcrStatus, getScan, scanReceipt } from "../server/receipt-scans.service";
import { recreateSeries } from "../server/recurring-recreate.service";
import { pauseSeries, resumeSeries, updateSeries } from "../server/recurring-update.service";
import { endSeries, getSeries, listSeries } from "../server/recurring.service";
import { getMemberProfile, getSettings, listMemberProfiles, setMemberProfile, setSettings } from "../server/settings.service";
import { shareExpense } from "../server/share.service";
import { cancelSettlement, confirmSettlement, createSettlement, getSettlement, listSettlements, rejectSettlement, updateSettlement, voidSettlement } from "../server/settlements.service";
import { createTag, listTags, removeTag, updateTag } from "../server/tags.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const expensesRouter = api.expenses.router({
  expenses: {
    list: api.expenses.expenses.list.handler(({ input, context }) => listExpenses(context.ctx, input, context.t)),
    create: api.expenses.expenses.create.handler(({ input, context }) => createExpense(context.ctx, input, context.t)),
    get: api.expenses.expenses.get.handler(({ input, context }) => getExpense(context.ctx, input, context.t)),
    update: api.expenses.expenses.update.handler(({ input, context }) => updateExpense(context.ctx, input, context.t)),
    remove: api.expenses.expenses.remove.handler(({ input, context }) => removeExpense(context.ctx, input)),
    share: api.expenses.expenses.share.handler(({ input, context }) => shareExpense(context.ctx, input, context.t)),
    setReceipt: api.expenses.expenses.setReceipt.handler(({ input, context }) => setExpenseReceipt(context.ctx, input, context.t)),
    receiptLines: api.expenses.expenses.receiptLines.handler(({ input, context }) => getReceiptLines(context.ctx, input)),
  },
  receipts: {
    // `signal`: si el cliente cierra la pantalla de escaneo, la llamada al proveedor se cancela.
    scan: api.expenses.receipts.scan.handler(({ input, context, signal }) => scanReceipt(context.ctx, input, { signal })),
    getScan: api.expenses.receipts.getScan.handler(({ input, context }) => getScan(context.ctx, input)),
    dismissReview: api.expenses.receipts.dismissReview.handler(({ input, context }) => dismissReview(context.ctx, input)),
    ocrStatus: api.expenses.receipts.ocrStatus.handler(({ context }) => getOcrStatus(context.ctx)),
  },
  balances: {
    get: api.expenses.balances.get.handler(({ context }) => getBalances(context.ctx)),
  },
  settlements: {
    list: api.expenses.settlements.list.handler(({ input, context }) => listSettlements(context.ctx, input)),
    create: api.expenses.settlements.create.handler(({ input, context }) => createSettlement(context.ctx, input)),
    get: api.expenses.settlements.get.handler(({ input, context }) => getSettlement(context.ctx, input)),
    update: api.expenses.settlements.update.handler(({ input, context }) => updateSettlement(context.ctx, input)),
    confirm: api.expenses.settlements.confirm.handler(({ input, context }) => confirmSettlement(context.ctx, input)),
    reject: api.expenses.settlements.reject.handler(({ input, context }) => rejectSettlement(context.ctx, input)),
    cancel: api.expenses.settlements.cancel.handler(({ input, context }) => cancelSettlement(context.ctx, input)),
    void: api.expenses.settlements.void.handler(({ input, context }) => voidSettlement(context.ctx, input)),
  },
  categories: {
    list: api.expenses.categories.list.handler(({ context }) => listCategories(context.ctx, context.t)),
    create: api.expenses.categories.create.handler(({ input, context }) => createCategory(context.ctx, input, context.t)),
    update: api.expenses.categories.update.handler(({ input, context }) => updateCategory(context.ctx, input, context.t)),
    reorder: api.expenses.categories.reorder.handler(({ input, context }) => reorderCategories(context.ctx, input, context.t)),
    duplicate: api.expenses.categories.duplicate.handler(({ input, context }) => duplicateCategory(context.ctx, input, context.t)),
    remove: api.expenses.categories.remove.handler(({ input, context }) => removeCategory(context.ctx, input, context.t)),
  },
  tags: {
    list: api.expenses.tags.list.handler(({ context }) => listTags(context.ctx)),
    create: api.expenses.tags.create.handler(({ input, context }) => createTag(context.ctx, input)),
    update: api.expenses.tags.update.handler(({ input, context }) => updateTag(context.ctx, input)),
    remove: api.expenses.tags.remove.handler(({ input, context }) => removeTag(context.ctx, input)),
  },
  budgets: {
    list: api.expenses.budgets.list.handler(({ input, context }) => listBudgets(context.ctx, input)),
    set: api.expenses.budgets.set.handler(({ input, context }) => setBudget(context.ctx, input, context.t)),
    remove: api.expenses.budgets.remove.handler(({ input, context }) => removeBudget(context.ctx, input, context.t)),
  },
  recurring: {
    list: api.expenses.recurring.list.handler(({ context }) => listSeries(context.ctx)),
    get: api.expenses.recurring.get.handler(({ input, context }) => getSeries(context.ctx, input)),
    end: api.expenses.recurring.end.handler(({ input, context }) => endSeries(context.ctx, input)),
    recreate: api.expenses.recurring.recreate.handler(({ input, context }) => recreateSeries(context.ctx, input)),
    update: api.expenses.recurring.update.handler(({ input, context }) => updateSeries(context.ctx, input)),
    pause: api.expenses.recurring.pause.handler(({ input, context }) => pauseSeries(context.ctx, input)),
    resume: api.expenses.recurring.resume.handler(({ input, context }) => resumeSeries(context.ctx, input)),
  },
  imports: {
    create: api.expenses.imports.create.handler(({ input, context }) => importExpenses(context.ctx, input)),
    preview: api.expenses.imports.preview.handler(({ input, context }) => previewImport(context.ctx, input)),
  },
  exports: {
    csv: api.expenses.exports.csv.handler(({ input, context }) => exportCsv(context.ctx, input, context.t)),
  },
  analytics: {
    summary: api.expenses.analytics.summary.handler(({ input, context }) => getAnalyticsSummary(context.ctx, input)),
    topProducts: api.expenses.analytics.topProducts.handler(({ input, context }) => getTopProducts(context.ctx, input)),
  },
  memberProfiles: {
    list: api.expenses.memberProfiles.list.handler(({ context }) => listMemberProfiles(context.ctx)),
    get: api.expenses.memberProfiles.get.handler(({ input, context }) => getMemberProfile(context.ctx, input)),
    set: api.expenses.memberProfiles.set.handler(({ input, context }) => setMemberProfile(context.ctx, input)),
    setGuardians: api.expenses.memberProfiles.setGuardians.handler(({ input, context }) => setGuardians(context.ctx, input)),
  },
  settings: {
    get: api.expenses.settings.get.handler(({ context }) => getSettings(context.ctx)),
    set: api.expenses.settings.set.handler(({ input, context }) => setSettings(context.ctx, input)),
  },
});
