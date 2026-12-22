// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Mascotas». Especificación: docs/spec/04-mascotas.md.
import { petsDescriptor } from "@fogarr/module-pets/descriptor";
import type { WebModuleManifest } from "@/core/household";

const manifest: WebModuleManifest = {
  descriptor: petsDescriptor,
  widgets: {
    "pets.today": () => import("./widgets/today-widget").then((m) => m.PetsTodayWidget),
    "pets.upcoming": () => import("./widgets/upcoming-widget").then((m) => m.PetsUpcomingWidget),
  },
  messages: {
    es: () => import("@fogarr/module-pets/i18n/es.json"),
    gl: () => import("@fogarr/module-pets/i18n/gl.json"),
    en: () => import("@fogarr/module-pets/i18n/en.json"),
  },
};

export default manifest;
