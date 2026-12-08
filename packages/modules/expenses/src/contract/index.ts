// Contrato de API del módulo «Gastos» (oRPC, contract-first con rutas REST reales).
// Rutas bajo /api/v1/households/{householdId}/expenses. Especificación: docs/spec/02-gastos.md.
import { base, householdParams, householdRoute, pageOf, pageQuerySchema } from "@fogarr/core/contract";
import { expenseSchema } from "../domain/types";

// TODO(expenses): resto de procedimientos del contrato de la especificación. Cada uno declara
// `module`, `permission` (o `public`) y `since`; los encolables sin conexión, `offline: true`.
export const expensesContract = {
  expenses: {
    list: base
      .meta({ module: "expenses", permission: "expenses.expense.read", since: 1 })
      .route({ method: "GET", path: householdRoute("/expenses/expenses"), summary: "Gastos del hogar" })
      .input(householdParams.extend(pageQuerySchema.shape))
      .output(pageOf(expenseSchema)),
  },
};

export type ExpensesContract = typeof expensesContract;
