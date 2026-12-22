// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Mantenimiento». Especificación: docs/spec/06-mantenimiento.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import { defineJob } from "@/core/jobs";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: maintenanceDescriptor,
  tables: [
    "maintenance_property",
    "maintenance_room",
    "maintenance_asset",
    "maintenance_warranty",
    "maintenance_task",
    "maintenance_task_assignee",
    "maintenance_task_template",
    "maintenance_intervention",
    "maintenance_issue",
    "maintenance_issue_comment",
    "maintenance_contract",
    "maintenance_contract_bill",
  ],
  router: () => import("./api/router").then((m) => m.maintenanceRouter),
  resolvers: {
    property: () => import("./server/resolvers").then((m) => m.resolveProperties),
    asset: () => import("./server/resolvers").then((m) => m.resolveAssets),
    warranty: () => import("./server/resolvers").then((m) => m.resolveWarranties),
    task: () => import("./server/task-resolver").then((m) => m.resolveTasks),
    chore: () => import("./server/chore-resolver").then((m) => m.resolveChores),
    intervention: () => import("./server/intervention-resolver").then((m) => m.resolveInterventions),
    issue: () => import("./server/issue-records").then((m) => m.resolveIssues),
    contract: () => import("./server/contract-records").then((m) => m.resolveContracts),
    contractBill: () => import("./server/contract-records").then((m) => m.resolveBills),
  },
  consumes: [
    // Marcar u omitir el recordatorio desde el núcleo («Próximamente», la pantalla de
    // recordatorios) hace lo mismo que hacerlo aquí (apartado 8.3).
    { event: "core.reminder.completed", handler: () => import("./server/reminder-events").then((m) => m.onReminderCompleted) },
    { event: "core.reminder.skipped", handler: () => import("./server/reminder-events").then((m) => m.onReminderSkipped) },
    // El importe se editó en Gastos: la copia de trabajo de la intervención o del recibo lo sigue (apartado 8.5).
    { event: "core.cost.updated", handler: () => import("@/core/costs").then((m) => m.followCostUpdated("maintenance")) },
    // Quien se va deja de estar asignado a sus tareas y a sus incidencias (RF-MAN-31).
    { event: "core.member.left", handler: () => import("./server/member-events").then((m) => m.onMemberLeft) },
  ],
  jobs: [
    // Rehace los recordatorios que falten o sobren (apartado 9.3): red de seguridad, idempotente.
    defineJob({
      name: "maintenance.reminders.reconcile",
      cron: "35 3 * * *",
      handler: () => import("./server/reconcile.job").then((m) => m.reconcileReminders),
    }),
  ],
  providers: {
    calendar: () => import("./server/calendar").then((m) => m.maintenanceCalendar),
    costCopies: () => import("./server/cost-copies").then((m) => m.maintenanceCostCopies),
    costTargets: () => import("./server/cost-targets").then((m) => m.maintenanceCostTargets),
    contactUsage: () => import("./server/contact-usage").then((m) => m.maintenanceContactUsage),
    export: () => import("./server/export").then((m) => m.maintenanceExporter),
    mcp: () => import("./mcp/tools").then((m) => m.maintenanceTools),
  },
  // La vivienda por defecto (RF-MAN-01), al activar el módulo o crear el hogar con él activo.
  lifecycle: { onEnable: () => import("./server/default-property").then((m) => m.createDefaultProperty) },
  seed: () => import("./seed").then((m) => m.seedMaintenance),
  // TODO(maintenance): `providers.search` cuando exista el servicio de búsqueda del núcleo (RF-MAN-51).
};

export default manifest;
