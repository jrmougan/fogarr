import type { McpToolRegistrar } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`expenses_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod.
 *
 * TODO(expenses): herramientas de docs/spec/02-gastos.md y `providers.mcp` en el manifiesto.
 */
export const registerExpensesTools: McpToolRegistrar = () => {
  // Sin herramientas todavía.
};
