// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Mascotas»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/04-mascotas.md.
import { z } from "zod";
import type { ModuleDescriptor } from "@fogarr/core/kernel";

export const petsDescriptor: ModuleDescriptor = {
  id: "pets",
  nameKey: "pets.module.name",
  descriptionKey: "pets.module.description",
  icon: "PawPrint",
  version: 1,
  defaultEnabled: { HOME: true },
  allowedHouseholdTypes: ["HOME"],
  routes: { basePath: "/pets", apiBasePath: "/pets" },
  // TODO(pets): entradas secundarias (cuidados, suministros, contactos, seguros, ajustes)
  // de docs/spec/04-mascotas.md, apartado 6, y permisos restantes del apartado 7.
  navigation: [
    { id: "pets.home", labelKey: "pets.nav.home", icon: "PawPrint", href: "/pets", placement: "primary", order: 30, permission: "pets.pet.read" },
  ],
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
    { key: "pets.contact.read", labelKey: "pets.perm.contactRead", minRole: "LIMITED" },
    { key: "pets.contact.manage", labelKey: "pets.perm.contactManage", minRole: "MEMBER" },
    { key: "pets.document.read", labelKey: "pets.perm.documentRead", minRole: "LIMITED" },
    { key: "pets.document.manage", labelKey: "pets.perm.documentManage", minRole: "MEMBER" },
    { key: "pets.insurance.read", labelKey: "pets.perm.insuranceRead", minRole: "MEMBER" },
    { key: "pets.insurance.manage", labelKey: "pets.perm.insuranceManage", minRole: "MEMBER" },
    { key: "pets.supply.read", labelKey: "pets.perm.supplyRead", minRole: "LIMITED" },
    { key: "pets.supply.manage", labelKey: "pets.perm.supplyManage", minRole: "MEMBER" },
    { key: "pets.supply.recordPurchase", labelKey: "pets.perm.supplyRecordPurchase", minRole: "MEMBER" },
    { key: "pets.cost.read", labelKey: "pets.perm.costRead", minRole: "MEMBER" },
  ],
  // TODO(pets): resto de entidades del apartado 5.4 (medication, carePlan, vaccination…).
  entities: [
    { type: "pet", labelKey: "pets.entity.pet", icon: "PawPrint", attachable: true, remindable: false, costable: false, href: (id) => `/pets/${id}` },
    { type: "vetVisit", labelKey: "pets.entity.vetVisit", icon: "Stethoscope", attachable: true, remindable: true, costable: true, costReceiptRoles: ["invoice"], href: (id) => `/pets/visits/${id}` },
  ],
  // TODO(pets): resto de eventos del apartado 9.1.
  events: [
    { name: "pets.pet.created", schema: z.object({ petId: z.string() }), audit: true },
    { name: "pets.pet.updated", schema: z.object({ petId: z.string() }), audit: true },
  ],
  dashboard: [
    { id: "pets.today", order: 30, size: "wide", permission: "pets.care.read" },
    { id: "pets.upcoming", order: 31, size: "small", permission: "pets.pet.read" },
  ],
  costs: { readPermission: "pets.cost.read" },
  offline: { level: "cache" },
};
