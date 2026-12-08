// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import type { MobileModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.ExpensesPlaceholderWidget);

const manifest: MobileModuleManifest = {
  descriptor: expensesDescriptor,
  widgets: {
    "expenses.balance": load,
    "expenses.pendingSettlements": load,
    "expenses.monthSummary": load,
    "expenses.recent": load,
  },
};

export default manifest;
