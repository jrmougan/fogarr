// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Vehículos»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/05-vehiculos.md.
import type { EntityDef, ModuleDescriptor } from "@fogarr/core/kernel";
import { VEHICLES_DEFAULT_SETTINGS, vehiclesSettingsSchema } from "./domain/settings";
import {
  inspectionEventSchema,
  inspectionRecordedEventSchema,
  odometerReadingEventSchema,
  policyEventSchema,
  policyRenewedEventSchema,
  refuelEventSchema,
  refuelRecordedEventSchema,
  servicePlanEventSchema,
  serviceRecordEventSchema,
  serviceRecordRecordedEventSchema,
  vehicleArchivedEventSchema,
  vehicleEventSchema,
} from "./domain/types";

/** Un registro de un vehículo: con adjuntos y con coste, salvo que se diga otra cosa. */
const child = (type: string, icon: string, options: Partial<EntityDef>): EntityDef => ({
  type,
  labelKey: `vehicles.entity.${type}`,
  icon,
  attachable: true,
  remindable: false,
  costable: true,
  readPermission: "vehicles.vehicle.read",
  href: (id) => `/vehicles/go/${type}/${id}`,
  ...options,
});

export const vehiclesDescriptor: ModuleDescriptor = {
  id: "vehicles",
  nameKey: "vehicles.module.name",
  descriptionKey: "vehicles.module.description",
  icon: "Car",
  version: 1,
  defaultEnabled: { HOME: true },
  allowedHouseholdTypes: ["HOME"],
  routes: { basePath: "/vehicles", apiBasePath: "/vehicles" },
  navigation: [
    { id: "vehicles.list", labelKey: "vehicles.nav.list", icon: "Car", href: "/vehicles", placement: "primary", order: 40, permission: "vehicles.vehicle.read" },
    { id: "vehicles.settings", labelKey: "vehicles.nav.settings", icon: "Settings", href: "/vehicles/settings", placement: "secondary", order: 41, permission: "vehicles.settings.manage", clients: ["web"] },
  ],
  permissions: [
    { key: "vehicles.vehicle.read", labelKey: "vehicles.perm.vehicleRead", minRole: "LIMITED" },
    { key: "vehicles.vehicle.create", labelKey: "vehicles.perm.vehicleCreate", minRole: "MEMBER" },
    { key: "vehicles.vehicle.update", labelKey: "vehicles.perm.vehicleUpdate", minRole: "MEMBER" },
    { key: "vehicles.vehicle.archive", labelKey: "vehicles.perm.vehicleArchive", minRole: "MEMBER" },
    { key: "vehicles.vehicle.delete", labelKey: "vehicles.perm.vehicleDelete", minRole: "ADMIN" },
    { key: "vehicles.log.create", labelKey: "vehicles.perm.logCreate", minRole: "LIMITED" },
    { key: "vehicles.log.manageOwn", labelKey: "vehicles.perm.logManageOwn", minRole: "LIMITED", ownOnly: true },
    { key: "vehicles.log.manage", labelKey: "vehicles.perm.logManage", minRole: "MEMBER" },
    { key: "vehicles.record.create", labelKey: "vehicles.perm.recordCreate", minRole: "MEMBER" },
    { key: "vehicles.record.update", labelKey: "vehicles.perm.recordUpdate", minRole: "MEMBER" },
    { key: "vehicles.record.delete", labelKey: "vehicles.perm.recordDelete", minRole: "MEMBER", ownOnly: true },
    { key: "vehicles.data.export", labelKey: "vehicles.perm.dataExport", minRole: "MEMBER" },
    { key: "vehicles.settings.manage", labelKey: "vehicles.perm.settingsManage", minRole: "ADMIN" },
  ],
  // Apartado 4.4. Los registros no tienen ruta propia sin conocer su vehículo: `/vehicles/go/…` la busca.
  entities: [
    { type: "vehicle", labelKey: "vehicles.entity.vehicle", icon: "Car", attachable: true, remindable: true, costable: false, costAllocationPermission: "vehicles.record.create", readPermission: "vehicles.vehicle.read", href: (id) => `/vehicles/${id}` },
    child("refuel", "Fuel", { costReceiptRoles: ["receipt"] }),
    child("servicePlan", "CalendarClock", { attachable: false, remindable: true, costable: false }),
    child("serviceRecord", "Wrench", { costReceiptRoles: ["invoice"] }),
    // El informe y la póliza llevan datos personales: no pasan al gasto.
    child("inspection", "ClipboardCheck", { remindable: true }),
    child("insurancePolicy", "ShieldCheck", { remindable: true }),
  ],
  // Para lo demás valen los tipos del núcleo (póliza, factura, garantía…).
  documentKinds: [
    { key: "vehicles.registrationCertificate", labelKey: "vehicles.document.registrationCertificate" },
    { key: "vehicles.technicalSheet", labelKey: "vehicles.document.technicalSheet" },
    { key: "vehicles.insuranceReceipt", labelKey: "vehicles.document.insuranceReceipt" },
    { key: "vehicles.inspectionReport", labelKey: "vehicles.document.inspectionReport" },
  ],
  // Apartado 9.1. Sin nombres, matrículas ni importes.
  events: [
    { name: "vehicles.vehicle.created", schema: vehicleEventSchema, audit: true },
    { name: "vehicles.vehicle.updated", schema: vehicleEventSchema, audit: true },
    { name: "vehicles.vehicle.archived", schema: vehicleArchivedEventSchema, audit: true },
    { name: "vehicles.vehicle.restored", schema: vehicleEventSchema, audit: true },
    { name: "vehicles.odometerReading.recorded", schema: odometerReadingEventSchema, audit: false },
    { name: "vehicles.refuel.recorded", schema: refuelRecordedEventSchema, audit: true },
    { name: "vehicles.refuel.updated", schema: refuelEventSchema, audit: true },
    { name: "vehicles.refuel.deleted", schema: refuelEventSchema, audit: true },
    { name: "vehicles.servicePlan.created", schema: servicePlanEventSchema, audit: true },
    { name: "vehicles.servicePlan.updated", schema: servicePlanEventSchema, audit: true },
    { name: "vehicles.servicePlan.deleted", schema: servicePlanEventSchema, audit: true },
    { name: "vehicles.serviceRecord.recorded", schema: serviceRecordRecordedEventSchema, audit: true },
    { name: "vehicles.serviceRecord.updated", schema: serviceRecordEventSchema, audit: true },
    { name: "vehicles.serviceRecord.deleted", schema: serviceRecordEventSchema, audit: true },
    { name: "vehicles.inspection.recorded", schema: inspectionRecordedEventSchema, audit: true },
    { name: "vehicles.inspection.updated", schema: inspectionEventSchema, audit: true },
    { name: "vehicles.inspection.deleted", schema: inspectionEventSchema, audit: true },
    { name: "vehicles.insurancePolicy.created", schema: policyEventSchema, audit: true },
    { name: "vehicles.insurancePolicy.updated", schema: policyEventSchema, audit: true },
    { name: "vehicles.insurancePolicy.renewed", schema: policyRenewedEventSchema, audit: true },
    { name: "vehicles.insurancePolicy.deleted", schema: policyEventSchema, audit: true },
  ],
  dashboard: [{ id: "vehicles.upcoming", order: 40, size: "wide", permission: "vehicles.vehicle.read" }],
  settings: { schema: vehiclesSettingsSchema, defaults: VEHICLES_DEFAULT_SETTINGS },
  costs: { readPermission: "vehicles.vehicle.read" },
  offline: { level: "queue" },
};
