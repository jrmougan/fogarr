// API pública de `@/core/reminders` (docs/spec/01-nucleo.md, RF-NUC-80 a RF-NUC-87, RF-NUC-168
// y RF-NUC-169; 02-arquitectura-modular.md, apartado 6.4; docs/cambios/2026-12-20-recordatorios.md
// y 2026-12-20-turnos-y-rutinas.md).
//
// Un módulo usa el puerto: `upsert`, `syncFor`, `cancelFor`, `cancelByKey`, `listFor`, `complete`,
// `skip`, `snooze` y `reopen` (o `upsertFrom`, `syncFrom`, `cancelForFrom`, `cancelForAllFrom`, `cancelByKeyFrom`,
// `completeFrom`, `skipFrom` y `reopenFrom` en un trabajo o un suscriptor). Los turnos, con
// `@/core/rotations`.
export { listCalendarReminders, type CalendarReminderQuery } from "./calendar";
export { configureReminders, ReminderError, type RemindersConfig } from "./config";
// Caducidad de los documentos del archivador (RF-NUC-75): solo para `@/core/documents`.
export { cancelDocumentExpiry, upsertDocumentExpiry } from "./documents";
// Entidades de un módulo que son solo una serie de recordatorios, sin tabla (RF-MAN-61).
export { entityIdsOfType, lastDoneOfType, lockPendingOf, pendingOfType, type ReminderEntityType } from "./entities";
export {
  assertRemindable,
  cancelByKey,
  cancelByKeyFrom,
  cancelFor,
  cancelForAllFrom,
  cancelForFrom,
  forgetClosedFrom,
  listFor,
  reopen,
  reopenFrom,
  requireModuleAccess,
  syncFor,
  syncFrom,
  upsert,
  upsertFrom,
  type PortOptions,
  type ReminderInput,
} from "./port";
export {
  complete,
  completeFrom,
  completeReminder,
  createReminder,
  getReminder,
  leaveRotations,
  listReminders,
  removeReminder,
  skip,
  skipFrom,
  skipReminder,
  snooze,
  snoozeReminder,
  updateReminder,
  type ReminderTextOptions,
} from "./reminders.service";
export { REMINDERS_SCAN_JOB, remindersScanJob, scanReminders } from "./scan";
export { reminderPauses, type ReminderPause } from "./pauses";
export { searchReminders } from "./search";
export { discardMissedNotices, unassignMember, type ReminderRecord, type ReminderSource } from "./store";

// Solo para `@/core/rotations` (y `lockSeries`, para `@/core/documents`): las filas de los turnos y el orden de bloqueo de las series.
export { householdTimezone, lockSeries, reassignRotationReminders } from "./store";
export {
  assertRotationFields,
  deleteRotation,
  eligibilityOf,
  insertRotation,
  loadRotation,
  loadRotations,
  updateRotation,
  type RotationFields,
  type RotationRecord,
} from "./rotation-store";
