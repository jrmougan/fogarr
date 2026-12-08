import type { McpToolRegistrar } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`lists_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod.
 *
 * TODO(lists): herramientas de docs/spec/03-listas.md y `providers.mcp` en el manifiesto.
 */
export const registerListsTools: McpToolRegistrar = () => {
  // Sin herramientas todavía.
};
