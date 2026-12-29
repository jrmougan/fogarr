// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Mascotas»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/04-mascotas.md.
import type { EntityDef, ModuleDescriptor } from "@fogarr/core/kernel";
import { PETS_DEFAULT_SETTINGS, petsSettingsSchema } from "./domain/settings";
import {
  careLogEventSchema,
  carePlanEventSchema,
  careTaskEventSchema,
  dewormingEventSchema,
  insurancePolicyEventSchema,
  medicationDoseEventSchema,
  medicationEventSchema,
  petDeletedEventSchema,
  petEventSchema,
  petStatusEventSchema,
  supplyPurchaseEventSchema,
  vaccinationEventSchema,
  visitEventSchema,
  weightEventSchema,
} from "./domain/types";

/** Un registro de una mascota: datos de salud, salvo que se diga otra cosa. */
const child = (type: string, icon: string, options: Partial<EntityDef>): EntityDef => ({
  type,
  labelKey: `pets.entity.${type}`,
  icon,
  attachable: false,
  remindable: false,
  costable: false,
  readPermission: "pets.health.read",
  privateReminderTitles: true,
  href: (id) => `/pets/go/${type}/${id}`,
  ...options,
});

export const petsDescriptor: ModuleDescriptor = {
  id: "pets",
  nameKey: "pets.module.name",
  descriptionKey: "pets.module.description",
  icon: "PawPrint",
  version: 1,
  defaultEnabled: { HOME: true },
  // En un hogar personal o en un grupo se puede activar, pero nace desactivado (RF-NUC-60).
  allowedHouseholdTypes: ["HOME", "PERSONAL", "GROUP"],
  routes: { basePath: "/pets", apiBasePath: "/pets" },
  navigation: [
    { id: "pets.home", labelKey: "pets.nav.home", icon: "PawPrint", href: "/pets", placement: "primary", order: 30, permission: "pets.pet.read" },
    { id: "pets.care", labelKey: "pets.nav.care", icon: "Footprints", href: "/pets/care", placement: "secondary", order: 31, permission: "pets.care.read" },
    { id: "pets.supplies", labelKey: "pets.nav.supplies", icon: "ShoppingCart", href: "/pets/supplies", placement: "secondary", order: 32, permission: "pets.supply.read" },
    { id: "pets.insurance", labelKey: "pets.nav.insurance", icon: "ShieldCheck", href: "/pets/insurance", placement: "secondary", order: 33, permission: "pets.insurance.read" },
    { id: "pets.settings", labelKey: "pets.nav.settings", icon: "Settings", href: "/pets/settings", placement: "secondary", order: 34, permission: "pets.settings.manage", clients: ["web"] },
  ],
  // Contactos y documentos son del núcleo (`core.contact.*`, `core.document.*`).
  permissions: [
    { key: "pets.pet.read", labelKey: "pets.perm.petRead", minRole: "LIMITED" },
    { key: "pets.pet.create", labelKey: "pets.perm.petCreate", minRole: "MEMBER" },
    { key: "pets.pet.update", labelKey: "pets.perm.petUpdate", minRole: "MEMBER" },
    { key: "pets.pet.delete", labelKey: "pets.perm.petDelete", minRole: "ADMIN" },
    { key: "pets.weight.create", labelKey: "pets.perm.weightCreate", minRole: "LIMITED" },
    { key: "pets.health.read", labelKey: "pets.perm.healthRead", minRole: "LIMITED" },
    { key: "pets.health.create", labelKey: "pets.perm.healthCreate", minRole: "MEMBER" },
    { key: "pets.health.update", labelKey: "pets.perm.healthUpdate", minRole: "MEMBER" },
    { key: "pets.health.delete", labelKey: "pets.perm.healthDelete", minRole: "MEMBER", ownOnly: true },
    { key: "pets.medication.logDose", labelKey: "pets.perm.medicationLogDose", minRole: "LIMITED" },
    { key: "pets.care.read", labelKey: "pets.perm.careRead", minRole: "LIMITED" },
    { key: "pets.care.log", labelKey: "pets.perm.careLog", minRole: "LIMITED" },
    { key: "pets.care.manage", labelKey: "pets.perm.careManage", minRole: "MEMBER" },
    { key: "pets.insurance.read", labelKey: "pets.perm.insuranceRead", minRole: "MEMBER" },
    { key: "pets.insurance.manage", labelKey: "pets.perm.insuranceManage", minRole: "MEMBER" },
    { key: "pets.supply.read", labelKey: "pets.perm.supplyRead", minRole: "LIMITED" },
    { key: "pets.supply.manage", labelKey: "pets.perm.supplyManage", minRole: "MEMBER" },
    { key: "pets.supply.recordPurchase", labelKey: "pets.perm.supplyRecordPurchase", minRole: "MEMBER" },
    { key: "pets.cost.read", labelKey: "pets.perm.costRead", minRole: "MEMBER" },
    { key: "pets.settings.manage", labelKey: "pets.perm.settingsManage", minRole: "ADMIN" },
  ],
  // Apartado 5.4. Los registros no tienen ruta propia sin conocer su mascota: `/pets/go/…` la busca.
  // `readPermission`: sin él no salen en recordatorios, agenda, avisos, actividad ni archivador.
  entities: [
    { type: "pet", labelKey: "pets.entity.pet", icon: "PawPrint", attachable: true, remindable: false, costable: false, costAllocationPermission: "pets.supply.manage", readPermission: "pets.pet.read", href: (id) => `/pets/${id}` },
    // Al gasto pasa SOLO la factura; nunca un informe ni una analítica.
    child("vetVisit", "Stethoscope", { attachable: true, remindable: true, unskippableReminders: ["pets.vetVisit"], costable: true, costReceiptRoles: ["invoice"], href: (id) => `/pets/visits/${id}` }),
    child("medication", "Pill", { remindable: true, href: (id) => `/pets/medications/${id}` }),
    // «Hecho» abre el registro que la cumple (vacuna, desparasitación o visita): sin él, seguiría vencida en la ficha.
    child("carePlan", "CalendarClock", { remindable: true, unskippableReminders: ["pets.carePlan"], reminderForms: [{ kind: "pets.carePlan", permission: "pets.health.create", href: (id) => `/pets/care-plans/${id}/record` }] }),
    child("vaccination", "Syringe", { attachable: true }),
    child("deworming", "Bug", {}),
    child("careTask", "Footprints", { remindable: true, readPermission: "pets.care.read" }),
    child("insurancePolicy", "ShieldCheck", { attachable: true, remindable: true, readPermission: "pets.insurance.read", href: (id) => `/pets/insurance/${id}` }),
    child("supply", "ShoppingCart", { remindable: true, readPermission: "pets.supply.read", privateReminderTitles: false, searchableReminders: false, href: (id) => `/pets/supplies/${id}` }),
    // Su ticket dice lo que costó: quien no ve costes no abre sus ficheros.
    child("supplyPurchase", "Receipt", { attachable: true, costable: true, costReceiptRoles: ["receipt", "invoice"], readPermission: "pets.cost.read", href: (id) => `/pets/supply-purchases/${id}` }),
    child("serviceRecord", "Receipt", { attachable: true, costable: true, costReceiptRoles: ["receipt", "invoice"], readPermission: "pets.cost.read", href: (id) => `/pets/service-records/${id}` }),
  ],
  // Apartado 4.11. La póliza lleva su permiso: un `LIMITED` no la ve.
  documentKinds: [
    ...["passport", "healthBooklet", "microchipCertificate", "registration", "pedigree", "adoptionContract", "license", "labResult", "prescription"].map((kind) => ({ key: `pets.${kind}`, labelKey: `pets.document.${kind}` })),
    { key: "pets.insurancePolicy", labelKey: "pets.document.insurancePolicy", permission: "pets.insurance.read" },
  ],
  // Apartado 9.1. Sin nombres de personas, diagnósticos, productos ni importes.
  events: [
    { name: "pets.pet.created", schema: petEventSchema, audit: true },
    { name: "pets.pet.updated", schema: petEventSchema, audit: true },
    { name: "pets.pet.statusChanged", schema: petStatusEventSchema, audit: true },
    { name: "pets.pet.deleted", schema: petDeletedEventSchema, audit: true },
    { name: "pets.weight.recorded", schema: weightEventSchema, audit: false },
    { name: "pets.carePlan.created", schema: carePlanEventSchema, audit: true },
    { name: "pets.carePlan.updated", schema: carePlanEventSchema, audit: true },
    { name: "pets.carePlan.deleted", schema: carePlanEventSchema, audit: true },
    { name: "pets.vaccination.recorded", schema: vaccinationEventSchema, audit: true },
    { name: "pets.vaccination.updated", schema: vaccinationEventSchema, audit: true },
    { name: "pets.vaccination.deleted", schema: vaccinationEventSchema, audit: true },
    { name: "pets.deworming.recorded", schema: dewormingEventSchema, audit: true },
    { name: "pets.deworming.updated", schema: dewormingEventSchema, audit: true },
    { name: "pets.deworming.deleted", schema: dewormingEventSchema, audit: true },
    { name: "pets.medication.started", schema: medicationEventSchema, audit: true },
    { name: "pets.medication.updated", schema: medicationEventSchema, audit: true },
    { name: "pets.medication.finished", schema: medicationEventSchema, audit: true },
    { name: "pets.medication.deleted", schema: medicationEventSchema, audit: true },
    { name: "pets.medicationDose.logged", schema: medicationDoseEventSchema, audit: false },
    { name: "pets.vetVisit.scheduled", schema: visitEventSchema, audit: true },
    { name: "pets.vetVisit.completed", schema: visitEventSchema, audit: true },
    { name: "pets.vetVisit.updated", schema: visitEventSchema, audit: true },
    { name: "pets.vetVisit.cancelled", schema: visitEventSchema, audit: true },
    { name: "pets.vetVisit.deleted", schema: visitEventSchema, audit: true },
    { name: "pets.insurancePolicy.created", schema: insurancePolicyEventSchema, audit: true },
    { name: "pets.insurancePolicy.updated", schema: insurancePolicyEventSchema, audit: true },
    { name: "pets.supplyPurchase.recorded", schema: supplyPurchaseEventSchema, audit: true },
    { name: "pets.careTask.created", schema: careTaskEventSchema, audit: true },
    { name: "pets.careTask.updated", schema: careTaskEventSchema, audit: true },
    { name: "pets.careTask.deleted", schema: careTaskEventSchema, audit: true },
    { name: "pets.careLog.recorded", schema: careLogEventSchema, audit: false },
  ],
  dashboard: [
    { id: "pets.today", order: 30, size: "wide", permission: "pets.care.read" },
    { id: "pets.upcoming", order: 31, size: "small", permission: "pets.pet.read" },
  ],
  settings: { schema: petsSettingsSchema, defaults: PETS_DEFAULT_SETTINGS, href: "/pets/settings", permission: "pets.settings.manage" },
  costs: { readPermission: "pets.cost.read" },
  offline: { level: "queue" },
};
