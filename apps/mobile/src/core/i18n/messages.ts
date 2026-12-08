import { DEFAULT_LOCALE, mergeMessages, type Locale, type MessageTree } from "@fogarr/core/i18n";
import coreEn from "@fogarr/core/i18n/messages/en.json";
import coreEs from "@fogarr/core/i18n/messages/es.json";
import coreGl from "@fogarr/core/i18n/messages/gl.json";

const CORE: Record<Locale, MessageTree> = { es: coreEs, gl: coreGl, en: coreEn };

/** Textos de los módulos por idioma: los entrega el `_layout` raíz (el núcleo no importa módulos). */
export type ModuleMessages = Record<Locale, MessageTree[]>;

/** Núcleo + módulos para un idioma. Lo que falte en `gl` o `en` recurre a `es`. */
export function buildMessages(locale: Locale, modules: ModuleMessages): MessageTree {
  const base = mergeMessages(CORE[DEFAULT_LOCALE], ...modules[DEFAULT_LOCALE]);
  return locale === DEFAULT_LOCALE ? base : mergeMessages(base, CORE[locale], ...modules[locale]);
}
