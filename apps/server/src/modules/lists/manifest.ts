// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de servidor del módulo «Listas». Especificación: docs/spec/03-listas.md.
// No ejecuta nada al importarse: son datos y referencias perezosas.
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import type { ServerModuleManifest } from "@/core/kernel";

const manifest: ServerModuleManifest = {
  descriptor: listsDescriptor,
  // Esquema inicial mínimo: el resto de tablas está pendiente (TODO) en la especificación del módulo.
  tables: ["lists_list", "lists_item"],
  router: () => import("./api/router").then((m) => m.listsRouter),
  resolvers: {
    list: () => import("./server/resolvers").then((m) => m.resolveLists),
    listItem: () => import("./server/resolvers").then((m) => m.resolveNothingYet),
  },
  // TODO(lists): `consumes`, `jobs` y el resto de `providers` (search, mcp, export) de
  // docs/spec/03-listas.md, apartado 8.
  providers: { sync: () => import("./server/sync").then((m) => m.listsSyncProvider) },
};

export default manifest;
