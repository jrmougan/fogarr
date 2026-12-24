// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Listas»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/03-listas.md.
import type { ModuleDescriptor } from "@fogarr/core/kernel";
import {
  itemAssignedEventSchema,
  itemCheckedEventSchema,
  itemRefEventSchema,
  listCheckedClearedEventSchema,
  listCreatedEventSchema,
  listDeletedEventSchema,
  listRefEventSchema,
  listResetEventSchema,
  listUpdatedEventSchema,
  recurrenceExecutedEventSchema,
  templateRefEventSchema,
} from "./domain/types";

export const listsDescriptor: ModuleDescriptor = {
  id: "lists",
  nameKey: "lists.module.name",
  descriptionKey: "lists.module.description",
  icon: "ListChecks",
  version: 1,
  defaultEnabled: { PERSONAL: true, HOME: true, GROUP: true, EPHEMERAL: false },
  allowedHouseholdTypes: ["PERSONAL", "HOME", "GROUP", "EPHEMERAL"],
  routes: { basePath: "/lists", apiBasePath: "/lists" },
  navigation: [
    { id: "lists.index", labelKey: "lists.nav.index", icon: "ListChecks", href: "/lists", placement: "primary", order: 20, permission: "lists.list.read" },
  ],
  permissions: [
    { key: "lists.list.read", labelKey: "lists.perm.listRead", minRole: "LIMITED" },
    { key: "lists.list.create", labelKey: "lists.perm.listCreate", minRole: "MEMBER" },
    { key: "lists.list.update", labelKey: "lists.perm.listUpdate", minRole: "MEMBER" },
    { key: "lists.list.delete", labelKey: "lists.perm.listDelete", minRole: "MEMBER", ownOnly: true },
    { key: "lists.item.create", labelKey: "lists.perm.itemCreate", minRole: "LIMITED" },
    { key: "lists.item.check", labelKey: "lists.perm.itemCheck", minRole: "LIMITED" },
    { key: "lists.item.update", labelKey: "lists.perm.itemUpdate", minRole: "MEMBER" },
    { key: "lists.item.delete", labelKey: "lists.perm.itemDelete", minRole: "MEMBER" },
    { key: "lists.template.manage", labelKey: "lists.perm.templateManage", minRole: "MEMBER" },
    { key: "lists.recurrence.manage", labelKey: "lists.perm.recurrenceManage", minRole: "MEMBER" },
    { key: "lists.aisle.manage", labelKey: "lists.perm.aisleManage", minRole: "ADMIN" },
  ],
  entities: [
    { type: "list", labelKey: "lists.entity.list", icon: "ListChecks", attachable: false, memberScoped: true, remindable: false, costable: false, href: (id) => `/lists/${id}` },
    // TODO(lists): la web no tiene aún la ruta `/lists/items/{id}`; el resolutor sí existe.
    { type: "listItem", labelKey: "lists.entity.listItem", icon: "Check", attachable: true, memberScoped: true, remindable: true, costable: false, href: (id) => `/lists/items/${id}` },
  ],
  // Eventos MVP de docs/spec/03-listas.md, apartado 9.1. Auditados (actividad del hogar) solo
  // los de la lista; el servidor los emite con `audit: false` cuando la lista es privada, así
  // que de una privada no queda rastro en la actividad. Los de elementos no se auditan: una
  // compra son decenas de marcados. `lists.list.completed` y `lists.item.*` no tienen aún
  // suscriptores.
  events: [
    { name: "lists.list.created", schema: listCreatedEventSchema, audit: true },
    { name: "lists.list.updated", schema: listUpdatedEventSchema, audit: true },
    { name: "lists.list.archived", schema: listRefEventSchema, audit: true },
    { name: "lists.list.restored", schema: listRefEventSchema, audit: true },
    { name: "lists.list.deleted", schema: listDeletedEventSchema, audit: true },
    { name: "lists.list.checkedCleared", schema: listCheckedClearedEventSchema, audit: true },
    { name: "lists.list.reset", schema: listResetEventSchema, audit: false },
    { name: "lists.list.completed", schema: listRefEventSchema, audit: false },
    { name: "lists.recurrence.executed", schema: recurrenceExecutedEventSchema, audit: true },
    { name: "lists.template.created", schema: templateRefEventSchema, audit: false },
    { name: "lists.template.deleted", schema: templateRefEventSchema, audit: false },
    { name: "lists.item.created", schema: itemRefEventSchema, audit: false },
    { name: "lists.item.deleted", schema: itemRefEventSchema, audit: false },
    { name: "lists.item.checked", schema: itemCheckedEventSchema, audit: false },
    { name: "lists.item.unchecked", schema: itemCheckedEventSchema, audit: false },
    { name: "lists.item.assigned", schema: itemAssignedEventSchema, audit: false },
  ],
  dashboard: [{ id: "lists.overview", order: 20, size: "small", permission: "lists.list.read" }],
  quickActions: [
    { id: "lists.addItem", labelKey: "lists.quickAction.addItem", icon: "ListChecks", href: "/lists/add", order: 20, permission: "lists.item.create" },
  ],
  offline: { level: "replica", scope: "lists" },
};
