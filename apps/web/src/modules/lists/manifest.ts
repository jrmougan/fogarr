// SPDX-License-Identifier: AGPL-3.0-or-later
// Manifiesto web del módulo «Listas». Especificación: docs/spec/03-listas.md.
import { listsDescriptor } from "@fogarr/module-lists/descriptor";
import type { WebModuleManifest } from "@/core/household";

const overview = () => import("./widgets/overview-widget").then((m) => m.ListsOverviewWidget);

const manifest: WebModuleManifest = {
  descriptor: listsDescriptor,
  widgets: {
    "lists.overview": overview,
  },
  messages: {
    es: () => import("@fogarr/module-lists/i18n/es.json"),
    gl: () => import("@fogarr/module-lists/i18n/gl.json"),
    en: () => import("@fogarr/module-lists/i18n/en.json"),
  },
};

export default manifest;
