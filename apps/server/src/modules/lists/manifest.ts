// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Listas». Especificación: docs/spec/03-listas.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import { defineJob } from "@/core/jobs";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: listsDescriptor,
  tables: ["lists_list", "lists_item", "lists_section", "lists_aisle", "lists_item_history", "lists_template", "lists_template_item", "lists_recurrence"],
  router: () => import("./api/router").then((m) => m.listsRouter),
  resolvers: {
    list: () => import("./server/resolvers").then((m) => m.resolveLists),
    listItem: () => import("./server/resolvers").then((m) => m.resolveListItems),
  },
  // RF-LIS-15 CA5: al salir un miembro, sus elementos pendientes quedan sin asignar.
  // RF-LIS-28: una foto borrada en el núcleo se suelta de su elemento.
  consumes: [
    { event: "core.member.left", handler: () => import("./server/on-member-left").then((m) => m.onMemberLeft) },
    // RF-LIS-23 CA3: dar por hecho el recordatorio de una tarea la marca.
    { event: "core.reminder.completed", handler: () => import("./server/on-reminder-completed").then((m) => m.onReminderCompleted) },
    { event: "core.attachment.deleted", handler: () => import("./server/item-photos").then((m) => m.onAttachmentDeleted) },
  ],
  jobs: [
    defineJob({ name: "lists.history.prune", cron: "45 4 * * *", handler: () => import("./server/history.service").then((m) => m.pruneHistory) }),
    // RF-LIS-22: las listas que toca repetir, a las 06:00 de cada hogar.
    defineJob({ name: "lists.recurrence.run", cron: "*/15 * * * *", handler: () => import("./server/recurrence.service").then((m) => m.runDueRecurrences) }),
  ],
  providers: {
    sync: () => import("./server/sync").then((m) => m.listsSyncProvider),
    // RF-LIS-02: lo anotado de una lista que pasó a privada deja de verse en la actividad.
    visibility: () => import("./server/access").then((m) => m.listsVisibility),
    mcp: () => import("./mcp/tools").then((m) => m.listsTools),
    mcpPrompts: () => import("./mcp/prompts").then((m) => m.listsPrompts),
    export: () => import("./server/export").then((m) => m.listsExporter),
    search: () => import("./server/search").then((m) => m.listsSearch),
    // RF-LIS-36: destinos y alta de las propuestas de otros módulos (`@/core/list-proposals`).
    listTarget: () => import("./server/list-target").then((m) => m.listsListTarget),
  },
  // RF-LIS-06: lista de la compra predeterminada al activar el módulo en un hogar sin listas o al crearlo;
  // y, al reactivarlo, las bajas de miembros que no se entregaron mientras estaba desactivado.
  lifecycle: {
    onEnable: () => import("./server/lifecycle").then((m) => m.prepareLists),
  },
};

export default manifest;
