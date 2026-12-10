// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Listas». Especificación: docs/spec/03-listas.md.
// Pantallas: índice en la pestaña (`(tabs)/lists/index.tsx`); detalle y archivadas en la pila
// del hogar (`h/[householdId]/lists/`), sin barra de pestañas, para que la captura rápida
// quede sobre el teclado.
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import type { MobileModuleManifest } from "@/core/household";
import { onListsSent } from "./data/hooks";

const manifest: MobileModuleManifest = {
  descriptor: listsDescriptor,
  widgets: {
    "lists.overview": () => import("./widgets/overview-widget").then((m) => m.ListsOverviewWidget),
  },
  // Lo que el servidor confirma de la cola se da por bueno en la caché sin esperar a releer.
  outbox: { onSent: onListsSent },
  // TODO(lists): réplica local (nivel `replica`, RF-LIS-17 CA1): tablas `r_lists_*` y `/sync`
  // (RF-NUC-161). Hasta entonces, caché persistida + precarga del índice (docs/cambios/2026-12-10-app-listas.md).
  // replica: () => import("./replica").then((m) => m.listsReplica),
};

export default manifest;
