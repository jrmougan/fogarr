// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto de la aplicación del módulo «Mascotas». Especificación: docs/spec/04-mascotas.md.
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import type { MobileModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.PetsPlaceholderWidget);

const manifest: MobileModuleManifest = {
  descriptor: petsDescriptor,
  widgets: {
    "pets.today": load,
    "pets.upcoming": load,
  },
};

export default manifest;
