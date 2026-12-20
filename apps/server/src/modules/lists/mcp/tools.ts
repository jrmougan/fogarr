import type { McpTool } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`lists_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod. Se declaran con `defineMcpTool` de `@/core/mcp`.
 *
 * TODO(lists): herramientas de docs/spec/03-listas.md y `providers.mcp` en el manifiesto.
 */
export const listsTools: readonly McpTool[] = [];
