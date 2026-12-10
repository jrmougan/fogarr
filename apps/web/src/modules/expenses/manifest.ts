// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import type { WebModuleManifest } from "@/core/household";

const manifest: WebModuleManifest = {
  descriptor: expensesDescriptor,
  widgets: {
    "expenses.balance": () => import("./widgets/balance-widget").then((m) => m.BalanceWidget),
    "expenses.pendingSettlements": () => import("./widgets/pending-settlements-widget").then((m) => m.PendingSettlementsWidget),
    "expenses.monthSummary": () => import("./widgets/month-summary-widget").then((m) => m.MonthSummaryWidget),
    "expenses.recent": () => import("./widgets/recent-widget").then((m) => m.RecentExpensesWidget),
  },
  messages: {
    es: () => import("@fogarr/module-expenses/i18n/es.json"),
    gl: () => import("@fogarr/module-expenses/i18n/gl.json"),
    en: () => import("@fogarr/module-expenses/i18n/en.json"),
  },
};

export default manifest;
