// API pública de `@/core/mcp`: el servidor MCP (`/api/mcp`) y cómo declara un módulo sus
// herramientas, recursos y *prompts* (docs/spec/01-nucleo.md, RF-NUC-143 a 148; 02-arquitectura-modular.md, 6).
export { defineMcpPrompt, defineMcpResource, defineMcpTool, validateMcpPrompts, validateMcpResources, validateMcpTools } from "./define";
export { createMcpHandler, type McpHandler, type McpHandlerDeps } from "./handler";
export { calendarTools } from "./calendar-tools";
export { searchTools } from "./search-tools";
export { costTools } from "./cost-tools";
export { reminderTools } from "./reminder-tools";
export { createMcpCatalog, type McpCatalog, type McpModule } from "./tools";
export type { McpDeps } from "./run";
