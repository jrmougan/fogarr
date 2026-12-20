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
export { insertOwnedHousehold, type ModuleLifecycleOf, type ModuleSetup, type NewOwnedHousehold } from "./create";
export {
  createHousehold,
  getHouseholdDetail,
  listHouseholdModules,
  listMyHouseholds,
  setHouseholdStatus,
  updateHousehold,
  type CreateHouseholdOptions,
  type ModuleListingOptions,
} from "./households.service";
export { isTimeZone } from "./household-row";
export {
  createManagedMember,
  listMembers,
  removeMember,
  updateMember,
  type MemberLimits,
  type RemoveMemberOptions,
} from "./members.service";
export { getModuleSettings, setModuleSettings } from "./module-settings";
export { setModuleEnabled, type SetModuleOptions } from "./modules.service";
