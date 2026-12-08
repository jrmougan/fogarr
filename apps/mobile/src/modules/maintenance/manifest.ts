// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Mantenimiento». Especificación: docs/spec/06-mantenimiento.md.
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import type { MobileModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.MaintenancePlaceholderWidget);

const manifest: MobileModuleManifest = {
  descriptor: maintenanceDescriptor,
  widgets: {
    "maintenance.pending": load,
    "maintenance.openIssues": load,
  },
};

export default manifest;
