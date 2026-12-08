/** Idiomas de fogarr. `es` es el idioma por defecto y la fuente de verdad. */
export const LOCALES = ["es", "gl", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "es";

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

/**
 * Idiomas con la traducción COMPLETA: los únicos que un cliente elige por su cuenta a
 * partir del idioma del navegador o del dispositivo. Un idioma a medias mezclaría textos
 * («Home» junto a «Gastos»), así que hasta que `pnpm i18n:check` no le encuentre ninguna
 * clave sin traducir solo se usa si el usuario lo elige expresamente. `i18n:check` falla
 * si un idioma de esta lista tiene claves que recurren a `es`.
 */
export const TRANSLATED_LOCALES: readonly Locale[] = ["es"];

/**
 * Resuelve el primer idioma de una lista de preferencias ("gl-ES", "en"…) que esté entre
 * los admitidos (por defecto, todos los de fogarr).
 */
export function resolveLocale(
  preferences: ReadonlyArray<string | null | undefined>,
  fallback: Locale = DEFAULT_LOCALE,
  allowed: readonly Locale[] = LOCALES,
): Locale {
  for (const preference of preferences) {
    const language = preference?.toLowerCase().split(/[-_]/)[0];
    if (language && isLocale(language) && allowed.includes(language)) return language;
  }
  return fallback;
}
