// ÚNICO sitio del servidor que importa los textos de los módulos. Los mensajes viven en
// los paquetes compartidos; aquí solo se enumeran para que el núcleo (que no importa
// módulos) los reciba al arrancar (`src/bootstrap.ts`).
import type { Locale, MessageTree } from "@fogarr/core/i18n";
import type { ModuleMessageLoaders } from "@/core/kernel";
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

const loader = (messages: Record<Locale, MessageTree>) => async (locale: Locale) => messages[locale];

export const moduleMessages: ModuleMessageLoaders = {
  expenses: loader({ es: expensesEs, gl: expensesGl, en: expensesEn }),
  lists: loader({ es: listsEs, gl: listsGl, en: listsEn }),
  pets: loader({ es: petsEs, gl: petsGl, en: petsEn }),
  vehicles: loader({ es: vehiclesEs, gl: vehiclesGl, en: vehiclesEn }),
  maintenance: loader({ es: maintenanceEs, gl: maintenanceGl, en: maintenanceEn }),
};
