// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Listas». Especificación: docs/spec/03-listas.md.
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import type { MobileModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.ListsPlaceholderWidget);

const manifest: MobileModuleManifest = {
  descriptor: listsDescriptor,
  widgets: {
    "lists.overview": load,
  },
  // TODO(lists): réplica local (nivel `replica`): tablas SQLite y aplicación de cambios.
  // replica: () => import("./replica").then((m) => m.listsReplica),
};

export default manifest;
