// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Vehículos». Especificación: docs/spec/05-vehiculos.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import { defineJob } from "@/core/jobs";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: vehiclesDescriptor,
  tables: [
    "vehicles_vehicle",
    "vehicles_driver",
    "vehicles_odometer_reading",
    "vehicles_refuel",
    "vehicles_service_plan",
    "vehicles_service_record",
    "vehicles_service_record_plan",
    "vehicles_inspection",
    "vehicles_insurance_policy",
    "vehicles_issue",
    "vehicles_tax_payment",
    "vehicles_fine",
    "vehicles_other_cost",
  ],
  router: () => import("./api/router").then((m) => m.vehiclesRouter),
  resolvers: {
    vehicle: () => import("./server/resolvers").then((m) => m.resolveVehicles),
    odometer: () => import("./server/resolvers").then((m) => m.resolveOdometers),
    refuel: () => import("./server/resolvers").then((m) => m.resolveRefuels),
    servicePlan: () => import("./server/resolvers").then((m) => m.resolveServicePlans),
    serviceRecord: () => import("./server/resolvers").then((m) => m.resolveServiceRecords),
    inspection: () => import("./server/resolvers").then((m) => m.resolveInspections),
    insurancePolicy: () => import("./server/resolvers").then((m) => m.resolvePolicies),
    issue: () => import("./server/resolvers").then((m) => m.resolveIssues),
    taxPayment: () => import("./server/resolvers").then((m) => m.resolveTaxPayments),
    fine: () => import("./server/resolvers").then((m) => m.resolveFines),
    otherCost: () => import("./server/resolvers").then((m) => m.resolveOtherCosts),
  },
  consumes: [
    // Marcar el recordatorio desde el núcleo: deja una intervención mínima o pide los datos (apartado 9.2).
    { event: "core.reminder.completed", handler: () => import("./server/reminder-events").then((m) => m.onReminderCompleted) },
    // El importe se editó en Gastos: la copia del registro lo sigue (apartado 8.1).
    { event: "core.cost.updated", handler: () => import("@/core/costs").then((m) => m.followCostUpdated("vehicles")) },
    // Quien se va deja de ser conductor (RF-VEH-32 c).
    { event: "core.member.left", handler: () => import("./server/member-events").then((m) => m.onMemberLeft) },
  ],
  jobs: [
    // Pone al día vencimientos y recordatorios (apartado 9.3): idempotente, sin cambios no escribe nada.
    defineJob({ name: "vehicles.reminders.sync", cron: "30 4 * * *", handler: () => import("./server/sync.job").then((m) => m.syncReminders) }),
    // Pide una lectura de kilómetros si hace mucho que no hay ninguna (RF-VEH-07c).
    defineJob({ name: "vehicles.odometer.nudge", cron: "0 9 * * 1", handler: () => import("./server/nudge.job").then((m) => m.nudgeOdometer) }),
  ],
  providers: {
    calendar: () => import("./server/calendar").then((m) => m.vehiclesCalendar),
    contactUsage: () => import("./server/contact-usage").then((m) => m.vehiclesContactUsage),
    costCopies: () => import("./server/cost-copies").then((m) => m.vehiclesCostCopies),
    costTargets: () => import("./server/cost-targets").then((m) => m.vehiclesCostTargets),
    export: () => import("./server/export").then((m) => m.vehiclesExporter),
    mcp: () => import("./mcp/tools").then((m) => m.vehiclesTools),
  },
  // TODO(vehicles): `providers.search` cuando exista el servicio de búsqueda del núcleo.
};

export default manifest;
