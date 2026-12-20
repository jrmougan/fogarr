// API pública de `@/core/reminders` (docs/spec/01-nucleo.md, RF-NUC-80 a RF-NUC-87;
// 02-arquitectura-modular.md, apartado 6.4; docs/cambios/2026-12-20-recordatorios.md).
//
// Un módulo usa el puerto: `upsert`, `syncFor`, `cancelFor`, `listFor`, `complete`, `skip` y
// `snooze` (o `upsertFrom`, `syncFrom` y `cancelForFrom` en un trabajo o un suscriptor).
export { listCalendarReminders, type CalendarReminderQuery } from "./calendar";
export { configureReminders, ReminderError, type RemindersConfig } from "./config";
// Caducidad de los documentos del archivador (RF-NUC-75): solo para `@/core/documents`.
export { cancelDocumentExpiry, upsertDocumentExpiry } from "./documents";
export { cancelFor, cancelForFrom, listFor, syncFor, syncFrom, upsert, upsertFrom, type PortOptions, type ReminderInput } from "./port";
export {
  complete,
  completeReminder,
  createReminder,
  getReminder,
  listReminders,
  removeReminder,
  skip,
  skipReminder,
  snooze,
  snoozeReminder,
  updateReminder,
  type ReminderTextOptions,
} from "./reminders.service";
export { REMINDERS_SCAN_JOB, remindersScanJob, scanReminders } from "./scan";
export { discardMissedNotices, unassignMember, type ReminderRecord, type ReminderSource } from "./store";
