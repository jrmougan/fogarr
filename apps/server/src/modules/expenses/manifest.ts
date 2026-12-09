// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: expensesDescriptor,
  // Gastos, reparto, libro mayor, liquidaciones, categorías, etiquetas y perfiles de reparto.
  // El resto de tablas de la especificación (presupuestos, series, tickets) está pendiente.
  tables: [
    "expenses_category",
    "expenses_expense",
    "expenses_split",
    "expenses_tag",
    "expenses_expense_tag",
    "expenses_member_profile",
    "expenses_ledger_account",
    "expenses_ledger_transaction",
    "expenses_ledger_entry",
    "expenses_settlement",
  ],
  router: () => import("./api/router").then((m) => m.expensesRouter),
  resolvers: {
    expense: () => import("./server/resolvers").then((m) => m.resolveExpenses),
    settlement: () => import("./server/resolvers").then((m) => m.resolveSettlements),
    recurringSeries: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
    budget: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
    category: () => import("./server/resolvers").then((m) => m.resolveCategories),
  },
  // TODO(expenses): `consumes`, `jobs` (expenses.recurring.materialize, expenses.receiptScans.purge)
  // y `providers` (costs, calendar, search, mcp, export) de docs/spec/02-gastos.md, apartado 5.1.
  seed: () => import("./seed").then((m) => m.seedExpenses),
};

export default manifest;
