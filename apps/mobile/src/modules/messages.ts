// ÚNICO sitio de la aplicación que importa los textos de los módulos (viven en los
// paquetes compartidos). El `_layout` raíz se los entrega al núcleo.
import type { ModuleMessages } from "@/core/i18n";
import expensesEn from "@fogarr/module-expenses/i18n/en.json";
import expensesEs from "@fogarr/module-expenses/i18n/es.json";
import expensesGl from "@fogarr/module-expenses/i18n/gl.json";
import listsEn from "@fogarr/module-lists/i18n/en.json";
import listsEs from "@fogarr/module-lists/i18n/es.json";
import listsGl from "@fogarr/module-lists/i18n/gl.json";
import petsEn from "@fogarr/module-pets/i18n/en.json";
import petsEs from "@fogarr/module-pets/i18n/es.json";
import petsGl from "@fogarr/module-pets/i18n/gl.json";
import vehiclesEn from "@fogarr/module-vehicles/i18n/en.json";
import vehiclesEs from "@fogarr/module-vehicles/i18n/es.json";
import vehiclesGl from "@fogarr/module-vehicles/i18n/gl.json";
import maintenanceEn from "@fogarr/module-maintenance/i18n/en.json";
import maintenanceEs from "@fogarr/module-maintenance/i18n/es.json";
import maintenanceGl from "@fogarr/module-maintenance/i18n/gl.json";

export const moduleMessages: ModuleMessages = {
  es: [expensesEs, listsEs, petsEs, vehiclesEs, maintenanceEs],
  gl: [expensesGl, listsGl, petsGl, vehiclesGl, maintenanceGl],
  en: [expensesEn, listsEn, petsEn, vehiclesEn, maintenanceEn],
};
