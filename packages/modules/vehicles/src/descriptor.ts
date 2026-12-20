// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Vehículos»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/05-vehiculos.md.
import { z } from "zod";
import type { ModuleDescriptor } from "@fogarr/core/kernel";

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
  // TODO(vehicles): resto de entidades (`/vehicles/go/{entityType}/{entityId}`) del apartado 4.4.
  entities: [
    { type: "vehicle", labelKey: "vehicles.entity.vehicle", icon: "Car", attachable: true, remindable: true, costable: false, href: (id) => `/vehicles/${id}` },
    { type: "refuel", labelKey: "vehicles.entity.refuel", icon: "Fuel", attachable: true, remindable: false, costable: true, costReceiptRoles: ["receipt"], href: (id) => `/vehicles/go/refuel/${id}` },
    { type: "serviceRecord", labelKey: "vehicles.entity.serviceRecord", icon: "Wrench", attachable: true, remindable: false, costable: true, costReceiptRoles: ["invoice"], href: (id) => `/vehicles/go/serviceRecord/${id}` },
  ],
  // TODO(vehicles): resto de eventos del apartado 9.1 y ajustes del apartado 4.3.
  events: [
    { name: "vehicles.vehicle.created", schema: z.object({ vehicleId: z.string() }), audit: true },
    { name: "vehicles.vehicle.updated", schema: z.object({ vehicleId: z.string() }), audit: true },
  ],
  dashboard: [{ id: "vehicles.upcoming", order: 40, size: "wide", permission: "vehicles.vehicle.read" }],
  costs: { readPermission: "vehicles.vehicle.read" },
  offline: { level: "cache" },
};
