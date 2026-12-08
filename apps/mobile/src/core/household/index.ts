// API pública de `@/core/household`: registro de módulos de la aplicación y navegación.
export {
  defineMobileRegistry,
  moduleTabs,
  validateMobileManifests,
  type MobileModuleManifest,
  type MobileRegistry,
  type ModuleReplica,
  type ModuleTab,
  type WidgetProps,
} from "./registry";
export { ModulesProvider, useMobileRegistry } from "./modules-context";
