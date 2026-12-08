import type { McpToolRegistrar } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`vehicles_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod.
 *
 * TODO(vehicles): herramientas de docs/spec/05-vehiculos.md y `providers.mcp` en el manifiesto.
 */
export const registerVehiclesTools: McpToolRegistrar = () => {
  // Sin herramientas todavía.
};
