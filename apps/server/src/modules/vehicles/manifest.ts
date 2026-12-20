// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Vehículos». Especificación: docs/spec/05-vehiculos.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: vehiclesDescriptor,
  // Esquema inicial mínimo: el resto de tablas está pendiente (TODO) en la especificación del módulo.
  tables: ["vehicles_vehicle"],
  router: () => import("./api/router").then((m) => m.vehiclesRouter),
  resolvers: {
    vehicle: () => import("./server/resolvers").then((m) => m.resolveVehicles),
    refuel: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
    serviceRecord: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
  },
  providers: { export: () => import("./server/export").then((m) => m.vehiclesExporter) },
  // TODO(vehicles): `consumes`, `jobs` y `providers` (calendar, search, mcp) de
  // docs/spec/05-vehiculos.md, apartado 4.4.
};

export default manifest;
