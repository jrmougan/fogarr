// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import { defineJob } from "@/core/jobs";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: expensesDescriptor,
  // Gastos, reparto, libro mayor, liquidaciones, categorías, etiquetas, perfiles de reparto,
  // desglose del ticket, lecturas de OCR, presupuestos y sus avisos, series recurrentes y huellas de importación.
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
    "expenses_budget_alert",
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
    // Respuestas originales de las lecturas de más de 30 días (RF-GAS-30 CA1b).
    defineJob({
      name: "expenses.receiptScans.purge",
      cron: "20 4 * * *",
      handler: () => import("./server/receipt-scans-purge.job").then((m) => m.purgeReceiptScans),
    }),
    // Umbrales alcanzados sin evento que lo diga: un gasto con fecha de mañana al empezar el mes, o lo ocurrido con el
    // módulo desactivado o el hogar sin actividad (RF-GAS-50 CA2). De día, porque puede avisar a personas.
    defineJob({
      name: "expenses.budgets.sweep",
      cron: "0 9 * * *",
      handler: () => import("./server/budget-alerts.service").then((m) => m.sweepBudgetAlerts),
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
    // Lo que puede hacer que un presupuesto llegue al 80 % o al 100 % (RF-GAS-50 CA2). Las series, los costes de
    // otros módulos y «pasar a compartido» emiten los mismos eventos que un gasto a mano. Un solo manejador, idempotente.
    ...["expenses.expense.created", "expenses.expense.updated", "expenses.import.completed", "expenses.budget.changed", "expenses.category.deleted"].map((event) => ({
      event,
      handler: () => import("./server/budget-alerts.service").then((m) => m.onBudgetAffected),
    })),
  ],
  providers: {
    // Único proveedor de costes: el «gasto asociado» de los demás módulos (RF-GAS-57).
    costs: () => import("./server/cost-provider").then((m) => m.costProvider),
    mcp: () => import("./mcp/tools").then((m) => m.expensesTools),
    mcpResources: () => import("./mcp/resources").then((m) => m.expensesResources),
    mcpPrompts: () => import("./mcp/prompts").then((m) => m.expensesPrompts),
    export: () => import("./server/export").then((m) => m.expensesExporter),
    search: () => import("./server/search").then((m) => m.expensesSearch),
    calendar: () => import("./server/calendar").then((m) => m.expensesCalendar),
  },
  // Al reactivarlo: fotos borradas y lecturas que esperaban mientras estaba desactivado (RF-GAS-32 CA3, RF-GAS-75 CA7).
  lifecycle: {
    onEnable: () => import("./server/lifecycle").then((m) => m.prepareExpenses),
  },
  seed: () => import("./seed").then((m) => m.seedExpenses),
};

export default manifest;
