// API pública de `@/core/household`: registro de módulos de la aplicación y navegación.
export {
  dashboardWidgets,
  defineMobileRegistry,
  moduleTabs,
  outboxPurposes,
  outboxSentHandler,
  visibleModuleTabs,
  webOnlyModules,
  widgetTitleKey,
  validateMobileManifests,
  type HouseholdAccess,
  type MobileModuleManifest,
  type MobileRegistry,
  type ModuleReplica,
  type ModuleTab,
  type WidgetProps,
} from "./registry";
export { ModulesProvider, useMobileRegistry } from "./modules-context";
export { HouseholdIdProvider, useHouseholdId } from "./household-id";
