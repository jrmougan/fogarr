import { exportTable, tableExporter } from "@/core/export";

// Exportación de Gastos (RF-GAS-61, RF-NUC-134): `expenses.json`. Todo lo que sale lo ve ya
// cualquier miembro en la API; los importes van en céntimos, como están guardados. Los métodos de
// pago y el reparto predeterminado son ajustes del módulo: van en `core.json` (`modules`).

export const expensesExporter = tableExporter({
  formatVersion: 1,
  tables: [
    // Catálogo: el cliente acotado lee las del hogar y las de sistema, que los gastos referencian.
    exportTable({
      table: "expenses_category",
      as: "categories",
      entity: "category",
      columns: ["id", "isSystem", "key", "name", "emoji", "icon", "hex", "sortOrder", "archivedAt", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "expenses_tag",
      as: "tags",
      columns: ["id", "name", "color", "createdAt", "updatedAt"],
      omit: { nameNormalized: "derivada de `name`, para buscar repetidos" },
    }),
    exportTable({
      table: "expenses_member_profile",
      as: "memberProfiles",
      columns: ["id", "memberId", "includeInDefaultSplit", "defaultShares", "createdAt", "updatedAt"],
    }),
    exportTable({ table: "expenses_guardian_transfer", as: "guardianTransfers", columns: ["id", "dependentMemberId", "guardianMemberId", "amountCents", "date", "debtId", "opens", "supportId", "supportCents", "triggerId", "triggerCents", "seq", "createdAt"] }),
    exportTable({ table: "expenses_member_guardian", as: "memberGuardians", columns: ["id", "dependentMemberId", "guardianMemberId", "createdAt"] }),
    exportTable({
      table: "expenses_recurring_series",
      as: "recurringSeries",
      entity: "recurringSeries",
      columns: [
        "id", "status", "description", "notes", "amountCents", "categoryId", "tagIds", "paidByMemberId", "splitStrategy", "allParticipants",
        "unit", "every", "anchorDay", "startDate", "firstDate", "endDate", "nextRunDate", "awaitsImport", "failureCode", "failedAt", "createdByMemberId", "createdAt", "updatedAt",
      ],
      omit: { failureNotifiedAt: "marca interna del aviso ya enviado" },
    }),
    exportTable({
      table: "expenses_recurring_split",
      as: "recurringSplits",
      columns: ["id", "seriesId", "memberId", "amountCents", "inputValue", "createdAt"],
    }),
    exportTable({
      table: "expenses_expense",
      as: "expenses",
      entity: "expense",
      columns: [
        "id", "date", "description", "notes", "amountCents", "currency", "categoryId", "paidByMemberId", "splitStrategy", "receiptAttachmentId",
        "merchantName", "merchantAddress", "merchantTaxId", "receiptNumber", "purchaseTime",
        "seriesId", "occurrenceDate", "originModule", "originType", "originId", "createdByMemberId", "createdAt", "updatedAt",
      ],
      omit: {
        clientInputHash: "hash interno para reconocer un alta repetida",
        importFingerprint: "huella interna de la importación de CSV",
        descriptionSearch: "derivada de `description`, para buscar",
        purchaseSearch: "derivada de los datos del comercio, para buscar",
      },
    }),
    exportTable({
      table: "expenses_split",
      as: "splits",
      columns: ["id", "expenseId", "memberId", "amountCents", "inputValue", "createdAt", "updatedAt"],
    }),
    exportTable({ table: "expenses_split_charge", as: "splitCharges", columns: ["id", "expenseId", "dependentMemberId", "guardianMemberId", "amountCents", "createdAt"] }),
    exportTable({ table: "expenses_expense_tag", as: "expenseTags", columns: ["id", "expenseId", "tagId", "createdAt"] }),
    exportTable({
      table: "expenses_receipt_line_item",
      as: "receiptLineItems",
      columns: ["id", "expenseId", "position", "description", "quantity", "unitPriceCents", "totalCents", "createdAt", "updatedAt"],
    }),
    exportTable({ table: "expenses_receipt_line_assignee", as: "receiptLineAssignees", columns: ["id", "lineItemId", "memberId", "createdAt"] }),
    exportTable({
      table: "expenses_settlement",
      as: "settlements",
      entity: "settlement",
      columns: [
        "id", "date", "fromMemberId", "toMemberId", "amountCents", "currency", "method", "note", "status", "origin", "expenseId", "rejectionReason",
        "resolvedAt", "resolvedByMemberId", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({ table: "expenses_ledger_account", as: "ledgerAccounts", columns: ["id", "memberId", "createdAt", "updatedAt"] }),
    exportTable({
      table: "expenses_ledger_transaction",
      as: "ledgerTransactions",
      columns: ["id", "kind", "amountCents", "postedDate", "expenseId", "settlementId", "guardianTransferId", "attribution", "createdAt", "updatedAt"],
      omit: { dedupeKey: "clave interna que evita asientos repetidos" },
    }),
    exportTable({ table: "expenses_ledger_entry", as: "ledgerEntries", columns: ["id", "transactionId", "accountId", "amountCents", "createdAt"] }),
    exportTable({
      table: "expenses_budget",
      as: "budgets",
      entity: "budget",
      columns: ["id", "categoryId", "amountCents", "validFrom", "validTo", "createdByMemberId", "createdAt", "updatedAt"],
    }),
  ],
  omittedTables: {
    expenses_budget_alert: "marca interna de los avisos de presupuesto ya enviados",
    expenses_receipt_scan: "respuesta del proveedor de OCR; lo que se aceptó está en las líneas del ticket",
    expenses_receipt_scan_request: "estado interno de la lectura en segundo plano, que solo ve quien hizo la foto",
    expenses_import_tombstone: "huellas internas de la importación de CSV",
    expenses_shared_expense: "rastro interno de lo que se pasó a otro hogar, para no pasarlo dos veces",
  },
});
