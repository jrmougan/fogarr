import type { Locale, MessageTree } from "@fogarr/core/i18n";
import type { ModuleId } from "@fogarr/core/kernel";

/**
 * Cargador de los textos de un módulo en un idioma. Los mensajes viven en los paquetes
 * compartidos; el núcleo no importa módulos, así que los recibe en el arranque
 * (`src/bootstrap.ts`), igual que el registro.
 */
export type ModuleMessageLoaders = Record<ModuleId, (locale: Locale) => Promise<MessageTree>>;
