import { exportTable, tableExporter } from "@/core/export";
import type { HouseholdExporter } from "@/core/kernel";
import { entityIdsOfType } from "@/core/reminders";
import { CHORE_TYPE } from "./chores.service";

// Exportación de Mantenimiento (RF-MAN-53, RF-NUC-134): `maintenance.json`. Los contactos, los
// adjuntos, los recordatorios, los turnos y los costes los pone el núcleo en `core.json`.

const tables = tableExporter({
  formatVersion: 1,
  tables: [
    exportTable({
      table: "maintenance_property",
      as: "properties",
      entity: "property",
      columns: [
        "id", "name", "kind", "tenure", "isDefault", "addressLine", "postalCode", "city", "country", "surfaceM2", "builtYear", "cadastralRef",
        "notes", "sortOrder", "archivedAt", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({ table: "maintenance_room", as: "rooms", columns: ["id", "propertyId", "name", "kindKey", "floor", "sortOrder", "createdAt", "updatedAt"] }),
    exportTable({
      table: "maintenance_asset",
      as: "assets",
      entity: "asset",
      columns: [
        "id", "propertyId", "roomId", "kind", "categoryKey", "name", "brand", "model", "serialNumber", "purchaseDate", "purchasePriceCents", "purchasedFrom",
        "contactId", "installedOn", "expectedLifeYears", "manualUrl", "specs", "status", "retiredOn", "retiredReason", "replacesAssetId", "notes",
        "createdByMemberId", "createdAt", "updatedAt",
      ],
      omit: { searchText: "columna derivada para buscar" },
    }),
    exportTable({
      table: "maintenance_warranty",
      as: "warranties",
      entity: "warranty",
      columns: ["id", "assetId", "kind", "startDate", "endDate", "contactId", "reference", "coverage", "createdAt", "updatedAt"],
    }),
    exportTable({
      table: "maintenance_task",
      as: "tasks",
      entity: "task",
      columns: [
        "id", "propertyId", "assetId", "roomId", "templateKey", "title", "description", "checklist", "supplies", "recurrenceUnit", "recurrenceEvery",
        "recurrenceAnchor", "nextDueDate", "anchorDate", "seriesDate", "lastCompletedOn", "occurrenceSeq", "leadTimes", "assigneeMode", "priority",
        "estimatedMinutes", "requiresProfessional", "contactId", "status", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({ table: "maintenance_task_assignee", as: "taskAssignees", columns: ["id", "taskId", "memberId", "createdAt", "updatedAt"] }),
    exportTable({
      table: "maintenance_task_template",
      as: "taskTemplates",
      columns: [
        "id", "key", "title", "description", "checklist", "assetCategoryKeys", "supplies", "recurrenceUnit", "recurrenceEvery", "recurrenceAnchor",
        "suggestedMonth", "estimatedMinutes", "requiresProfessional", "icon", "sortOrder", "createdByMemberId", "createdAt", "updatedAt",
      ],
      omit: { isSystem: "solo salen las del hogar" },
      // Las de sistema vienen con cada instalación y ninguna fila las señala por su id.
      where: (eb) => eb("isSystem", "=", false),
    }),
    exportTable({
      table: "maintenance_intervention",
      as: "interventions",
      entity: "intervention",
      columns: [
        "id", "propertyId", "assetId", "taskId", "issueId", "taskOccurrenceSeq", "kind", "title", "performedOn", "performedByMemberId", "contactId", "notes",
        "checklistDone", "durationMinutes", "costCents", "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({
      table: "maintenance_issue",
      as: "issues",
      entity: "issue",
      columns: [
        "id", "propertyId", "assetId", "roomId", "title", "description", "severity", "status", "waitingFor", "reportedByMemberId", "assignedToMemberId",
        "contactId", "appointmentAt", "isUnderWarranty", "estimatedCostCents", "resolvedOn", "resolution", "createdAt", "updatedAt",
      ],
    }),
    exportTable({ table: "maintenance_issue_comment", as: "issueComments", columns: ["id", "issueId", "authorMemberId", "body", "createdAt", "updatedAt"] }),
    exportTable({
      table: "maintenance_contract",
      as: "contracts",
      entity: "contract",
      columns: [
        "id", "propertyId", "kind", "name", "contactId", "contractNumber", "holderMemberId", "holderName", "startDate", "renewalDate", "autoRenews",
        "termMonths", "noticeDays", "commitmentEndDate", "billingPeriod", "amountCents", "coveredAssetId", "details", "status", "endedOn", "notes",
        "createdByMemberId", "createdAt", "updatedAt",
      ],
    }),
    exportTable({
      table: "maintenance_contract_bill",
      as: "contractBills",
      entity: "contractBill",
      columns: [
        "id", "contractId", "periodStart", "periodEnd", "issuedOn", "amountCents", "consumptionMilli", "consumptionUnit", "notes", "createdByMemberId",
        "createdAt", "updatedAt",
      ],
    }),
  ],
});

/**
 * Las «Tareas del hogar» no tienen tabla (RF-MAN-65): son los recordatorios con
 * `kind = "maintenance.chore"` de `core.json`. Se declaran aquí, también las ya quitadas, para que
 * el núcleo exporte sus ocurrencias y sus turnos.
 */
export const maintenanceExporter: HouseholdExporter = {
  ...tables,
  async export(scope, sink) {
    await tables.export(scope, sink);
    const chores = await entityIdsOfType(scope.db, CHORE_TYPE);
    if (chores.length > 0) sink.entities(CHORE_TYPE.entityType, chores);
  },
};
