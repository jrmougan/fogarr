import type { McpTool } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`maintenance_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod. Se declaran con `defineMcpTool` de `@/core/mcp`.
 *
 * TODO(maintenance): herramientas de docs/spec/06-mantenimiento.md y `providers.mcp` en el manifiesto.
 */
export const maintenanceTools: readonly McpTool[] = [];
