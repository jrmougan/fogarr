// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import type { WebModuleManifest } from "@/core/household";

// «Liquidaciones pendientes» y «Resumen del mes» siguen provisionales: dependen de las
// liquidaciones y de los presupuestos (apartados 3.5 y 3.7 de la especificación).
const placeholder = () => import("./widgets/placeholder-widget").then((m) => m.ExpensesPlaceholderWidget);

const manifest: WebModuleManifest = {
  descriptor: expensesDescriptor,
  widgets: {
    "expenses.balance": () => import("./widgets/balance-widget").then((m) => m.BalanceWidget),
    "expenses.pendingSettlements": placeholder,
    "expenses.monthSummary": placeholder,
    "expenses.recent": () => import("./widgets/recent-widget").then((m) => m.RecentExpensesWidget),
  },
  messages: {
    es: () => import("@fogarr/module-expenses/i18n/es.json"),
    gl: () => import("@fogarr/module-expenses/i18n/gl.json"),
    en: () => import("@fogarr/module-expenses/i18n/en.json"),
  },
};

export default manifest;
