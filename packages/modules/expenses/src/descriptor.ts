// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Gastos»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/02-gastos.md.
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import {
  budgetChangedEventSchema,
  categoryDeletedEventSchema,
  EXPENSES_DEFAULT_SETTINGS,
  expenseCreatedEventSchema,
  expenseDeletedEventSchema,
  expensesSettingsSchema,
  expenseUpdatedEventSchema,
  importCompletedEventSchema,
  receiptScanCompletedEventSchema,
  receiptScanRequestedEventSchema,
  recurringSeriesEventSchema,
  settlementEventSchema,
  settlementRequestedEventSchema,
} from "./domain/types";

export const expensesDescriptor: ModuleDescriptor = {
  id: "expenses",
  nameKey: "expenses.module.name",
  descriptionKey: "expenses.module.description",
  icon: "Receipt",
  version: 1,
  defaultEnabled: { PERSONAL: true, HOME: true, GROUP: true, EPHEMERAL: true },
  allowedHouseholdTypes: ["PERSONAL", "HOME", "GROUP", "EPHEMERAL"],
  routes: { basePath: "/expenses", apiBasePath: "/expenses" },
  navigation: [
    { id: "expenses.home", labelKey: "expenses.nav.home", icon: "Receipt", href: "/expenses", placement: "primary", order: 10, permission: "expenses.expense.read" },
    { id: "expenses.balances", labelKey: "expenses.nav.balances", icon: "Scale", href: "/expenses/balances", placement: "secondary", order: 11, permission: "expenses.balance.read" },
    { id: "expenses.budgets", labelKey: "expenses.nav.budgets", icon: "PiggyBank", href: "/expenses/budgets", placement: "secondary", order: 12, permission: "expenses.budget.read" },
    { id: "expenses.recurring", labelKey: "expenses.nav.recurring", icon: "Repeat", href: "/expenses/recurring", placement: "secondary", order: 13, permission: "expenses.recurring.read", clients: ["web"] },
    { id: "expenses.analytics", labelKey: "expenses.nav.analytics", icon: "ChartPie", href: "/expenses/analytics", placement: "secondary", order: 14, permission: "expenses.analytics.read", clients: ["web"] },
    { id: "expenses.categories", labelKey: "expenses.nav.categories", icon: "Tags", href: "/expenses/categories", placement: "secondary", order: 15, permission: "expenses.category.read", clients: ["web"] },
    { id: "expenses.import", labelKey: "expenses.nav.import", icon: "Upload", href: "/expenses/import", placement: "secondary", order: 16, permission: "expenses.import.run", clients: ["web"] },
    { id: "expenses.settings", labelKey: "expenses.nav.settings", icon: "Settings", href: "/expenses/settings", placement: "secondary", order: 17, permission: "expenses.settings.manage", clients: ["web"] },
  ],
  permissions: [
    { key: "expenses.expense.read", labelKey: "expenses.perm.expenseRead", minRole: "GUEST" },
    { key: "expenses.expense.create", labelKey: "expenses.perm.expenseCreate", minRole: "GUEST" },
    { key: "expenses.expense.updateOwn", labelKey: "expenses.perm.expenseUpdateOwn", minRole: "GUEST", ownOnly: true },
    { key: "expenses.expense.deleteOwn", labelKey: "expenses.perm.expenseDeleteOwn", minRole: "GUEST", ownOnly: true },
    { key: "expenses.expense.update", labelKey: "expenses.perm.expenseUpdate", minRole: "MEMBER" },
    { key: "expenses.expense.delete", labelKey: "expenses.perm.expenseDelete", minRole: "MEMBER" },
    { key: "expenses.receipt.scan", labelKey: "expenses.perm.receiptScan", minRole: "GUEST" },
    { key: "expenses.balance.read", labelKey: "expenses.perm.balanceRead", minRole: "GUEST" },
    { key: "expenses.settlement.read", labelKey: "expenses.perm.settlementRead", minRole: "GUEST" },
    { key: "expenses.settlement.create", labelKey: "expenses.perm.settlementCreate", minRole: "GUEST" },
    { key: "expenses.settlement.confirm", labelKey: "expenses.perm.settlementConfirm", minRole: "GUEST" },
    { key: "expenses.settlement.manage", labelKey: "expenses.perm.settlementManage", minRole: "ADMIN" },
    { key: "expenses.category.read", labelKey: "expenses.perm.categoryRead", minRole: "GUEST" },
    { key: "expenses.tag.read", labelKey: "expenses.perm.tagRead", minRole: "GUEST" },
    { key: "expenses.category.manage", labelKey: "expenses.perm.categoryManage", minRole: "ADMIN" },
    { key: "expenses.tag.manage", labelKey: "expenses.perm.tagManage", minRole: "MEMBER" },
    { key: "expenses.budget.read", labelKey: "expenses.perm.budgetRead", minRole: "LIMITED" },
    { key: "expenses.recurring.read", labelKey: "expenses.perm.recurringRead", minRole: "LIMITED" },
    { key: "expenses.analytics.read", labelKey: "expenses.perm.analyticsRead", minRole: "LIMITED" },
    { key: "expenses.budget.manage", labelKey: "expenses.perm.budgetManage", minRole: "MEMBER" },
    { key: "expenses.recurring.manage", labelKey: "expenses.perm.recurringManage", minRole: "MEMBER" },
    { key: "expenses.import.run", labelKey: "expenses.perm.importRun", minRole: "MEMBER" },
    { key: "expenses.export.run", labelKey: "expenses.perm.exportRun", minRole: "MEMBER" },
    { key: "expenses.settings.manage", labelKey: "expenses.perm.settingsManage", minRole: "ADMIN" },
  ],
  entities: [
    { type: "expense", labelKey: "expenses.entity.expense", icon: "Receipt", attachable: true, remindable: false, costable: false, href: (id) => `/expenses/${id}` },
    { type: "settlement", labelKey: "expenses.entity.settlement", icon: "HandCoins", attachable: false, remindable: false, costable: false, href: (id) => `/expenses/settlements/${id}` },
    { type: "recurringSeries", labelKey: "expenses.entity.recurringSeries", icon: "Repeat", attachable: false, remindable: false, costable: false, href: () => "/expenses/recurring" },
    { type: "budget", labelKey: "expenses.entity.budget", icon: "PiggyBank", attachable: false, remindable: false, costable: false, href: () => "/expenses/budgets" },
    { type: "category", labelKey: "expenses.entity.category", icon: "Tags", attachable: false, remindable: false, costable: false, href: () => "/expenses/categories" },
    // La revisión de un ticket leído en segundo plano (RF-GAS-75 CA2): su identificador es el
    // del GASTO; es el destino del aviso «Ticket listo para revisar».
    { type: "receiptReview", labelKey: "expenses.entity.receiptReview", icon: "Receipt", attachable: false, remindable: false, costable: false, href: (id) => `/expenses/${id}/review` },
  ],
  // Pendiente del apartado 9 de docs/spec/02-gastos.md: umbrales de presupuesto y
  // `recurringSeries.updated` (v1).
  events: [
    { name: "expenses.expense.created", schema: expenseCreatedEventSchema, audit: true },
    { name: "expenses.expense.updated", schema: expenseUpdatedEventSchema, audit: true },
    { name: "expenses.expense.deleted", schema: expenseDeletedEventSchema, audit: true },
    { name: "expenses.category.deleted", schema: categoryDeletedEventSchema, audit: true },
    { name: "expenses.budget.changed", schema: budgetChangedEventSchema, audit: true },
    { name: "expenses.recurringSeries.created", schema: recurringSeriesEventSchema, audit: true },
    { name: "expenses.recurringSeries.ended", schema: recurringSeriesEventSchema, audit: true },
    { name: "expenses.settlement.requested", schema: settlementRequestedEventSchema, audit: true },
    { name: "expenses.settlement.updated", schema: settlementEventSchema, audit: true },
    { name: "expenses.settlement.confirmed", schema: settlementEventSchema, audit: true },
    { name: "expenses.settlement.rejected", schema: settlementEventSchema, audit: true },
    { name: "expenses.settlement.cancelled", schema: settlementEventSchema, audit: true },
    { name: "expenses.settlement.voided", schema: settlementEventSchema, audit: true },
    { name: "expenses.import.completed", schema: importCompletedEventSchema, audit: true },
    // Sin auditoría: una lectura de ticket no es un cambio del hogar.
    { name: "expenses.receiptScan.completed", schema: receiptScanCompletedEventSchema, audit: false },
    // Sin auditoría: pide leer en segundo plano el ticket que llegó por la cola; lo consume el
    // propio módulo como trabajo de la cola (RF-GAS-75 CA2).
    { name: "expenses.receiptScan.requested", schema: receiptScanRequestedEventSchema, audit: false },
  ],
  dashboard: [
    { id: "expenses.balance", order: 10, size: "small", permission: "expenses.balance.read" },
    { id: "expenses.pendingSettlements", order: 11, size: "small", permission: "expenses.settlement.read" },
    { id: "expenses.monthSummary", order: 12, size: "small", permission: "expenses.analytics.read" },
    { id: "expenses.recent", order: 13, size: "wide", permission: "expenses.expense.read" },
  ],
  settings: { schema: expensesSettingsSchema, defaults: EXPENSES_DEFAULT_SETTINGS },
  offline: { level: "queue" },
};
