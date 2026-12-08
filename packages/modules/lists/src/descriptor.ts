// SPDX-License-Identifier: AGPL-3.0-or-later
// Descriptor del módulo «Listas»: la parte compartida de su contrato. Solo datos;
// lo importan el servidor, la web y la aplicación. Especificación: docs/spec/03-listas.md.
import { z } from "zod";
import type { ModuleDescriptor } from "@fogarr/core/kernel";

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
    { type: "list", labelKey: "lists.entity.list", icon: "ListChecks", attachable: false, remindable: true, costable: false, href: (id) => `/lists/${id}` },
    { type: "listItem", labelKey: "lists.entity.listItem", icon: "Check", attachable: false, remindable: false, costable: false, href: (id) => `/lists/items/${id}` },
  ],
  // TODO(lists): resto de eventos de docs/spec/03-listas.md, apartado 9.1.
  events: [
    { name: "lists.list.created", schema: z.object({ listId: z.string() }), audit: true },
    { name: "lists.list.deleted", schema: z.object({ listId: z.string() }), audit: true },
  ],
  dashboard: [{ id: "lists.overview", order: 20, size: "small", permission: "lists.list.read" }],
  offline: { level: "replica", scope: "lists" },
};
