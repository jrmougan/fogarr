// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Mantenimiento». Especificación: docs/spec/06-mantenimiento.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: maintenanceDescriptor,
  // Esquema inicial mínimo: el resto de tablas está pendiente (TODO) en la especificación del módulo.
  tables: ["maintenance_property"],
  router: () => import("./api/router").then((m) => m.maintenanceRouter),
  resolvers: {
    property: () => import("./server/resolvers").then((m) => m.resolveProperties),
    task: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
  },
  providers: { export: () => import("./server/export").then((m) => m.maintenanceExporter) },
  // TODO(maintenance): `consumes`, `jobs`, `providers` (calendar, search, mcp) y `seed`
  // (catálogo de plantillas) de docs/spec/06-mantenimiento.md, apartado 5.3.
};

export default manifest;
