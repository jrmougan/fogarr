import { contract } from "@fogarr/api/contract";
import type { RouteMeta } from "@fogarr/core/contract";
import { describe, expect, it } from "vitest";
import { calendarTools, costTools, reminderTools, searchTools } from "@/core/mcp";
import { registry } from "@/modules/registry";

// Cada herramienta MCP exige el MISMO permiso que su ruta de la API: hay servicios de lectura que
// confían en la cadena de guardas, así que un permiso distinto aquí abriría un hueco sin ruido.

/** Herramienta → procedimiento equivalente del contrato. */
const EQUIVALENT: Record<string, string> = {
  core_list_reminders: "core.reminders.list",
  core_create_reminder: "core.reminders.create",
  core_complete_reminder: "core.reminders.complete",
  core_snooze_reminder: "core.reminders.snooze",
  core_skip_reminder: "core.reminders.skip",
  core_update_reminder: "core.reminders.update",
  core_list_calendar: "core.calendar.list",
  core_search: "core.search.query",
  core_list_cost_targets: "core.costs.targets",
  core_allocate_expense: "core.costs.allocate",
  core_deallocate_expense: "core.costs.deallocate",
  expenses_list_expenses: "expenses.expenses.list",
  expenses_get_expense: "expenses.expenses.get",
  expenses_create_expense: "expenses.expenses.create",
  expenses_update_expense: "expenses.expenses.update",
  expenses_delete_expense: "expenses.expenses.remove",
  expenses_get_balances: "expenses.balances.get",
  expenses_create_settlement: "expenses.settlements.create",
  // `cancel` exige en su servicio `expenses.settlement.create`.
  expenses_resolve_settlement: "expenses.settlements.confirm",
  expenses_list_settlements: "expenses.settlements.list",
  expenses_get_receipt_lines: "expenses.expenses.receiptLines",
  expenses_scan_receipt: "expenses.receipts.scan",
  expenses_list_budgets: "expenses.budgets.list",
  expenses_list_categories: "expenses.categories.list",
  expenses_list_tags: "expenses.tags.list",
  expenses_list_recurring: "expenses.recurring.list",
  // `resume` exige lo mismo.
  expenses_set_recurring_status: "expenses.recurring.pause",
  lists_list_lists: "lists.lists.list",
  lists_get_list: "lists.lists.get",
  lists_create_list: "lists.lists.create",
  lists_add_item: "lists.items.create",
  lists_add_items: "lists.items.create",
  lists_update_item: "lists.items.update",
  lists_check_item: "lists.items.check",
  lists_delete_item: "lists.items.delete",
  lists_clear_checked: "lists.lists.clearChecked",
  lists_list_templates: "lists.templates.list",
  lists_apply_template: "lists.lists.applyTemplate",
  maintenance_list_tasks: "maintenance.tasks.list",
  maintenance_create_task: "maintenance.tasks.create",
  maintenance_complete_task: "maintenance.tasks.complete",
  maintenance_skip_task: "maintenance.tasks.skip",
  maintenance_list_assets: "maintenance.assets.list",
  maintenance_get_asset: "maintenance.assets.get",
  maintenance_create_asset: "maintenance.assets.create",
  maintenance_record_intervention: "maintenance.interventions.create",
  maintenance_report_issue: "maintenance.issues.create",
  maintenance_list_issues: "maintenance.issues.list",
  maintenance_get_issue: "maintenance.issues.get",
  // `setStatus` exige lo mismo.
  maintenance_update_issue: "maintenance.issues.update",
  maintenance_resolve_issue: "maintenance.issues.resolve",
  maintenance_list_contracts: "maintenance.contracts.list",
  maintenance_list_chores: "maintenance.chores.list",
  maintenance_create_chore: "maintenance.chores.create",
  pets_list_pets: "pets.pets.list",
  pets_get_pet: "pets.pets.get",
  pets_list_upcoming_care: "pets.upcoming.list",
  pets_record_weight: "pets.weights.create",
  pets_record_vaccination: "pets.vaccinations.create",
  pets_record_deworming: "pets.dewormings.create",
  pets_record_vet_visit: "pets.visits.create",
  pets_log_dose: "pets.medicationDoses.create",
  pets_undo_dose: "pets.medicationDoses.remove",
  pets_log_care: "pets.careLogs.create",
  pets_record_supply_purchase: "pets.supplyPurchases.create",
  pets_get_cost_summary: "pets.pets.costs",
  vehicles_list_vehicles: "vehicles.vehicles.list",
  vehicles_get_vehicle: "vehicles.vehicles.get",
  vehicles_list_upcoming: "vehicles.overview.get",
  vehicles_add_refuel: "vehicles.refuels.create",
  vehicles_add_odometer_reading: "vehicles.odometerReadings.create",
  vehicles_add_service_record: "vehicles.serviceRecords.create",
  vehicles_add_inspection: "vehicles.inspections.create",
  vehicles_add_insurance_policy: "vehicles.insurancePolicies.create",
  vehicles_report_issue: "vehicles.issues.create",
  vehicles_pay_tax: "vehicles.taxPayments.pay",
  vehicles_list_fines: "vehicles.fines.list",
  vehicles_add_fine: "vehicles.fines.create",
  vehicles_pay_fine: "vehicles.fines.pay",
  vehicles_add_other_cost: "vehicles.otherCosts.create",
  vehicles_get_costs_summary: "vehicles.costs.get",
};

/** Lo mismo con los *prompts* y los recursos: la lectura principal de la que salen. */
const EQUIVALENT_PROMPTS: Record<string, string> = {
  expenses_monthly_report: "expenses.budgets.list",
  expenses_settle_up_guide: "expenses.balances.get",
  lists_shopping_trip: "lists.lists.get",
};
const EQUIVALENT_RESOURCES: Record<string, string> = { expenses_budget_summary: "expenses.budgets.list" };

function permissionOf(path: string): string | undefined {
  let node: unknown = contract;
  for (const key of path.split(".")) node = (node as Record<string, unknown> | undefined)?.[key];
  const meta = (node as { "~orpc"?: { meta: RouteMeta } } | undefined)?.["~orpc"]?.meta;
  if (!meta) throw new Error(`No existe el procedimiento ${path}`);
  return meta.permission;
}

describe("permisos de las herramientas MCP", () => {
  it("RF-NUC-144 (permisos): cada herramienta de módulo y las de recordatorios, agenda e imputar gastos declaran el permiso de su ruta equivalente", async () => {
    const tools = [...reminderTools, ...calendarTools, ...costTools, ...searchTools, ...(await Promise.all(registry.manifests.map(async (manifest) => (await manifest.providers?.mcp?.()) ?? []))).flat()];
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(EQUIVALENT).sort());
    for (const tool of tools) expect(tool.permission, tool.name).toBe(permissionOf(EQUIVALENT[tool.name] as string));
  });

  it("RF-NUC-146 (permisos): cada prompt y cada recurso de módulo declaran el permiso de su ruta equivalente", async () => {
    const providers = registry.manifests.map((manifest) => manifest.providers);
    const prompts = (await Promise.all(providers.map(async (provider) => (await provider?.mcpPrompts?.()) ?? []))).flat();
    const resources = (await Promise.all(providers.map(async (provider) => (await provider?.mcpResources?.()) ?? []))).flat();
    expect(prompts.map(({ name }) => name).sort()).toEqual(Object.keys(EQUIVALENT_PROMPTS).sort());
    expect(resources.map(({ name }) => name).sort()).toEqual(Object.keys(EQUIVALENT_RESOURCES).sort());
    for (const { name, permission } of prompts) expect(permission, name).toBe(permissionOf(EQUIVALENT_PROMPTS[name] as string));
    for (const { name, permission } of resources) expect(permission, name).toBe(permissionOf(EQUIVALENT_RESOURCES[name] as string));
  });
});
