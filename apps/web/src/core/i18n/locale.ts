import { DEFAULT_LOCALE, isLocale, resolveLocale, TRANSLATED_LOCALES, type Locale } from "@fogarr/core/i18n";

/** Preferencia de idioma de ESTE navegador. El servidor no lee cookies de idioma. */
export const LOCALE_STORAGE_KEY = "fogarr_locale";

let current: Locale = DEFAULT_LOCALE;

/**
 * Idioma de la web (04-convenciones.md, apartado 6): preferencia guardada en este
 * navegador (cualquier idioma de fogarr: la eligió el usuario) → idiomas del navegador,
 * solo entre los que están traducidos por completo → español.
 * TODO(core/i18n): anteponer `User.locale` cuando exista la sesión.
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

/** Idioma activo: va en `Accept-Language` de cada petición a la API. */
export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  current = locale;
  document.documentElement.lang = locale;
}
