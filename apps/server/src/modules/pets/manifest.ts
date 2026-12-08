// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Mascotas». Especificación: docs/spec/04-mascotas.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: petsDescriptor,
  // Esquema inicial mínimo: el resto de modelos está marcado como TODO en prisma/schema/pets.prisma.
  models: ["Pet"],
  router: () => import("./api/router").then((m) => m.petsRouter),
  resolvers: {
    pet: () => import("./server/resolvers").then((m) => m.resolvePets),
    vetVisit: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
  },
  // TODO(pets): `consumes`, `jobs`, `providers` (calendar, search, mcp, export) y `lifecycle`
  // de docs/spec/04-mascotas.md, apartado 5.4.
};

export default manifest;
