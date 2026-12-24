// API pública de `@/core/kernel`.
export { isReadOnlyActor, isWebSession } from "./context";
export type { Actor, HouseholdContext } from "./context";
export type {
  CalendarItem,
  CalendarProvider,
  CostProvider,
  CostRecord,
  ContactUsageProvider,
  CostSharedFields,
  EntityResolver,
  EntityVisibility,
  EventDelivery,
  EventHandler,
  EventSubscription,
  ExportSink,
  ExportTableDecision,
  HouseholdExporter,
  HouseholdExportScope,
  JobDef,
  JobHandler,
  JobRun,
  ListTargetProvider,
  CostCopies,
  CostCopy,
  CostTargetProvider,
  McpPrompt,
  McpResource,
  McpRun,
  McpTool,
  McpToolRun,
  ModuleLifecycle,
  ModuleRouter,
  SearchHit,
  SearchProvider,
  SearchQuery,
  SeedFn,
  ServerModuleManifest,
  SyncEntity,
  SyncProvider,
  VisibilityProvider,
} from "./module";
export { CORE_EVENTS, defineRegistry, validateManifests, type ModuleRegistry } from "./registry";
export type { ModuleMessageLoaders } from "./bootstrap";
export { describeError, type ErrorReport } from "./describe-error";
export { logger, loggerOptions } from "./logger";
export { createShutdown, type ClosableServer, type ShutdownDeps } from "./shutdown";
