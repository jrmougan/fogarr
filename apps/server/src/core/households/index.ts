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
export { configureCrossHousehold, inBothHouseholds, loadOwnHousehold } from "./cross-household";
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
export { setHouseholdType, transferOwnership } from "./lifecycle.service";
export {
  applyDeparture,
  createManagedMember,
  listMembers,
  removeMember,
  updateMember,
  type Departure,
  type MemberLimits,
  type RemoveMemberOptions,
} from "./members.service";
export { getMemberPreferences, setMemberPreferences } from "./preferences.service";
export { getModuleSettings, setModuleSettings } from "./module-settings";
export { setModuleEnabled, type SetModuleOptions } from "./modules.service";
