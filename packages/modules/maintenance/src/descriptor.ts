// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Mantenimiento»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/06-mantenimiento.md.
import { z } from "zod";
import type { ModuleDescriptor } from "@fogarr/core/kernel";

export const maintenanceDescriptor: ModuleDescriptor = {
  id: "maintenance",
  nameKey: "maintenance.module.name",
  descriptionKey: "maintenance.module.description",
  icon: "Wrench",
  version: 1,
  defaultEnabled: { HOME: true },
  allowedHouseholdTypes: ["HOME"],
  routes: { basePath: "/maintenance", apiBasePath: "/maintenance" },
  navigation: [
    { id: "maintenance.home", labelKey: "maintenance.nav.home", icon: "Wrench", href: "/maintenance", placement: "primary", order: 50, permission: "maintenance.task.read" },
    { id: "maintenance.assets", labelKey: "maintenance.nav.assets", icon: "Package", href: "/maintenance/assets", placement: "secondary", order: 51, permission: "maintenance.asset.read" },
    { id: "maintenance.issues", labelKey: "maintenance.nav.issues", icon: "TriangleAlert", href: "/maintenance/issues", placement: "secondary", order: 52, permission: "maintenance.issue.read" },
    { id: "maintenance.contracts", labelKey: "maintenance.nav.contracts", icon: "FileText", href: "/maintenance/contracts", placement: "secondary", order: 53, permission: "maintenance.contract.read" },
    { id: "maintenance.providers", labelKey: "maintenance.nav.providers", icon: "Contact", href: "/maintenance/providers", placement: "secondary", order: 54, permission: "maintenance.provider.read" },
  ],
  permissions: [
    { key: "maintenance.property.read", labelKey: "maintenance.perm.propertyRead", minRole: "LIMITED" },
    { key: "maintenance.property.create", labelKey: "maintenance.perm.propertyCreate", minRole: "ADMIN" },
    { key: "maintenance.property.update", labelKey: "maintenance.perm.propertyUpdate", minRole: "ADMIN" },
    { key: "maintenance.property.delete", labelKey: "maintenance.perm.propertyDelete", minRole: "ADMIN" },
    { key: "maintenance.asset.read", labelKey: "maintenance.perm.assetRead", minRole: "LIMITED" },
    { key: "maintenance.asset.create", labelKey: "maintenance.perm.assetCreate", minRole: "MEMBER" },
    { key: "maintenance.asset.update", labelKey: "maintenance.perm.assetUpdate", minRole: "MEMBER" },
    { key: "maintenance.asset.delete", labelKey: "maintenance.perm.assetDelete", minRole: "ADMIN" },
    { key: "maintenance.task.read", labelKey: "maintenance.perm.taskRead", minRole: "LIMITED" },
    { key: "maintenance.task.create", labelKey: "maintenance.perm.taskCreate", minRole: "MEMBER" },
    { key: "maintenance.task.update", labelKey: "maintenance.perm.taskUpdate", minRole: "MEMBER" },
    { key: "maintenance.task.complete", labelKey: "maintenance.perm.taskComplete", minRole: "LIMITED" },
    { key: "maintenance.task.delete", labelKey: "maintenance.perm.taskDelete", minRole: "ADMIN" },
    { key: "maintenance.template.manage", labelKey: "maintenance.perm.templateManage", minRole: "ADMIN" },
    { key: "maintenance.issue.read", labelKey: "maintenance.perm.issueRead", minRole: "LIMITED" },
    { key: "maintenance.issue.create", labelKey: "maintenance.perm.issueCreate", minRole: "LIMITED" },
    { key: "maintenance.issue.updateOwn", labelKey: "maintenance.perm.issueUpdateOwn", minRole: "LIMITED", ownOnly: true },
    { key: "maintenance.issue.update", labelKey: "maintenance.perm.issueUpdate", minRole: "MEMBER" },
    { key: "maintenance.issue.delete", labelKey: "maintenance.perm.issueDelete", minRole: "ADMIN" },
    { key: "maintenance.intervention.read", labelKey: "maintenance.perm.interventionRead", minRole: "LIMITED" },
    { key: "maintenance.intervention.readCosts", labelKey: "maintenance.perm.interventionReadCosts", minRole: "MEMBER" },
    { key: "maintenance.intervention.create", labelKey: "maintenance.perm.interventionCreate", minRole: "MEMBER" },
    { key: "maintenance.intervention.update", labelKey: "maintenance.perm.interventionUpdate", minRole: "MEMBER" },
    { key: "maintenance.intervention.delete", labelKey: "maintenance.perm.interventionDelete", minRole: "ADMIN" },
    { key: "maintenance.provider.read", labelKey: "maintenance.perm.providerRead", minRole: "LIMITED" },
    { key: "maintenance.provider.create", labelKey: "maintenance.perm.providerCreate", minRole: "MEMBER" },
    { key: "maintenance.provider.update", labelKey: "maintenance.perm.providerUpdate", minRole: "MEMBER" },
    { key: "maintenance.provider.delete", labelKey: "maintenance.perm.providerDelete", minRole: "ADMIN" },
    { key: "maintenance.contract.read", labelKey: "maintenance.perm.contractRead", minRole: "MEMBER" },
    { key: "maintenance.contract.create", labelKey: "maintenance.perm.contractCreate", minRole: "MEMBER" },
    { key: "maintenance.contract.update", labelKey: "maintenance.perm.contractUpdate", minRole: "MEMBER" },
    { key: "maintenance.contract.delete", labelKey: "maintenance.perm.contractDelete", minRole: "ADMIN" },
  ],
  // TODO(maintenance): resto de entidades de docs/spec/06-mantenimiento.md, apartado 8.1.
  entities: [
    { type: "property", labelKey: "maintenance.entity.property", icon: "House", attachable: true, remindable: false, costable: false, href: (id) => `/maintenance/properties/${id}` },
    { type: "task", labelKey: "maintenance.entity.task", icon: "Wrench", attachable: true, remindable: true, costable: false, href: (id) => `/maintenance/tasks/${id}` },
  ],
  // TODO(maintenance): resto de eventos del apartado 9.1 y ajustes del módulo.
  events: [
    { name: "maintenance.property.created", schema: z.object({ propertyId: z.string() }), audit: true },
    { name: "maintenance.task.completed", schema: z.object({ taskId: z.string() }), audit: true },
  ],
  dashboard: [
    { id: "maintenance.pending", order: 50, size: "wide", permission: "maintenance.task.read" },
    { id: "maintenance.openIssues", order: 51, size: "small", permission: "maintenance.issue.read" },
  ],
  offline: { level: "cache" },
};
