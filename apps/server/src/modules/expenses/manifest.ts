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
    "expenses_receipt_scan_request",
    "expenses_budget",
    "expenses_recurring_series",
    "expenses_recurring_split",
    "expenses_import_tombstone",
    "expenses_member_guardian",
    "expenses_split_charge",
    "expenses_guardian_transfer",
    "expenses_shared_expense",
  ],
  router: () => import("./api/router").then((m) => m.expensesRouter),
  resolvers: {
    expense: () => import("./server/resolvers").then((m) => m.resolveExpenses),
    settlement: () => import("./server/resolvers").then((m) => m.resolveSettlements),
    recurringSeries: () => import("./server/resolvers").then((m) => m.resolveRecurringSeries),
    budget: () => import("./server/resolvers").then((m) => m.resolveBudgets),
    category: () => import("./server/resolvers").then((m) => m.resolveCategories),
    // La revisión de un ticket se identifica por su gasto: se resuelve como el gasto.
    receiptReview: () => import("./server/resolvers").then((m) => m.resolveExpenses),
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
  // Lectura en segundo plano del ticket que llega por la cola de la aplicación (RF-GAS-75 CA2):
  // Gastos consume su propio evento, que el bus entrega como trabajo de la cola
  // (`event.expenses.receiptScan.requested.expenses`, con reintentos), nunca en la petición.
  consumes: [
    {
      event: "expenses.receiptScan.requested",
      handler: () => import("./server/receipt-scan-requests.service").then((m) => m.onReceiptScanRequested),
    },
    // El núcleo borró un adjunto: si era el ticket de un gasto, se suelta el puntero para que
    // «con ticket» deje de contarlo (docs/spec/02-gastos.md, apartado 9). Idempotente.
    {
      event: "core.attachment.deleted",
      handler: () => import("./server/receipt-attachments.service").then((m) => m.onAttachmentDeleted),
    },
    // Quien sale del hogar pierde sus tutores y deja de serlo; quien se une (también un miembro que gana
    // cuenta) empieza sin ellos (RF-GAS-19 CA5). Idempotentes.
    {
      event: "core.member.left",
      handler: () => import("./server/guardians.service").then((m) => m.onMembershipChanged),
    },
    {
      event: "core.member.joined",
      handler: () => import("./server/guardians.service").then((m) => m.onMembershipChanged),
    },
    // El hogar pasa a «Saldando cuentas»: se proponen los pagos del plan completo (RF-GAS-42). Idempotente.
    {
      event: "core.household.statusChanged",
      handler: () => import("./server/closing.service").then((m) => m.onHouseholdStatusChanged),
    },
  ],
  providers: {
    // Único proveedor de costes: el «gasto asociado» de los demás módulos (RF-GAS-57).
    costs: () => import("./server/cost-provider").then((m) => m.costProvider),
    mcp: () => import("./mcp/tools").then((m) => m.expensesTools),
    export: () => import("./server/export").then((m) => m.expensesExporter),
    search: () => import("./server/search").then((m) => m.expensesSearch),
  },
  // Al reactivarlo: fotos borradas y lecturas que esperaban mientras estaba desactivado (RF-GAS-32 CA3, RF-GAS-75 CA7).
  lifecycle: {
    onEnable: () => import("./server/lifecycle").then((m) => m.prepareExpenses),
  },
  // TODO(expenses): el resto de `consumes`, el trabajo `expenses.receiptScans.purge` (hoy la respuesta
  // original de un escaneo se anula al leer otro ticket en el mismo hogar, `purgeRawResponses`
  // de `server/receipt-scans.service.ts`) y `providers.calendar`
  // de docs/spec/02-gastos.md, apartado 5.1.
  seed: () => import("./seed").then((m) => m.seedExpenses),
};

export default manifest;
