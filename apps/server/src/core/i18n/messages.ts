import { createTranslator } from "use-intl/core";
import { DEFAULT_LOCALE, LOCALES, mergeMessages, type Locale, type MessageTree } from "@fogarr/core/i18n";
import coreEn from "@fogarr/core/i18n/messages/en.json";
import coreEs from "@fogarr/core/i18n/messages/es.json";
import coreGl from "@fogarr/core/i18n/messages/gl.json";
import type { ModuleMessageLoaders } from "@/core/kernel";

const CORE_MESSAGES: Record<Locale, MessageTree> = { es: coreEs, gl: coreGl, en: coreEn };

/**
 * Mensajes del núcleo y de los módulos fusionados para un idioma. Las claves que falten
 * en `gl` o `en` recurren a `es` (la fuente de verdad).
 */
export async function loadMessages(locale: Locale, moduleLoaders: ModuleMessageLoaders): Promise<MessageTree> {
  const loaders = Object.values(moduleLoaders);
  const base = await Promise.all(loaders.map((load) => load(DEFAULT_LOCALE)));
  const localized = locale === DEFAULT_LOCALE ? [] : await Promise.all(loaders.map((load) => load(locale)));
  return mergeMessages(
    CORE_MESSAGES[DEFAULT_LOCALE],
    ...base,
    ...(locale === DEFAULT_LOCALE ? [] : [CORE_MESSAGES[locale]]),
    ...localized,
  );
}

/** Busca una clave "a.b.c" en un árbol de mensajes. Devuelve la propia clave si no existe. */
export function lookupMessage(messages: MessageTree, key: string): string {
  let node: string | MessageTree | undefined = messages;
  for (const part of key.split(".")) {
    if (typeof node !== "object") return key;
    node = node[part];
  }
  return typeof node === "string" ? node : key;
}

/** Traduce una clave i18n con parámetros ICU. Devuelve la propia clave si no existe. */
export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Traductor de un idioma: `translator("gl")("errors.NOT_FOUND")`. */
export type TranslatorFactory = (locale: Locale) => Translate;

/**
 * Traductor del servidor (04-convenciones.md, apartado 6): `createTranslator` de
 * `use-intl/core`, el mismo motor ICU que usan la web y la aplicación, sin React.
 * El servidor carga TODOS los mensajes de todos los idiomas al arrancar, porque compone
 * textos para destinatarios con idiomas distintos (errores, avisos, correos).
 */
export async function createTranslatorFactory(moduleLoaders: ModuleMessageLoaders): Promise<TranslatorFactory> {
  const entries = await Promise.all(
    LOCALES.map(async (locale) => [locale, await loadMessages(locale, moduleLoaders)] as const),
  );
  const translators = new Map<Locale, Translate>();
  for (const [locale, messages] of entries) {
    const translate = createTranslator({
      locale,
      messages,
      timeZone: "UTC",
      // Una clave que falta no es un error del proceso: se devuelve la clave y quien llama decide.
      onError: () => {},
      getMessageFallback: ({ namespace, key }) => (namespace ? `${namespace}.${key}` : key),
    }) as unknown as Translate;
    translators.set(locale, (key, params) => (lookupMessage(messages, key) === key ? key : translate(key, params)));
  }
  return (locale) => translators.get(locale) ?? ((key) => key);
}
