// API pública de `@/core/household`: hogar abierto, registro de módulos y navegación.
export {
  can,
  LAST_HOUSEHOLD_STORAGE_KEY,
  lastHouseholdId,
  loadHousehold,
  requireModule,
  requirePermission,
  visibleNavigation,
  type HouseholdView,
  type RouterContext,
} from "./household";
export {
  defineWebRegistry,
  MODULE_ROUTES,
  moduleNavigation,
  validateWebManifests,
  webWidgetIds,
  type ModuleNavItem,
  type WebModuleManifest,
  type WebRegistry,
  type WidgetProps,
} from "./module";
