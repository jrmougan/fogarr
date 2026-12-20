// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Mascotas». Especificación: docs/spec/04-mascotas.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: petsDescriptor,
  // Esquema inicial mínimo: el resto de tablas está pendiente (TODO) en la especificación del módulo.
  tables: ["pets_pet"],
  router: () => import("./api/router").then((m) => m.petsRouter),
  resolvers: {
    pet: () => import("./server/resolvers").then((m) => m.resolvePets),
    vetVisit: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
  },
  providers: { export: () => import("./server/export").then((m) => m.petsExporter) },
  // TODO(pets): `consumes`, `jobs`, `providers` (calendar, search, mcp) y `lifecycle`
  // de docs/spec/04-mascotas.md, apartado 5.4.
};

export default manifest;
