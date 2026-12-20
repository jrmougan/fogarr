import type { McpTool } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`expenses_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod. Se declaran con `defineMcpTool` de `@/core/mcp`.
 *
 * TODO(expenses): herramientas de docs/spec/02-gastos.md y `providers.mcp` en el manifiesto.
 */
export const expensesTools: readonly McpTool[] = [];
