import { api } from "@/core/http";
import { listExpenses } from "../server/expenses.service";

// Implementación del contrato del módulo. Un manejador no contiene lógica: llama a un
// servicio. Si falta un procedimiento del contrato, este fichero no compila.
export const expensesRouter = api.expenses.router({
  expenses: {
    list: api.expenses.expenses.list.handler(({ input, context }) => listExpenses(context.ctx, input)),
  },
});
