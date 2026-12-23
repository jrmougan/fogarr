// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Listas». Especificación: docs/spec/03-listas.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: listsDescriptor,
  // Listas y elementos (MVP). El resto de tablas del apartado 4 es v1.
  tables: ["lists_list", "lists_item"],
  router: () => import("./api/router").then((m) => m.listsRouter),
  resolvers: {
    list: () => import("./server/resolvers").then((m) => m.resolveLists),
    listItem: () => import("./server/resolvers").then((m) => m.resolveListItems),
  },
  // RF-LIS-15 CA5: al salir un miembro, sus elementos pendientes quedan sin asignar.
  consumes: [{ event: "core.member.left", handler: () => import("./server/on-member-left").then((m) => m.onMemberLeft) }],
  // TODO(lists): `consumes` de recordatorios y `jobs` (recurrencia, historial) de
  // docs/spec/03-listas.md, apartado 8: todos son v1 o dependen de servicios del núcleo que aún no existen.
  providers: {
    sync: () => import("./server/sync").then((m) => m.listsSyncProvider),
    // RF-LIS-02: lo anotado de una lista que pasó a privada deja de verse en la actividad.
    visibility: () => import("./server/access").then((m) => m.listsVisibility),
    mcp: () => import("./mcp/tools").then((m) => m.listsTools),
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
