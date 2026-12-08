import type { McpToolRegistrar } from "@/core/kernel";

/**
 * Herramientas MCP del módulo (`pets_<verbo>_<objeto>`). Llaman a los SERVICIOS del
 * módulo con un `HouseholdContext`, no a la API por HTTP, y reutilizan sus esquemas zod.
 *
 * TODO(pets): herramientas de docs/spec/04-mascotas.md y `providers.mcp` en el manifiesto.
 */
export const registerPetsTools: McpToolRegistrar = () => {
  // Sin herramientas todavía.
};
