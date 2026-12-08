// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Vehículos». Especificación: docs/spec/05-vehiculos.md.
import { vehiclesDescriptor } from "@fogarr/module-vehicles/descriptor";
import type { MobileModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.VehiclesPlaceholderWidget);

const manifest: MobileModuleManifest = {
  descriptor: vehiclesDescriptor,
  widgets: {
    "vehicles.upcoming": load,
  },
};

export default manifest;
