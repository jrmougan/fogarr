// API pública de `@/core/household`: hogar abierto, registro de módulos y navegación.
export {
  can,
  LAST_HOUSEHOLD_STORAGE_KEY,
  lastHouseholdId,
  loadHousehold,
  requireModule,
  requirePermission,
  toHouseholdView,
  visibleNavigation,
  type HouseholdView,
  type RouterContext,
} from "./household";
export { dashboardWidgets, widgetTitleKey, type CoreWidget, type DashboardWidget, type WidgetLoader } from "./dashboard";
export {
  BOTTOM_BAR_MODULES,
  defineWebRegistry,
  MODULE_ROUTES,
  moduleNavigation,
  navigationLayout,
  SECONDARY_ROUTES,
  validateWebManifests,
  webWidgetIds,
  type HouseholdRoute,
  type ModuleNavItem,
  type NavigationLayout,
  type WebModuleManifest,
  type WebRegistry,
  type WidgetProps,
} from "./module";
