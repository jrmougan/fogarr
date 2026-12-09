import { DEFAULT_LOCALE, isLocale, resolveLocale, TRANSLATED_LOCALES, type Locale } from "@fogarr/core/i18n";

/** Preferencia de idioma de ESTE navegador. El servidor no lee cookies de idioma. */
export const LOCALE_STORAGE_KEY = "fogarr_locale";

let current: Locale = DEFAULT_LOCALE;

/**
 * Idioma de la web ANTES de saber quién es el usuario (04-convenciones.md, apartado 6):
 * preferencia guardada en este navegador (cualquier idioma de fogarr: la eligió el usuario)
 * → idiomas del navegador, solo entre los que están traducidos por completo → español.
 * Con sesión manda `User.locale` (`adoptUserLocale`, RF-NUC-12).
 * TODO(core/i18n): idioma por defecto de la instancia cuando `meta` lo exponga.
 */
export function detectLocale(
  stored: string | null = readStored(),
  browser: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages,
): Locale {
  if (stored && isLocale(stored)) return stored;
  return resolveLocale(browser, DEFAULT_LOCALE, TRANSLATED_LOCALES);
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null; // almacenamiento bloqueado (modo privado estricto)
  }
}

/** Recuerda en ESTE navegador el idioma elegido: vale también sin sesión (p. ej. en `/login`). */
export function storeLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // almacenamiento bloqueado: el idioma vale hasta recargar
  }
}

/** Idioma activo: va en `Accept-Language` de cada petición a la API. */
export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  current = locale;
  document.documentElement.lang = locale;
}
