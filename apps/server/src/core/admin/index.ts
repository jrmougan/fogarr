// API pública de `@/core/admin`: administración de la instancia (`/admin`; docs/spec/01-nucleo.md,
// RF-NUC-05, 18, 67, 68 y 133). Nada de aquí lee el contenido de un hogar.
export { configureAdmin, type AdminCall, type AdminConfig, type ConfirmableCall } from "./config";
export { confirmAdmin } from "./confirmation.service";
export { assertAnotherAdmin, createAdminUser, createAdminResetLink, getAdminUser, hasAnotherAdmin, listAdminUsers, setEmailByAddress, updateAdminUser } from "./users.service";
export { listAdminDevices, revokeAdminDevice } from "./devices.service";
export { listAdminHouseholds, updateAdminHousehold } from "./households.service";
export { sendTestChat } from "./chat.service";
export { sendTestMail } from "./mail.service";
export { getInstanceSettings, setInstanceSettings } from "./settings.service";
export { listAdminBackups, manualBackupJob, requestBackup } from "./backups.service";
export { getInstanceStatus, workerHeartbeatJob } from "./status.service";
