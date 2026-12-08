// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Mascotas». Especificación: docs/spec/04-mascotas.md.
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import type { WebModuleManifest } from "@/core/household";

const load = () => import("./widgets/placeholder-widget").then((m) => m.PetsPlaceholderWidget);

const manifest: WebModuleManifest = {
  descriptor: petsDescriptor,
  widgets: {
    "pets.today": load,
    "pets.upcoming": load,
  },
  messages: {
    es: () => import("@fogarr/module-pets/i18n/es.json"),
    gl: () => import("@fogarr/module-pets/i18n/gl.json"),
    en: () => import("@fogarr/module-pets/i18n/en.json"),
  },
};

export default manifest;
