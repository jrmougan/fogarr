// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Vehículos». Especificación: docs/spec/05-vehiculos.md.
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { WebModuleManifest } from "@/core/household";

const manifest: WebModuleManifest = {
  descriptor: vehiclesDescriptor,
  widgets: {
    "vehicles.upcoming": () => import("./widgets/upcoming-widget").then((m) => m.VehiclesUpcomingWidget),
  },
  messages: {
    es: () => import("@fogarr/module-vehicles/i18n/es.json"),
    gl: () => import("@fogarr/module-vehicles/i18n/gl.json"),
    en: () => import("@fogarr/module-vehicles/i18n/en.json"),
  },
};

export default manifest;
