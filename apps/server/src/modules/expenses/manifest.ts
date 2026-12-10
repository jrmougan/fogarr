// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import { defineJob } from "@/core/jobs";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: expensesDescriptor,
  // Gastos, reparto, libro mayor, liquidaciones, categorías, etiquetas, perfiles de reparto,
  // desglose del ticket, lecturas de OCR, presupuestos, series recurrentes y huellas de importación.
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
    "expenses_receipt_line_item",
    "expenses_receipt_line_assignee",
    "expenses_receipt_scan",
    "expenses_budget",
    "expenses_recurring_series",
    "expenses_recurring_split",
    "expenses_import_tombstone",
  ],
  router: () => import("./api/router").then((m) => m.expensesRouter),
  resolvers: {
    expense: () => import("./server/resolvers").then((m) => m.resolveExpenses),
    settlement: () => import("./server/resolvers").then((m) => m.resolveSettlements),
    recurringSeries: () => import("./server/resolvers").then((m) => m.resolveRecurringSeries),
    budget: () => import("./server/resolvers").then((m) => m.resolveBudgets),
    category: () => import("./server/resolvers").then((m) => m.resolveCategories),
  },
  // Cada hora (minuto 5): crea las ocurrencias vencidas de las series de cada hogar, con «hoy»
  // en la zona horaria de cada uno (RF-GAS-51). Al llevar `cron` es exclusivo: no se solapa
  // consigo mismo, tampoco entre procesos; y aunque se solapara, cada ocurrencia se reclama.
  jobs: [
    defineJob({
      name: "expenses.recurring.materialize",
      cron: "5 * * * *",
      handler: () => import("./server/recurring.job").then((m) => m.materializeRecurring),
    }),
  ],
  // TODO(expenses): `consumes`, el trabajo `expenses.receiptScans.purge` (hoy la respuesta
  // original de un escaneo se anula al leer otro ticket en el mismo hogar, `purgeRawResponses`
  // de `server/receipt-scans.service.ts`) y `providers` (costs, calendar, search, mcp, export)
  // de docs/spec/02-gastos.md, apartado 5.1.
  seed: () => import("./seed").then((m) => m.seedExpenses),
};

export default manifest;
