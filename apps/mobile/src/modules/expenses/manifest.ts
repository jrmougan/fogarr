// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Gastos». Especificación: docs/spec/02-gastos.md.
// Pantallas: inicio en la pestaña (`(tabs)/expenses/index.tsx`); alta, detalle, edición, saldos y
// pagos en la pila del hogar (`h/[householdId]/expenses/`), con las mismas rutas que la web.
import { expensesDescriptor } from "@fogarr/module-expenses/descriptor";
import type { MobileModuleManifest } from "@/core/household";
import { onExpensesSent } from "./data/hooks";
import { RECEIPT_PURPOSE } from "./data/pending-receipts";
import { receiptPurpose } from "./data/receipt-purpose";

const widgets = () => import("./widgets/expenses-widgets");

const manifest: MobileModuleManifest = {
  descriptor: expensesDescriptor,
  widgets: {
    "expenses.balance": () => widgets().then((m) => m.BalanceWidget),
    "expenses.pendingSettlements": () => widgets().then((m) => m.PendingSettlementsWidget),
    "expenses.monthSummary": () => widgets().then((m) => m.MonthSummaryWidget),
    "expenses.recent": () => widgets().then((m) => m.RecentExpensesWidget),
  },
  // El alta que confirma el servidor entra ya en la cronología guardada (sin parpadeo); la foto
  // de un ticket subida por la cola se vincula a su gasto (RF-GAS-75 CA2).
  outbox: { onSent: onExpensesSent, purposes: { [RECEIPT_PURPOSE]: receiptPurpose } },
};

export default manifest;
