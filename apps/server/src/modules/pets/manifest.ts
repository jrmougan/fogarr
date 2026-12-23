// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Mascotas». Especificación: docs/spec/04-mascotas.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import { defineJob } from "@/core/jobs";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: petsDescriptor,
  tables: [
    "pets_pet",
    "pets_weight_entry",
    "pets_care_plan",
    "pets_vaccination",
    "pets_deworming",
    "pets_medication",
    "pets_medication_dose",
    "pets_vet_visit",
    "pets_care_task",
    "pets_care_task_assignee",
    "pets_care_log",
    "pets_insurance_policy",
    "pets_insurance_policy_pet",
    "pets_diet",
    "pets_supply",
    "pets_supply_purchase",
    "pets_service_record",
  ],
  router: () => import("./api/router").then((m) => m.petsRouter),
  resolvers: {
    pet: () => import("./server/resolvers").then((m) => m.resolvePets),
    vetVisit: () => import("./server/resolvers").then((m) => m.resolveVisits),
    medication: () => import("./server/resolvers").then((m) => m.resolveMedications),
    carePlan: () => import("./server/resolvers").then((m) => m.resolveCarePlans),
    vaccination: () => import("./server/resolvers").then((m) => m.resolveVaccinations),
    deworming: () => import("./server/resolvers").then((m) => m.resolveDewormings),
    careTask: () => import("./server/resolvers").then((m) => m.resolveCareTasks),
    insurancePolicy: () => import("./server/resolvers").then((m) => m.resolvePolicies),
    supply: () => import("./server/resolvers").then((m) => m.resolveSupplies),
    supplyPurchase: () => import("./server/resolvers").then((m) => m.resolvePurchases),
    serviceRecord: () => import("./server/resolvers").then((m) => m.resolveServices),
  },
  consumes: [
    // Marcar u omitir desde el núcleo una toma o una rutina deja aquí su registro (apartado 9.2).
    { event: "core.reminder.completed", handler: () => import("./server/reminder-events").then((m) => m.onReminderCompleted) },
    { event: "core.reminder.skipped", handler: () => import("./server/reminder-events").then((m) => m.onReminderSkipped) },
    // Una toma sin confirmar de una pauta de una en una crea la siguiente (RF-MAS-46 g).
    { event: "core.reminder.unconfirmed", handler: () => import("./server/reminder-events").then((m) => m.onReminderUnconfirmed) },
    // Quien se va deja de ser responsable (RF-MAS-105).
    { event: "core.member.left", handler: () => import("./server/member-events").then((m) => m.onMemberLeft) },
  ],
  jobs: [
    // Cierra los tratamientos terminados y repasa todos los recordatorios (apartado 9.3).
    defineJob({ name: "pets.medication.sweep", cron: "30 3 * * *", handler: () => import("./server/sweep.job").then((m) => m.sweepMedications) }),
    // Recalcula cuándo se acaba cada suministro, repone sus avisos y propone la compra al llegar su día (RF-MAS-93).
    defineJob({ name: "pets.supply.forecast", cron: "0 4 * * *", handler: () => import("./server/supply-forecast.job").then((m) => m.forecastSupplies) }),
  ],
  providers: {
    calendar: () => import("./server/calendar").then((m) => m.petsCalendar),
    contactUsage: () => import("./server/contact-usage").then((m) => m.petsContactUsage),
    costTargets: () => import("./server/cost-targets").then((m) => m.petsCostTargets),
    export: () => import("./server/export").then((m) => m.petsExporter),
    mcp: () => import("./mcp/tools").then((m) => m.petsTools),
  },
  // TODO(pets): `providers.search` cuando exista el servicio de búsqueda del núcleo (RF-MAS-123).
};

export default manifest;
