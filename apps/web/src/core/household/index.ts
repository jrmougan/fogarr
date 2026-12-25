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
export { dashboardWidgets, personalDashboard, widgetTitleKey, type CoreWidget, type DashboardWidget, type WidgetLoader } from "./dashboard";
export { repeatQuickAction, useQuickActionRepeat } from "./quick-action-repeat";
export {
  currentNavItem,
  defineWebRegistry,
  MODULE_ROUTES,
  MODULE_SETTINGS_ROUTES,
  moduleNavigation,
  navigationLayout,
  QUICK_ACTION_ROUTES,
  SECONDARY_ROUTES,
  validateWebManifests,
  webWidgetIds,
  type HouseholdRoute,
  type ModuleNavItem,
  type MoreGroup,
  type NavigationLayout,
  type QuickActionTarget,
  type WebModuleManifest,
  type WebRegistry,
  type WidgetProps,
} from "./module";
