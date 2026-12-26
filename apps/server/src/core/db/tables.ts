// Clasificación de TODAS las tablas según cómo las trata el cliente acotado (`tenantDb`).
// El compilador la contrasta con los tipos generados de la base de datos (`schema.ts`): si una
// migración añade una tabla, o cambia la nulabilidad de `householdId`, este fichero deja de
// compilar hasta que se actualice. `tenant.test.ts` la contrasta además con las migraciones y
// `pnpm db:types:check` garantiza que `schema.ts` es el de la base de datos migrada.
import type { DB } from "./schema";

/**
 * - `tenant`: tiene `householdId NOT NULL`. Lecturas y escrituras acotadas al hogar.
 * - `catalog`: `householdId` anulable (filas de sistema con NULL). Las lecturas ven las de
 *   sistema y las del hogar; las escrituras solo tocan las del hogar. Única excepción a
 *   `householdId NOT NULL` (regla 3 de AGENTS.md).
 * - `household`: `core_household`. Solo lectura, y solo la fila del propio hogar.
 * - `global`: sin hogar (usuarios, sesiones, ajustes de instancia…). El cliente acotado las
 *   rechaza; solo las toca el núcleo con el cliente sin acotar.
 */
export type TableScope = "tenant" | "catalog" | "household" | "global";

type ExpectedScope<T extends keyof DB> = T extends "core_household"
  ? "household"
  : "householdId" extends keyof DB[T]
    ? DB[T] extends { householdId: string }
      ? "tenant"
      : "catalog"
    : "global";

export const TABLE_SCOPES = {
  // Núcleo: sin hogar
  core_user: "global",
  core_session: "global",
  core_account: "global",
  core_two_factor: "global",
  core_verification: "global",
  core_device: "global",
  core_device_pairing: "global",
  core_device_refresh_history: "global",
  core_api_key: "global",
  core_security_event: "global",
  core_account_email: "global",
  core_push_ticket: "global",
  core_household_removal: "global",
  core_rate_limit: "global",
  core_instance_setting: "global",
  core_schema_migration: "global",
  // Núcleo: el hogar
  core_household: "household",
  // Núcleo: datos de hogar
  core_member: "tenant",
  core_household_invite: "tenant",
  core_household_module: "tenant",
  core_household_export: "tenant",
  core_list_proposal: "tenant",
  core_member_module_access: "tenant",
  core_attachment: "tenant",
  core_attachment_link: "tenant",
  core_reminder: "tenant",
  core_reminder_assignee: "tenant",
  core_rotation: "tenant",
  core_rotation_member: "tenant",
  core_notification: "tenant",
  core_notification_preference: "tenant",
  core_activity: "tenant",
  core_event_outbox: "tenant",
  core_cost: "tenant",
  core_contact: "tenant",
  core_document: "tenant",
  core_sync_change: "tenant",
  core_idempotency_key: "tenant",
  // Módulos
  expenses_category: "catalog",
  expenses_expense: "tenant",
  expenses_split: "tenant",
  expenses_tag: "tenant",
  expenses_expense_tag: "tenant",
  expenses_member_profile: "tenant",
  expenses_ledger_account: "tenant",
  expenses_ledger_transaction: "tenant",
  expenses_ledger_entry: "tenant",
  expenses_settlement: "tenant",
  expenses_receipt_line_item: "tenant",
  expenses_receipt_line_assignee: "tenant",
  expenses_receipt_scan: "tenant",
  expenses_receipt_scan_request: "tenant",
  expenses_budget: "tenant",
  expenses_budget_alert: "tenant",
  expenses_recurring_series: "tenant",
  expenses_recurring_split: "tenant",
  expenses_import_tombstone: "tenant",
  expenses_member_guardian: "tenant",
  expenses_split_charge: "tenant",
  expenses_guardian_transfer: "tenant",
  expenses_shared_expense: "tenant",
  lists_list: "tenant",
  lists_item: "tenant",
  lists_section: "tenant",
  lists_aisle: "tenant",
  lists_item_history: "tenant",
  lists_template: "tenant",
  lists_template_item: "tenant",
  lists_recurrence: "tenant",
  pets_pet: "tenant",
  pets_weight_entry: "tenant",
  pets_care_plan: "tenant",
  pets_vaccination: "tenant",
  pets_deworming: "tenant",
  pets_medication: "tenant",
  pets_medication_dose: "tenant",
  pets_vet_visit: "tenant",
  pets_care_task: "tenant",
  pets_care_task_assignee: "tenant",
  pets_care_log: "tenant",
  pets_insurance_policy: "tenant",
  pets_insurance_policy_pet: "tenant",
  pets_diet: "tenant",
  pets_supply: "tenant",
  pets_supply_purchase: "tenant",
  pets_service_record: "tenant",
  vehicles_vehicle: "tenant",
  vehicles_driver: "tenant",
  vehicles_odometer_reading: "tenant",
  vehicles_refuel: "tenant",
  vehicles_service_plan: "tenant",
  vehicles_service_record: "tenant",
  vehicles_service_record_plan: "tenant",
  vehicles_inspection: "tenant",
  vehicles_insurance_policy: "tenant",
  vehicles_issue: "tenant",
  vehicles_tax_payment: "tenant",
  vehicles_fine: "tenant",
  vehicles_other_cost: "tenant",
  maintenance_property: "tenant",
  maintenance_room: "tenant",
  maintenance_asset: "tenant",
  maintenance_warranty: "tenant",
  maintenance_task: "tenant",
  maintenance_task_assignee: "tenant",
  maintenance_task_template: "catalog",
  maintenance_intervention: "tenant",
  maintenance_issue: "tenant",
  maintenance_issue_comment: "tenant",
  maintenance_contract: "tenant",
  maintenance_contract_bill: "tenant",
} as const satisfies { [T in keyof DB]: ExpectedScope<T> };

export type TableName = keyof DB;

type TablesWithScope<S extends TableScope> = {
  [T in TableName]: (typeof TABLE_SCOPES)[T] extends S ? T : never;
}[TableName];

/** Tablas con `householdId NOT NULL`. */
export type TenantTable = TablesWithScope<"tenant">;
/** Catálogos: `householdId` anulable. */
export type CatalogTable = TablesWithScope<"catalog">;
/** Tablas en las que el cliente acotado puede escribir. */
export type WritableTable = TenantTable | CatalogTable;
/** Tablas que el cliente acotado puede leer. */
export type ReadableTable = WritableTable | "core_household";

/**
 * Tablas de SOLO INSERCIÓN: el cliente acotado rechaza `update` y `delete` sobre ellas
 * (docs/spec/01-nucleo.md, RF-NUC-110: el registro de actividad nunca se edita ni se borra;
 * RF-NUC-161: los cambios de sincronización solo los purga el núcleo).
 */
export const APPEND_ONLY_TABLES: readonly TenantTable[] = ["core_activity", "core_sync_change"];

const SCOPES: Readonly<Record<string, TableScope | undefined>> = TABLE_SCOPES;

/** Clasificación de una tabla, o `undefined` si no es una tabla conocida. */
export function tableScope(name: string): TableScope | undefined {
  return Object.hasOwn(SCOPES, name) ? SCOPES[name] : undefined;
}

export const ALL_TABLES: readonly TableName[] = Object.keys(TABLE_SCOPES) as TableName[];

export function tablesWithScope(scope: TableScope): TableName[] {
  return ALL_TABLES.filter((name) => TABLE_SCOPES[name] === scope);
}
