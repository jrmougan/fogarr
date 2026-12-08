// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Vehículos». Especificación: docs/spec/05-vehiculos.md.
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { WebModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.VehiclesPlaceholderWidget);

const manifest: WebModuleManifest = {
  descriptor: vehiclesDescriptor,
  widgets: {
    "vehicles.upcoming": load,
  },
  messages: {
    es: () => import("@fogarr/module-vehicles/i18n/es.json"),
    gl: () => import("@fogarr/module-vehicles/i18n/gl.json"),
    en: () => import("@fogarr/module-vehicles/i18n/en.json"),
  },
};

export default manifest;
