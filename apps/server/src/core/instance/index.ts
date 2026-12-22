// API pública de `@/core/instance`: ajustes de la instancia y quién la administra.
export { readInstancePolicies, readInstanceSetting, writeInstancePolicies, writeInstanceSetting, type InstancePolicies } from "./settings";
export { isActiveInstanceAdmin, lockInstanceAdmins, requireInstanceAdmin } from "./admins";
export { recordAdminEvent, type AdminEventKind } from "./security-event";
