// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import type { WebModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.ExpensesPlaceholderWidget);

const manifest: WebModuleManifest = {
  descriptor: expensesDescriptor,
  widgets: {
    "expenses.balance": load,
    "expenses.pendingSettlements": load,
    "expenses.monthSummary": load,
    "expenses.recent": load,
  },
  messages: {
    es: () => import("@fogarr/module-expenses/i18n/es.json"),
    gl: () => import("@fogarr/module-expenses/i18n/gl.json"),
    en: () => import("@fogarr/module-expenses/i18n/en.json"),
  },
};

export default manifest;
