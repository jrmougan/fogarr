/**
 * Modelos Prisma con columna `householdId`: los que `tenantDb()` acota al hogar.
 * `core/db/tenant.test.ts` recorre el esquema y falla si esta lista se queda atrás.
 */
export const TENANT_MODELS: ReadonlySet<string> = new Set([
  // Núcleo
  "Member",
  "HouseholdInvite",
  "HouseholdModule",
  "MemberModuleAccess",
  "Attachment",
  "AttachmentLink",
  "Reminder",
  "ReminderAssignee",
  "Notification",
  "NotificationPreference",
  "CalendarFeed",
  "Activity",
  "Cost",
  "SyncChange",
  "IdempotencyKey",
  // Módulos
  "Expense",
  "ExpenseSplit",
  "List",
  "ListItem",
  "Pet",
  "Vehicle",
  "MaintenanceProperty",
]);

/**
 * Catálogos globales: única excepción a `householdId NOT NULL`. Llevan `householdId`
 * anulable e `isSystem`; las lecturas ven las filas de sistema y las del hogar, y las
 * escrituras solo tocan las del hogar.
 */
export const CATALOG_MODELS: ReadonlySet<string> = new Set(["ExpenseCategory"]);
