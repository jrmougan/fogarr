import type { McpResource } from "@/core/kernel";
import { defineMcpResource } from "@/core/mcp";
import { listBudgets } from "../server/budgets.service";

// Recursos MCP de Gastos (docs/spec/01-nucleo.md, RF-NUC-146; docs/spec/02-gastos.md, apartado 5.6).

export const expensesResources: readonly McpResource[] = [
  defineMcpResource({
    name: "expenses_budget_summary",
    title: "Presupuestos del mes",
    description: "Presupuesto de cada categoría en el mes en curso, en la zona horaria del hogar, con lo gastado, el porcentaje y su estado, y lo gastado en las categorías sin presupuesto. Lo mismo que expenses_list_budgets sin mes.",
    path: "budget-summary",
    permission: "expenses.budget.read",
    read: (ctx) => listBudgets(ctx, {}),
  }),
];
