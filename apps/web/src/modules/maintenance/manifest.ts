// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Mantenimiento». Especificación: docs/spec/06-mantenimiento.md.
import { maintenanceDescriptor } from "@fogarr/module-maintenance/descriptor";
import type { WebModuleManifest } from "@/core/household";

const manifest: WebModuleManifest = {
  descriptor: maintenanceDescriptor,
  widgets: {
    "maintenance.pending": () => import("./widgets/pending-widget").then((m) => m.MaintenancePendingWidget),
    // Hasta que existan las incidencias.
    "maintenance.openIssues": () => import("./widgets/placeholder-widget").then((m) => m.MaintenancePlaceholderWidget),
  },
  messages: {
    es: () => import("@fogarr/module-maintenance/i18n/es.json"),
    gl: () => import("@fogarr/module-maintenance/i18n/gl.json"),
    en: () => import("@fogarr/module-maintenance/i18n/en.json"),
  },
};

export default manifest;
