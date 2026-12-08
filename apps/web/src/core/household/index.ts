// API pública de `@/core/household`: hogar abierto, registro de módulos y navegación.
export {
  can,
  loadHousehold,
  PREVIEW_HOUSEHOLD_ID,
  previewHousehold,
  requireModule,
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
