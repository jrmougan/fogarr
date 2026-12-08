// API pública de `@/core/households`.
export {
  buildHouseholdContext,
  enabledModulesOf,
  loadHouseholdContext,
  permissionSubjectOf,
  type BuildContextOptions,
  type HouseholdContextSource,
  type LoadedHouseholdContext,
} from "./context";
export { getHouseholdDetail, listHouseholdModules, type ModuleListingOptions } from "./households.service";
