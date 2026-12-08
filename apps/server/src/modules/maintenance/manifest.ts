// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Mantenimiento». Especificación: docs/spec/06-mantenimiento.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: maintenanceDescriptor,
  // Esquema inicial mínimo: el resto de modelos está marcado como TODO en prisma/schema/maintenance.prisma.
  models: ["MaintenanceProperty"],
  router: () => import("./api/router").then((m) => m.maintenanceRouter),
  resolvers: {
    property: () => import("./server/resolvers").then((m) => m.resolveProperties),
    task: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
  },
  // TODO(maintenance): `consumes`, `jobs`, `providers` (calendar, search, mcp, export) y `seed`
  // (catálogo de plantillas) de docs/spec/06-mantenimiento.md, apartado 5.3.
};

export default manifest;
